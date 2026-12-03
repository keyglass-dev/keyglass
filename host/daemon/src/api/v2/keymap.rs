//! The keymap's one owner: every change to a key, tap dance or combo goes through here.
//!
//! An edit reads what the keyboard holds, writes the new values, reads each one back, and records
//! the values before and after as one step in a journal. Undo writes a step's before values back,
//! redo its after values, each confirmed by readback the same way. A multi-key operation (paste a
//! layer, an import) is one step. The journal lives in the daemon's data directory, so it outlasts
//! Studio's window and the daemon itself, and keeps the last [`MAX_ENTRIES`] steps (and no more
//! than [`MAX_STEPS`] changes across them).
//!
//! After every change the history and the values now on the keyboard are published, retained, on
//! [`TOPIC`], so Studio, fluxctl and anything else see the same keymap and the same history.
//!
//! Undo and redo never overwrite something they didn't write. When a key no longer holds what the
//! step left there (a tool wrote it without the daemon, or another keyboard is plugged in), they
//! refuse and name it, unless asked to `force`.
//!
//! Raw Vial packets that would change the keymap aren't passed through `/v2/vial/xfer`
//! ([`raw_write_refusal`]): a change that skipped the journal couldn't be undone.

use super::V2State;
use crate::api::state::{ApiState, DeviceSink};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use keyglass_bus::PublishOptions;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fmt;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

pub const ROWS: u8 = 6;
pub const COLS: u8 = 16;
/// Steps the journal keeps; older ones are dropped and can no longer be undone.
pub const MAX_ENTRIES: usize = 100;
/// And at most this many changes across them (a full 16-layer import is about 1,600).
pub const MAX_STEPS: usize = 20_000;
/// Retained: `{revision, history, last}` after every edit, undo and redo.
pub const TOPIC: &str = "host/keymap/edits";
const JOURNAL_FORMAT: &str = "keyglass-keymap-journal-v1";
const SETUP_FORMAT: &str = "keyglass-vial-setup-v1";
/// Larger operations publish `last.changes: null`; subscribers read the keymap again instead.
const PUBLISHED_CHANGES: usize = 400;
/// Undo/redo summaries carry at most this many changes (`change_count` has the total).
const SUMMARY_CHANGES: usize = 50;

/// One value on the keyboard, with where it lives. Keycodes are QMK's 16-bit codes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Change {
    Key {
        layer: u8,
        row: u8,
        col: u8,
        keycode: u16,
    },
    TapDance {
        index: u8,
        on_tap: u16,
        on_hold: u16,
        on_double_tap: u16,
        on_tap_hold: u16,
        tapping_term_ms: u16,
    },
    /// "Press `keys` together → `output`". No keys and output 0 is an unused combo.
    Combo {
        index: u8,
        keys: Vec<u16>,
        output: u16,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Target {
    Key { layer: u8, row: u8, col: u8 },
    TapDance(u8),
    Combo(u8),
}

impl fmt::Display for Target {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Key { layer, row, col } => write!(f, "Key L{layer} R{row} C{col}"),
            Self::TapDance(i) => write!(f, "Tap dance {i}"),
            Self::Combo(i) => write!(f, "Combo {i}"),
        }
    }
}

impl Change {
    fn target(&self) -> Target {
        match *self {
            Self::Key {
                layer, row, col, ..
            } => Target::Key { layer, row, col },
            Self::TapDance { index, .. } => Target::TapDance(index),
            Self::Combo { index, .. } => Target::Combo(index),
        }
    }

    fn value_text(&self) -> String {
        match self {
            Self::Key { keycode, .. } => format!("0x{keycode:04X}"),
            Self::TapDance {
                on_tap,
                on_hold,
                on_double_tap,
                on_tap_hold,
                tapping_term_ms,
                ..
            } => format!(
                "tap 0x{on_tap:04X}, hold 0x{on_hold:04X}, double tap 0x{on_double_tap:04X}, tap-hold 0x{on_tap_hold:04X}, {tapping_term_ms} ms"
            ),
            Self::Combo { keys, output, .. } => {
                let keys: Vec<_> = keys.iter().map(|k| format!("0x{k:04X}")).collect();
                format!("[{}] → 0x{output:04X}", keys.join(" + "))
            }
        }
    }

    /// Checks the change fits the keyboard and can't leave it in a state that causes problems.
    fn validate(&self, limits: &Limits) -> Result<(), String> {
        let target = self.target();
        match self {
            Self::Key {
                layer, row, col, ..
            } => {
                if *layer >= limits.layers {
                    return Err(format!(
                        "{target}: the keyboard has {} layers (0–{})",
                        limits.layers,
                        limits.layers - 1
                    ));
                }
                if *row >= ROWS || *col >= COLS {
                    return Err(format!(
                        "{target}: the matrix is {ROWS} rows × {COLS} columns"
                    ));
                }
            }
            Self::TapDance {
                index,
                on_tap,
                on_hold,
                on_double_tap,
                on_tap_hold,
                tapping_term_ms,
            } => {
                if *index >= limits.tap_dances {
                    return Err(format!(
                        "{target}: the keyboard has {} tap dances",
                        limits.tap_dances
                    ));
                }
                let used = [on_tap, on_hold, on_double_tap, on_tap_hold]
                    .iter()
                    .any(|k| **k != 0);
                if used && *tapping_term_ms == 0 {
                    return Err(format!("{target}: set a tapping term above 0 ms"));
                }
            }
            Self::Combo {
                index,
                keys,
                output,
            } => {
                if *index >= limits.combos {
                    return Err(format!(
                        "{target}: the keyboard has {} combos",
                        limits.combos
                    ));
                }
                if keys.len() > 4 {
                    return Err(format!("{target}: a combo has at most 4 keys"));
                }
                if keys.contains(&0) {
                    return Err(format!(
                        "{target}: 0x0000 (no key) can't be part of a combo"
                    ));
                }
                if keys.iter().collect::<BTreeSet<_>>().len() != keys.len() {
                    return Err(format!("{target}: lists the same key twice"));
                }
                let unused = keys.is_empty() && *output == 0;
                if !unused && keys.len() < 2 {
                    return Err(format!("{target}: press at least 2 keys together"));
                }
                // Keys with no output would swallow those key presses together.
                if !unused && *output == 0 {
                    return Err(format!("{target}: choose what the combo does"));
                }
            }
        }
        Ok(())
    }
}

/// Before and after values of one change. Undo writes `before` back, redo writes `after`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Step {
    pub before: Change,
    pub after: Change,
}

/// One undoable operation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entry {
    pub id: u64,
    /// The caller's words for the operation, e.g. "Paste layer" or "Import macos.json".
    #[serde(default)]
    pub label: Option<String>,
    /// Who made it: `studio`, `fluxctl` or `api`.
    pub source: String,
    pub at_ms: u64,
    pub changes: Vec<Step>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Journal {
    #[serde(default)]
    format: String,
    /// Advances on every edit, undo and redo, including partial ones.
    revision: u64,
    next_id: u64,
    /// Entries before the cursor are applied (undoable); the rest can be redone.
    cursor: usize,
    entries: VecDeque<Entry>,
}

pub(in crate::api) struct Keymap {
    path: PathBuf,
    /// One keymap operation at a time, for its whole read-write-readback.
    io: Mutex<()>,
    journal: Mutex<Journal>,
}

impl Keymap {
    pub(in crate::api) fn load(path: PathBuf) -> Self {
        let journal = std::fs::read(&path)
            .ok()
            .and_then(|bytes| match serde_json::from_slice::<Journal>(&bytes) {
                Ok(j) if j.cursor <= j.entries.len() => Some(j),
                Ok(_) | Err(_) => {
                    eprintln!(
                        "keyglassd: keymap history {} is unreadable; starting a new one",
                        path.display()
                    );
                    None
                }
            })
            .unwrap_or_default();
        Self {
            path,
            io: Mutex::new(()),
            journal: Mutex::new(journal),
        }
    }

    fn save(&self, journal: &mut Journal) {
        journal.format = JOURNAL_FORMAT.into();
        let write = || -> std::io::Result<()> {
            if let Some(dir) = self.path.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let tmp = self.path.with_extension("json.tmp");
            std::fs::write(&tmp, serde_json::to_vec(&*journal)?)?;
            std::fs::rename(&tmp, &self.path)
        };
        if let Err(e) = write() {
            eprintln!(
                "keyglassd: couldn't save keymap history {}: {e}",
                self.path.display()
            );
        }
    }
}

// ---------------------------------------------------------------------------------------------
// The keyboard, over Vial raw HID

#[derive(Debug, Clone, Copy)]
struct Limits {
    layers: u8,
    tap_dances: u8,
    combos: u8,
}

type Grid = [[u16; COLS as usize]; ROWS as usize];

struct Board<'a>(&'a dyn DeviceSink);

impl Board<'_> {
    fn xfer(&self, bytes: &[u8]) -> Result<[u8; 32], String> {
        let mut cmd = [0; 32];
        cmd[..bytes.len()].copy_from_slice(bytes);
        self.0.vial_xfer(&cmd)
    }

    fn limits(&self) -> Result<Limits, String> {
        let r = self.xfer(&[0x11])?;
        if r[0] != 0x11 || r[1] == 0 {
            return Err("The keyboard didn't report how many layers it has".into());
        }
        let cmd = [0xFE, 0x0D, 0x00];
        let d = self.xfer(&cmd)?;
        // Firmware without Vial dynamic entries answers with the request itself.
        let (tap_dances, combos) = if d[..3] == cmd { (0, 0) } else { (d[0], d[1]) };
        Ok(Limits {
            layers: r[1],
            tap_dances,
            combos,
        })
    }

    /// VIA GET_BUFFER: 28 bytes per round trip, keys big-endian.
    fn read_layer(&self, layer: u8) -> Result<Grid, String> {
        let mut bytes = [0u8; ROWS as usize * COLS as usize * 2];
        let mut offset = u16::from(layer) * bytes.len() as u16;
        for chunk in bytes.chunks_mut(28) {
            let [hi, lo] = offset.to_be_bytes();
            let cmd = [0x12, hi, lo, chunk.len() as u8];
            let reply = self.xfer(&cmd)?;
            if reply[..4] != cmd {
                return Err(format!("The keyboard didn't return layer {layer}'s keys"));
            }
            chunk.copy_from_slice(&reply[4..4 + chunk.len()]);
            offset += chunk.len() as u16;
        }
        Ok(std::array::from_fn(|r| {
            std::array::from_fn(|c| {
                let i = (r * COLS as usize + c) * 2;
                u16::from_be_bytes([bytes[i], bytes[i + 1]])
            })
        }))
    }

    fn get_key(&self, layer: u8, row: u8, col: u8) -> Result<u16, String> {
        let r = self.xfer(&[0x04, layer, row, col])?;
        if r[..4] != [0x04, layer, row, col] {
            return Err("the keyboard didn't read it back".into());
        }
        Ok(u16::from_be_bytes([r[4], r[5]]))
    }

    fn entry(&self, op: u8, index: u8) -> Result<[u16; 5], String> {
        let r = self.xfer(&[0xFE, 0x0D, op, index])?;
        if r[0] != 0 {
            return Err(format!("the keyboard answered status {}", r[0]));
        }
        Ok(std::array::from_fn(|i| {
            u16::from_le_bytes([r[1 + 2 * i], r[2 + 2 * i]])
        }))
    }

    fn set_entry(&self, op: u8, index: u8, words: [u16; 5]) -> Result<(), String> {
        let mut cmd = [0u8; 14];
        cmd[..4].copy_from_slice(&[0xFE, 0x0D, op, index]);
        for (dst, w) in cmd[4..].chunks_exact_mut(2).zip(words) {
            dst.copy_from_slice(&w.to_le_bytes());
        }
        match self.xfer(&cmd)?[0] {
            0 => Ok(()),
            status => Err(format!("the keyboard refused it (status {status})")),
        }
    }

    fn read(&self, target: Target, layers: &mut BTreeMap<u8, Grid>) -> Result<Change, String> {
        self.read_unlabeled(target, layers)
            .map_err(|e| format!("{target}: {e}"))
    }

    /// Writes one value and returns what the keyboard holds afterwards.
    fn write(&self, change: &Change) -> Result<Change, String> {
        self.write_unlabeled(change)
            .map_err(|e| format!("{}: {e}", change.target()))
    }

    fn read_unlabeled(
        &self,
        target: Target,
        layers: &mut BTreeMap<u8, Grid>,
    ) -> Result<Change, String> {
        Ok(match target {
            Target::Key { layer, row, col } => {
                let grid = match layers.get(&layer) {
                    Some(grid) => grid,
                    None => {
                        let grid = self.read_layer(layer)?;
                        layers.entry(layer).or_insert(grid)
                    }
                };
                Change::Key {
                    layer,
                    row,
                    col,
                    keycode: grid[row as usize][col as usize],
                }
            }
            Target::TapDance(index) => {
                let [on_tap, on_hold, on_double_tap, on_tap_hold, tapping_term_ms] =
                    self.entry(0x01, index)?;
                Change::TapDance {
                    index,
                    on_tap,
                    on_hold,
                    on_double_tap,
                    on_tap_hold,
                    tapping_term_ms,
                }
            }
            Target::Combo(index) => {
                let w = self.entry(0x03, index)?;
                Change::Combo {
                    index,
                    // QMK reads a combo's keys up to the first empty one.
                    keys: w[..4].iter().copied().take_while(|k| *k != 0).collect(),
                    output: w[4],
                }
            }
        })
    }

    fn write_unlabeled(&self, change: &Change) -> Result<Change, String> {
        let target = change.target();
        match change {
            Change::Key {
                layer,
                row,
                col,
                keycode,
            } => {
                let [hi, lo] = keycode.to_be_bytes();
                let r = self.xfer(&[0x05, *layer, *row, *col, hi, lo])?;
                if r[0] != 0x05 {
                    return Err("the keyboard didn't take the key".into());
                }
                Ok(Change::Key {
                    layer: *layer,
                    row: *row,
                    col: *col,
                    keycode: self.get_key(*layer, *row, *col)?,
                })
            }
            Change::TapDance {
                index,
                on_tap,
                on_hold,
                on_double_tap,
                on_tap_hold,
                tapping_term_ms,
            } => {
                self.set_entry(
                    0x02,
                    *index,
                    [
                        *on_tap,
                        *on_hold,
                        *on_double_tap,
                        *on_tap_hold,
                        *tapping_term_ms,
                    ],
                )?;
                self.read_unlabeled(target, &mut BTreeMap::new())
            }
            Change::Combo {
                index,
                keys,
                output,
            } => {
                let mut words = [0u16; 5];
                words[..keys.len()].copy_from_slice(keys);
                words[4] = *output;
                self.set_entry(0x04, *index, words)?;
                self.read_unlabeled(target, &mut BTreeMap::new())
            }
        }
    }

    fn snapshot(&self) -> Result<Value, String> {
        let limits = self.limits()?;
        let layers = (0..limits.layers)
            .map(|l| self.read_layer(l))
            .collect::<Result<Vec<_>, _>>()?;
        let mut none = BTreeMap::new();
        let tap_dances = (0..limits.tap_dances)
            .map(|i| self.read(Target::TapDance(i), &mut none))
            .collect::<Result<Vec<_>, _>>()?;
        let combos = (0..limits.combos)
            .map(|i| self.read(Target::Combo(i), &mut none))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(json!({
            "layer_count": limits.layers,
            "rows": ROWS,
            "cols": COLS,
            "layers": layers,
            "tap_dances": tap_dances.iter().map(without_kind).collect::<Vec<_>>(),
            "combos": combos.iter().map(without_kind).collect::<Vec<_>>(),
        }))
    }
}

fn without_kind(change: &Change) -> Value {
    let mut v = json!(change);
    if let Some(o) = v.as_object_mut() {
        o.remove("kind");
    }
    v
}

/// Why `/v2/vial/xfer` won't pass `cmd` on: it would change the keymap without the journal.
pub(in crate::api) fn raw_write_refusal(cmd: &[u8]) -> Option<String> {
    let what = match cmd {
        [0x05, ..] => "set a key",
        [0x06, ..] => "reset the keymap",
        [0x13, ..] => "write keymap buffers",
        [0xFE, 0x0D, 0x02, ..] => "set a tap dance",
        [0xFE, 0x0D, 0x04, ..] => "set a combo",
        _ => return None,
    };
    Some(format!(
        "Raw Vial packets that {what} aren't passed through: keymap changes go through POST /v2/keymap/edit, so they can be undone"
    ))
}

// ---------------------------------------------------------------------------------------------
// Operations

/// A refused or failed operation: the HTTP status and a JSON body with at least `error`.
#[derive(Debug)]
pub(in crate::api) struct Failure {
    pub status: StatusCode,
    pub body: Value,
}

impl Failure {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            body: json!({ "ok": false, "error": message.into() }),
        }
    }
    fn invalid(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }
    fn keyboard(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_GATEWAY, message)
    }
    fn conflict(message: impl Into<String>, extra: Value) -> Self {
        let mut f = Self::new(StatusCode::CONFLICT, message);
        if let (Some(body), Some(extra)) = (f.body.as_object_mut(), extra.as_object()) {
            body.extend(extra.clone());
        }
        f
    }
}

pub(in crate::api) type Outcome = Result<Value, Failure>;

#[derive(Debug, Default, Deserialize)]
pub(in crate::api) struct EditRequest {
    pub changes: Vec<Change>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(in crate::api) struct StepRequest {
    /// Only undo (redo) this entry; refuse when another change is now the latest.
    #[serde(default)]
    pub expect: Option<u64>,
    /// Write the values back even over keys changed outside the journal since.
    #[serde(default)]
    pub force: bool,
}

#[derive(Debug, Deserialize)]
pub(in crate::api) struct ImportRequest {
    pub setup: Setup,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn entry_json(entry: &Entry, max_changes: usize) -> Value {
    json!({
        "id": entry.id,
        "label": entry.label,
        "source": entry.source,
        "at_ms": entry.at_ms,
        "change_count": entry.changes.len(),
        "changes": entry.changes.iter().take(max_changes).collect::<Vec<_>>(),
    })
}

fn summary(j: &Journal) -> Value {
    let undo = j.cursor.checked_sub(1).and_then(|i| j.entries.get(i));
    let redo = j.entries.get(j.cursor);
    json!({
        "revision": j.revision,
        "can_undo": undo.is_some(),
        "can_redo": redo.is_some(),
        "undo": undo.map(|e| entry_json(e, SUMMARY_CHANGES)),
        "redo": redo.map(|e| entry_json(e, SUMMARY_CHANGES)),
        "undo_depth": j.cursor,
        "redo_depth": j.entries.len() - j.cursor,
        "max_entries": MAX_ENTRIES,
    })
}

/// Records a finished operation: advances the revision, saves and publishes. `values` are what
/// the keyboard now holds at every place the operation wrote.
fn commit(
    v2: &V2State,
    j: &mut Journal,
    op: &str,
    entry_id: Option<u64>,
    values: &[Change],
) -> u64 {
    j.revision += 1;
    v2.keymap.save(j);
    if values.iter().any(|c| matches!(c, Change::TapDance { .. })) {
        // Older keyboards depend on the worker's Vial fallback; newer firmware pushes its own snapshot.
        v2.tap_dance_revision.fetch_add(1, Ordering::Release);
    }
    let changes = (values.len() <= PUBLISHED_CHANGES).then_some(values);
    let _ = v2.broker.publish(
        TOPIC,
        json!({
            "revision": j.revision,
            "history": summary(j),
            "last": { "op": op, "entry_id": entry_id, "changes": changes, "change_count": values.len() },
        }),
        PublishOptions::retained().with_origin("host"),
    );
    j.revision
}

struct Written {
    steps: Vec<Step>,
    failed: Option<(Change, String)>,
    not_attempted: usize,
}

/// Writes each `(current, wanted)` in order, stopping at the first failure. A step is recorded
/// for every place that changed, with the value read back, even when it isn't the one wanted.
fn write_all(board: &Board, plan: Vec<(Change, Change)>) -> Written {
    let total = plan.len();
    let mut steps = Vec::new();
    for (done, (current, wanted)) in plan.into_iter().enumerate() {
        let (observed, error) = match board.write(&wanted) {
            Ok(observed) if observed == wanted => (Some(observed), None),
            Ok(observed) => {
                let e = format!(
                    "{}: the keyboard kept {} instead of {}",
                    wanted.target(),
                    observed.value_text(),
                    wanted.value_text()
                );
                (Some(observed), Some(e))
            }
            // The write may still have landed; find out rather than guess.
            Err(e) => match board.read(wanted.target(), &mut BTreeMap::new()) {
                Ok(observed) if observed == wanted => (Some(observed), None),
                Ok(observed) => (Some(observed), Some(e)),
                Err(_) => (
                    None,
                    Some(format!(
                        "{e} (and it couldn't be read back to see whether it changed)"
                    )),
                ),
            },
        };
        if let Some(observed) = observed.filter(|o| *o != current) {
            steps.push(Step {
                before: current,
                after: observed,
            });
        }
        if let Some(e) = error {
            return Written {
                steps,
                failed: Some((wanted, e)),
                not_attempted: total - done - 1,
            };
        }
    }
    Written {
        steps,
        failed: None,
        not_attempted: 0,
    }
}

fn failure_message(verb: &str, total: usize, w: &Written) -> String {
    let (_, error) = w.failed.as_ref().expect("a failure");
    if total <= 1 {
        error.clone()
    } else {
        format!("{verb} {} of {total} changes; {error}", w.steps.len())
    }
}

fn failure_json(w: &Written) -> Value {
    match &w.failed {
        Some((change, error)) => json!({ "change": change, "error": error }),
        None => Value::Null,
    }
}

fn lock_free(v2: &V2State) -> std::sync::MutexGuard<'_, ()> {
    v2.keymap.io.lock().unwrap_or_else(|p| p.into_inner())
}

/// The whole keymap as the keyboard holds it, with the history.
pub(in crate::api) fn snapshot(v2: &V2State, device: &dyn DeviceSink) -> Outcome {
    let _io = lock_free(v2);
    let mut body = Board(device).snapshot().map_err(Failure::keyboard)?;
    let j = v2.keymap.journal.lock().unwrap();
    body["revision"] = json!(j.revision);
    body["history"] = summary(&j);
    Ok(body)
}

/// Every step the journal keeps, newest first; `applied: false` ones can be redone.
pub(in crate::api) fn history(v2: &V2State) -> Value {
    let j = v2.keymap.journal.lock().unwrap();
    let mut body = summary(&j);
    body["entries"] = j
        .entries
        .iter()
        .enumerate()
        .rev()
        .map(|(i, e)| {
            let mut v = entry_json(e, usize::MAX);
            v["applied"] = json!(i < j.cursor);
            v
        })
        .collect();
    body
}

/// Applies `req.changes` as one undoable step.
pub(in crate::api) fn edit(v2: &V2State, device: &dyn DeviceSink, req: EditRequest) -> Outcome {
    let _io = lock_free(v2);
    edit_locked(v2, &Board(device), req)
}

fn edit_locked(v2: &V2State, board: &Board, req: EditRequest) -> Outcome {
    if req.changes.is_empty() {
        return Err(Failure::invalid("No changes to make"));
    }
    let limits = board.limits().map_err(Failure::keyboard)?;
    let mut seen = BTreeSet::new();
    for c in &req.changes {
        c.validate(&limits).map_err(Failure::invalid)?;
        if !seen.insert(c.target()) {
            return Err(Failure::invalid(format!(
                "{} is listed twice; nothing was changed",
                c.target()
            )));
        }
    }
    let mut layers = BTreeMap::new();
    let mut plan = Vec::new();
    for wanted in req.changes {
        let current = board
            .read(wanted.target(), &mut layers)
            .map_err(Failure::keyboard)?;
        if current != wanted {
            plan.push((current, wanted));
        }
    }
    let unchanged = seen.len() - plan.len();
    let total = plan.len();
    let written = write_all(board, plan);

    let mut j = v2.keymap.journal.lock().unwrap();
    let entry = (!written.steps.is_empty()).then(|| {
        j.next_id += 1;
        Entry {
            id: j.next_id,
            label: req.label.filter(|l| !l.trim().is_empty()),
            source: req.source.unwrap_or_else(|| "api".into()),
            at_ms: now_ms(),
            changes: written.steps.clone(),
        }
    });
    let values: Vec<Change> = written.steps.iter().map(|s| s.after.clone()).collect();
    if let Some(entry) = &entry {
        let cursor = j.cursor;
        j.entries.truncate(cursor);
        j.entries.push_back(entry.clone());
        while j.entries.len() > MAX_ENTRIES
            || (j.entries.len() > 1
                && j.entries.iter().map(|e| e.changes.len()).sum::<usize>() > MAX_STEPS)
        {
            j.entries.pop_front();
        }
        j.cursor = j.entries.len();
        commit(v2, &mut j, "edit", Some(entry.id), &values);
    }
    let mut body = json!({
        "ok": written.failed.is_none(),
        "revision": j.revision,
        "entry": entry.as_ref().map(|e| entry_json(e, usize::MAX)),
        "unchanged": unchanged,
        "changes": values,
        "history": summary(&j),
    });
    if written.failed.is_some() {
        body["error"] = json!(failure_message("Made", total, &written));
        body["failed"] = failure_json(&written);
        body["not_attempted"] = json!(written.not_attempted);
        return Err(Failure {
            status: StatusCode::BAD_GATEWAY,
            body,
        });
    }
    Ok(body)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Direction {
    Undo,
    Redo,
}

pub(in crate::api) fn undo(v2: &V2State, device: &dyn DeviceSink, req: StepRequest) -> Outcome {
    step(v2, device, req, Direction::Undo)
}

pub(in crate::api) fn redo(v2: &V2State, device: &dyn DeviceSink, req: StepRequest) -> Outcome {
    step(v2, device, req, Direction::Redo)
}

fn step(v2: &V2State, device: &dyn DeviceSink, req: StepRequest, dir: Direction) -> Outcome {
    let _io = lock_free(v2);
    let (verb, op) = match dir {
        Direction::Undo => ("Undid", "undo"),
        Direction::Redo => ("Redid", "redo"),
    };
    let entry = {
        let j = v2.keymap.journal.lock().unwrap();
        let entry = match dir {
            Direction::Undo => j.cursor.checked_sub(1).and_then(|i| j.entries.get(i)),
            Direction::Redo => j.entries.get(j.cursor),
        };
        let Some(entry) = entry.cloned() else {
            return Err(Failure::conflict(
                format!("Nothing to {op}"),
                json!({ "history": summary(&j) }),
            ));
        };
        if req.expect.is_some_and(|id| id != entry.id) {
            return Err(Failure::conflict(
                format!(
                    "That change is no longer the latest to {op}; {} is",
                    entry.label.as_deref().unwrap_or("another change")
                ),
                json!({ "latest": entry_json(&entry, SUMMARY_CHANGES), "history": summary(&j) }),
            ));
        }
        entry
    };

    // (value the step left, value to write), in the order to write them.
    let pairs: Vec<(Change, Change)> = match dir {
        Direction::Undo => entry
            .changes
            .iter()
            .rev()
            .map(|s| (s.after.clone(), s.before.clone()))
            .collect(),
        Direction::Redo => entry
            .changes
            .iter()
            .map(|s| (s.before.clone(), s.after.clone()))
            .collect(),
    };
    // Check every place first, so nothing is written when one of them changed elsewhere.
    let board = Board(device);
    let mut layers = BTreeMap::new();
    let mut plan = Vec::new();
    let mut drifted = Vec::new();
    for (left, wanted) in pairs {
        let now = board
            .read(wanted.target(), &mut layers)
            .map_err(Failure::keyboard)?;
        if now == wanted {
            continue; // already there, e.g. an earlier attempt got partway
        }
        if now != left {
            drifted.push(
                json!({ "place": wanted.target().to_string(), "expected": left, "current": now }),
            );
        }
        plan.push((now, wanted));
    }
    if !drifted.is_empty() && !req.force {
        let first = &drifted[0];
        let j = v2.keymap.journal.lock().unwrap();
        return Err(Failure::conflict(
            format!(
                "{} changed since, outside this history; {op} would overwrite it. Nothing was changed.",
                first["place"].as_str().unwrap_or("A key")
            ),
            json!({ "drifted": drifted, "entry": entry_json(&entry, SUMMARY_CHANGES), "history": summary(&j) }),
        ));
    }
    let total = plan.len();
    let written = write_all(&board, plan);
    let values: Vec<Change> = written.steps.iter().map(|s| s.after.clone()).collect();

    let mut j = v2.keymap.journal.lock().unwrap();
    if written.failed.is_none() {
        match dir {
            Direction::Undo => j.cursor -= 1,
            Direction::Redo => j.cursor += 1,
        }
    }
    if written.failed.is_none() || !values.is_empty() {
        commit(v2, &mut j, op, Some(entry.id), &values);
    }
    let mut body = json!({
        "ok": written.failed.is_none(),
        "op": op,
        "revision": j.revision,
        "entry": entry_json(&entry, usize::MAX),
        "changes": values,
        "history": summary(&j),
    });
    if written.failed.is_some() {
        body["error"] = json!(format!(
            "{} {op} can be tried again.",
            failure_message(verb, total, &written)
        ));
        body["failed"] = failure_json(&written);
        body["not_attempted"] = json!(written.not_attempted);
        return Err(Failure {
            status: StatusCode::BAD_GATEWAY,
            body,
        });
    }
    Ok(body)
}

// ---------------------------------------------------------------------------------------------
// Export and import (the `keyglass-vial-setup-v1` file)

/// A keycode in a setup file: a number, or text like `"0x211A"`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Keycode {
    Number(u16),
    Text(String),
}

impl Default for Keycode {
    fn default() -> Self {
        Self::Number(0)
    }
}

impl Keycode {
    fn value(&self) -> Result<u16, String> {
        match self {
            Self::Number(n) => Ok(*n),
            Self::Text(s) => {
                let t = s.trim();
                match t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
                    Some(hex) => u16::from_str_radix(hex, 16),
                    None => t.parse(),
                }
                .map_err(|_| format!("'{s}' isn't a keycode (use hex like 0x211A, or decimal)"))
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SetupTapDance {
    pub index: u8,
    #[serde(default)]
    pub on_tap: Keycode,
    #[serde(default)]
    pub on_hold: Keycode,
    #[serde(default)]
    pub on_double_tap: Keycode,
    #[serde(default)]
    pub on_tap_hold: Keycode,
    #[serde(default = "default_term")]
    pub tapping_term: u16,
}

fn default_term() -> u16 {
    200
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SetupCombo {
    pub index: u8,
    #[serde(default)]
    pub keys: Vec<Keycode>,
    #[serde(default)]
    pub output: Keycode,
}

/// A matrix per layer, tap dances and combos. Older files may hold only the first eight layers,
/// only nonempty tap dances, and no combos; whatever a file leaves out is left alone on import.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Setup {
    #[serde(default)]
    pub format: String,
    pub layers: Vec<Vec<Vec<Keycode>>>,
    #[serde(default)]
    pub tap_dances: Vec<SetupTapDance>,
    #[serde(default)]
    pub combos: Vec<SetupCombo>,
}

pub(in crate::api) fn export(v2: &V2State, device: &dyn DeviceSink) -> Outcome {
    let _io = lock_free(v2);
    let board = Board(device);
    let limits = board.limits().map_err(Failure::keyboard)?;
    let mut layers = Vec::new();
    for l in 0..limits.layers {
        let grid = board.read_layer(l).map_err(Failure::keyboard)?;
        layers.push(
            grid.iter()
                .map(|row| row.iter().map(|k| Keycode::Number(*k)).collect())
                .collect(),
        );
    }
    let mut none = BTreeMap::new();
    let mut tap_dances = Vec::new();
    for i in 0..limits.tap_dances {
        if let Change::TapDance {
            index,
            on_tap,
            on_hold,
            on_double_tap,
            on_tap_hold,
            tapping_term_ms,
        } = board
            .read(Target::TapDance(i), &mut none)
            .map_err(Failure::keyboard)?
        {
            tap_dances.push(SetupTapDance {
                index,
                on_tap: Keycode::Number(on_tap),
                on_hold: Keycode::Number(on_hold),
                on_double_tap: Keycode::Number(on_double_tap),
                on_tap_hold: Keycode::Number(on_tap_hold),
                tapping_term: tapping_term_ms,
            });
        }
    }
    let mut combos = Vec::new();
    for i in 0..limits.combos {
        if let Change::Combo {
            index,
            keys,
            output,
        } = board
            .read(Target::Combo(i), &mut none)
            .map_err(Failure::keyboard)?
        {
            combos.push(SetupCombo {
                index,
                keys: keys.into_iter().map(Keycode::Number).collect(),
                output: Keycode::Number(output),
            });
        }
    }
    Ok(json!(Setup {
        format: SETUP_FORMAT.into(),
        layers,
        tap_dances,
        combos,
    }))
}

/// Writes what differs from `req.setup` as one undoable step. The whole file is checked first;
/// when anything in it doesn't fit, nothing is written.
pub(in crate::api) fn import(v2: &V2State, device: &dyn DeviceSink, req: ImportRequest) -> Outcome {
    let _io = lock_free(v2);
    let board = Board(device);
    let limits = board.limits().map_err(Failure::keyboard)?;
    let setup = req.setup;
    if setup.layers.len() > limits.layers as usize {
        return Err(Failure::invalid(format!(
            "The file has {} layers; the keyboard has {}. Nothing was changed.",
            setup.layers.len(),
            limits.layers
        )));
    }
    let mut changes = Vec::new();
    for (l, rows) in setup.layers.iter().enumerate() {
        if rows.len() > ROWS as usize || rows.iter().any(|cols| cols.len() > COLS as usize) {
            return Err(Failure::invalid(format!(
                "Layer {l} is larger than {ROWS}×{COLS}. Nothing was changed."
            )));
        }
        for (r, cols) in rows.iter().enumerate() {
            for (c, kc) in cols.iter().enumerate() {
                changes.push(Change::Key {
                    layer: l as u8,
                    row: r as u8,
                    col: c as u8,
                    keycode: kc.value().map_err(Failure::invalid)?,
                });
            }
        }
    }
    for td in &setup.tap_dances {
        changes.push(Change::TapDance {
            index: td.index,
            on_tap: td.on_tap.value().map_err(Failure::invalid)?,
            on_hold: td.on_hold.value().map_err(Failure::invalid)?,
            on_double_tap: td.on_double_tap.value().map_err(Failure::invalid)?,
            on_tap_hold: td.on_tap_hold.value().map_err(Failure::invalid)?,
            tapping_term_ms: td.tapping_term,
        });
    }
    for combo in &setup.combos {
        changes.push(Change::Combo {
            index: combo.index,
            keys: combo
                .keys
                .iter()
                .map(Keycode::value)
                .filter(|k| k.as_ref().map_or(true, |k| *k != 0))
                .collect::<Result<_, _>>()
                .map_err(Failure::invalid)?,
            output: combo.output.value().map_err(Failure::invalid)?,
        });
    }
    if changes.is_empty() {
        return Err(Failure::invalid(
            "The file has no keys, tap dances or combos",
        ));
    }
    let mut body = edit_locked(
        v2,
        &board,
        EditRequest {
            changes,
            label: Some(req.label.unwrap_or_else(|| "Import keymap".into())),
            source: req.source,
        },
    )?;
    body["layers"] = json!(setup.layers.len());
    Ok(body)
}

// ---------------------------------------------------------------------------------------------
// HTTP

/// `/v2/keymap*`, mounted inside the authenticated v2 router.
pub(in crate::api) fn routes() -> Router<Arc<ApiState>> {
    Router::new()
        .route("/v2/keymap", get(get_keymap))
        .route("/v2/keymap/history", get(get_history))
        .route("/v2/keymap/edit", post(post_edit))
        .route("/v2/keymap/undo", post(post_undo))
        .route("/v2/keymap/redo", post(post_redo))
        .route("/v2/keymap/export", get(get_export))
        .route("/v2/keymap/import", post(post_import))
}

fn reply(outcome: Outcome) -> Response {
    match outcome {
        Ok(body) => (StatusCode::OK, Json(body)).into_response(),
        Err(f) => (f.status, Json(f.body)).into_response(),
    }
}

async fn blocking(
    state: Arc<ApiState>,
    writes: bool,
    run: impl FnOnce(&V2State, &dyn DeviceSink) -> Outcome + Send + 'static,
) -> Response {
    let free = if writes {
        state.check_keyboard_free()
    } else {
        state.check_keyboard_unreserved()
    };
    if let Err(refusal) = free {
        let mut f = Failure::new(StatusCode::CONFLICT, refusal.message);
        f.body["code"] = json!(refusal.code);
        return reply(Err(f));
    }
    match tokio::task::spawn_blocking(move || run(&state.v2, &*state.device)).await {
        Ok(outcome) => reply(outcome),
        Err(e) => reply(Err(Failure::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            e.to_string(),
        ))),
    }
}

/// Reads a JSON body into `T`, refusing malformed JSON instead of defaulting to `{}`.
fn body<T: serde::de::DeserializeOwned>(raw: &axum::body::Bytes) -> Result<T, Failure> {
    let val = if raw.iter().all(u8::is_ascii_whitespace) {
        json!({})
    } else {
        serde_json::from_slice::<Value>(raw)
            .map_err(|e| Failure::invalid(format!("Invalid JSON body: {e}")))?
    };
    serde_json::from_value(val).map_err(|e| Failure::invalid(format!("Invalid request: {e}")))
}

async fn get_keymap(State(state): State<Arc<ApiState>>) -> Response {
    blocking(state, false, snapshot).await
}

async fn get_history(State(state): State<Arc<ApiState>>) -> Response {
    reply(Ok(history(&state.v2)))
}

async fn get_export(State(state): State<Arc<ApiState>>) -> Response {
    blocking(state, false, export).await
}

async fn post_edit(State(state): State<Arc<ApiState>>, raw: axum::body::Bytes) -> Response {
    match body::<EditRequest>(&raw) {
        Ok(req) => blocking(state, true, move |v2, d| edit(v2, d, req)).await,
        Err(f) => reply(Err(f)),
    }
}

async fn post_undo(State(state): State<Arc<ApiState>>, raw: axum::body::Bytes) -> Response {
    match body::<StepRequest>(&raw) {
        Ok(req) => blocking(state, true, move |v2, d| undo(v2, d, req)).await,
        Err(f) => reply(Err(f)),
    }
}

async fn post_redo(State(state): State<Arc<ApiState>>, raw: axum::body::Bytes) -> Response {
    match body::<StepRequest>(&raw) {
        Ok(req) => blocking(state, true, move |v2, d| redo(v2, d, req)).await,
        Err(f) => reply(Err(f)),
    }
}

async fn post_import(State(state): State<Arc<ApiState>>, raw: axum::body::Bytes) -> Response {
    match body::<ImportRequest>(&raw) {
        Ok(req) => blocking(state, true, move |v2, d| import(v2, d, req)).await,
        Err(f) => reply(Err(f)),
    }
}

#[cfg(test)]
mod tests;
