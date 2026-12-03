//! Keymap commands. Every change goes through keyglassd's `/v2/keymap` API, which writes the
//! keyboard, confirms by readback and records the change in the history Studio shows, so a change
//! made here can be undone in Studio and the other way round. These commands need the daemon:
//! it alone talks to the keyboard and keeps the history.

use super::{daemon_json, parse_u16_keycode, print_out, require_live_daemon, Cli};
use clap::Subcommand;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[derive(Subcommand)]
pub enum KeymapCmd {
    /// Undo the latest keymap change (from Studio, fluxctl or the API) on the keyboard.
    Undo {
        /// Write the old values back even over keys changed outside the history since.
        #[arg(long)]
        force: bool,
    },
    /// Redo the latest undone keymap change.
    Redo {
        #[arg(long)]
        force: bool,
    },
    /// List the keymap changes that can be undone (newest first) and redone.
    History {
        /// Show at most this many entries.
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
    /// List the keyboard's combos (keys pressed together → one action).
    Combos {
        /// Include unused combo slots.
        #[arg(long)]
        all: bool,
    },
    /// Set combo INDEX: pressing KEYS together (comma-separated keycodes, 2–4) does OUTPUT.
    /// The keys are the keycodes the keys have, e.g. 0x211A for MT(LCtrl, W).
    Combo {
        index: u8,
        /// e.g. `0x211A,0x08`.
        #[arg(required_unless_present = "clear")]
        keys: Option<String>,
        /// The keycode the combo sends, e.g. a module action like 0x7E20.
        #[arg(required_unless_present = "clear")]
        output: Option<String>,
        /// Make the combo unused.
        #[arg(long, conflicts_with_all = ["keys", "output"])]
        clear: bool,
    },
    /// Set tap dance INDEX. Unset actions do nothing.
    TapDance {
        index: u8,
        #[arg(long)]
        tap: Option<String>,
        #[arg(long)]
        hold: Option<String>,
        #[arg(long)]
        double_tap: Option<String>,
        #[arg(long)]
        tap_hold: Option<String>,
        /// Tapping term in milliseconds.
        #[arg(long, default_value_t = 200)]
        term: u16,
    },
    /// Apply a JSON list of changes as one undoable step, from a file or `-` for stdin:
    /// `[{"kind":"key","layer":0,"row":2,"col":2,"keycode":8458}, {"kind":"combo",...}]`.
    Edit {
        path: PathBuf,
        /// What to call the change in the history.
        #[arg(long)]
        label: Option<String>,
    },
}

fn base(cli: &Cli) -> Result<String, String> {
    require_live_daemon(cli)
}

fn get(cli: &Cli, path: &str) -> Result<Value, String> {
    let base = base(cli)?;
    daemon_json(reqwest::Method::GET, &format!("{base}{path}"), None, 30_000)
}

fn post(cli: &Cli, path: &str, body: &Value) -> Result<Value, String> {
    let base = base(cli)?;
    daemon_json(
        reqwest::Method::POST,
        &format!("{base}{path}"),
        Some(body),
        120_000,
    )
}

fn hex(v: &Value) -> String {
    format!("0x{:04X}", v.as_u64().unwrap_or(0))
}

/// "Key L0 R2 C2", "Tap dance 3", "Combo 1".
fn place(change: &Value) -> String {
    match change["kind"].as_str() {
        Some("key") => format!(
            "Key L{} R{} C{}",
            change["layer"], change["row"], change["col"]
        ),
        Some("tap_dance") => format!("Tap dance {}", change["index"]),
        Some("combo") => format!("Combo {}", change["index"]),
        _ => "?".into(),
    }
}

fn value(change: &Value) -> String {
    match change["kind"].as_str() {
        Some("key") => hex(&change["keycode"]),
        Some("tap_dance") => format!(
            "tap {} hold {} double {} tap-hold {} ({} ms)",
            hex(&change["on_tap"]),
            hex(&change["on_hold"]),
            hex(&change["on_double_tap"]),
            hex(&change["on_tap_hold"]),
            change["tapping_term_ms"]
        ),
        Some("combo") => {
            let keys: Vec<String> = change["keys"]
                .as_array()
                .map(|k| k.iter().map(hex).collect())
                .unwrap_or_default();
            if keys.is_empty() {
                "unused".into()
            } else {
                format!("{} ⇒ {}", keys.join(" + "), hex(&change["output"]))
            }
        }
        _ => change.to_string(),
    }
}

/// One line per change: "Key L0 R2 C2: 0x211A → 0x7E20".
fn describe_steps(entry: &Value) -> Vec<String> {
    entry["changes"]
        .as_array()
        .map(|steps| {
            steps
                .iter()
                .map(|s| {
                    format!(
                        "{}: {} → {}",
                        place(&s["after"]),
                        value(&s["before"]),
                        value(&s["after"])
                    )
                })
                .collect()
        })
        .unwrap_or_default()
}

fn title(entry: &Value) -> String {
    let n = entry["change_count"].as_u64().unwrap_or(0);
    let label = entry["label"]
        .as_str()
        .map(str::to_owned)
        .or_else(|| describe_steps(entry).into_iter().next())
        .unwrap_or_else(|| "Keymap change".into());
    if n > 1 {
        format!("{label} ({n} changes)")
    } else {
        label
    }
}

/// Applies `changes` as one step and prints what the keyboard now holds.
pub fn apply(cli: &Cli, changes: Value, label: String) -> Result<Value, String> {
    let res = post(
        cli,
        "/v2/keymap/edit",
        &json!({ "changes": changes, "label": label, "source": "fluxctl" }),
    )?;
    let human = match res["entry"].as_object() {
        Some(_) => {
            let mut lines = vec![format!(
                "{} (verified on the keyboard; `fluxctl keymap undo` reverts it)",
                title(&res["entry"])
            )];
            lines.extend(
                describe_steps(&res["entry"])
                    .into_iter()
                    .take(10)
                    .map(|l| format!("  {l}")),
            );
            lines.join("\n")
        }
        None => "Already set; nothing changed.".into(),
    };
    print_out(cli.json, &res, &human);
    Ok(res)
}

pub fn snapshot(cli: &Cli) -> Result<Value, String> {
    get(cli, "/v2/keymap")
}

pub fn export(cli: &Cli, path: &Path) -> Result<(), String> {
    let setup = get(cli, "/v2/keymap/export")?;
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        let _ = std::fs::create_dir_all(parent);
    }
    let text = serde_json::to_string_pretty(&setup).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| format!("write {}: {e}", path.display()))?;
    let count = |k: &str| setup[k].as_array().map_or(0, Vec::len);
    let used_combos = setup["combos"].as_array().map_or(0, |c| {
        c.iter().filter(|c| c["output"].as_u64() != Some(0)).count()
    });
    print_out(
        cli.json,
        &json!({ "ok": true, "path": path, "layers": count("layers"), "tap_dances": count("tap_dances"), "combos": count("combos") }),
        &format!(
            "Exported {} layers, {} tap dances and {} combos ({used_combos} in use) -> {}",
            count("layers"),
            count("tap_dances"),
            count("combos"),
            path.display()
        ),
    );
    Ok(())
}

pub fn import(cli: &Cli, path: &Path) -> Result<(), String> {
    let text =
        std::fs::read_to_string(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let setup: Value =
        serde_json::from_str(&text).map_err(|e| format!("parse {}: {e}", path.display()))?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string());
    let res = post(
        cli,
        "/v2/keymap/import",
        &json!({ "setup": setup, "label": format!("Import {name}"), "source": "fluxctl" }),
    )?;
    let changed = res["entry"]["change_count"].as_u64().unwrap_or(0);
    print_out(
        cli.json,
        &res,
        &if changed == 0 {
            format!("{name}: the keyboard already matches; nothing changed")
        } else {
            format!(
                "Imported {name}: {changed} changes, verified on the keyboard ({} already matched). `fluxctl keymap undo` reverts the whole import.",
                res["unchanged"]
            )
        },
    );
    Ok(())
}

fn keycode(arg: &Option<String>) -> Result<u16, String> {
    arg.as_deref().map_or(Ok(0), parse_u16_keycode)
}

pub fn handle(cli: &Cli, cmd: &KeymapCmd) -> Result<(), String> {
    match cmd {
        KeymapCmd::Undo { force } | KeymapCmd::Redo { force } => {
            let op = if matches!(cmd, KeymapCmd::Undo { .. }) {
                "undo"
            } else {
                "redo"
            };
            let res = post(cli, &format!("/v2/keymap/{op}"), &json!({ "force": force }))?;
            let verb = if op == "undo" { "Undid" } else { "Redid" };
            let mut lines = vec![format!(
                "{verb}: {} (verified on the keyboard)",
                title(&res["entry"])
            )];
            for c in res["changes"].as_array().into_iter().flatten().take(10) {
                lines.push(format!("  {} is now {}", place(c), value(c)));
            }
            print_out(cli.json, &res, &lines.join("\n"));
            Ok(())
        }
        KeymapCmd::History { limit } => {
            let mut res = get(cli, "/v2/keymap/history")?;
            let entries: Vec<Value> = res["entries"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .take(*limit)
                .collect();
            if let Some(obj) = res.as_object_mut() {
                obj.insert("entries".into(), Value::Array(entries.clone()));
            }
            let mut lines = vec![format!(
                "Keymap history ({} to undo, {} to redo; keeps the latest {}):",
                res["undo_depth"], res["redo_depth"], res["max_entries"]
            )];
            for e in &entries {
                lines.push(format!(
                    "  #{:<4} {:<7} {:<8} {}",
                    e["id"],
                    if e["applied"].as_bool() == Some(true) {
                        "done"
                    } else {
                        "undone"
                    },
                    e["source"].as_str().unwrap_or(""),
                    title(e)
                ));
            }
            if entries.is_empty() {
                lines.push("  (no changes yet)".into());
            }
            print_out(cli.json, &res, &lines.join("\n"));
            Ok(())
        }
        KeymapCmd::Combos { all } => {
            let snap = snapshot(cli)?;
            let combos: Vec<Value> = snap["combos"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter(|c| *all || c["output"].as_u64() != Some(0))
                .collect();
            let mut lines = vec![format!(
                "Combos ({} in use of {}):",
                snap["combos"].as_array().map_or(0, |c| c
                    .iter()
                    .filter(|c| c["output"].as_u64() != Some(0))
                    .count()),
                snap["combos"].as_array().map_or(0, Vec::len)
            )];
            for c in &combos {
                let mut c = c.clone();
                c["kind"] = json!("combo");
                lines.push(format!("  {:>2}: {}", c["index"], value(&c)));
            }
            print_out(cli.json, &json!({ "combos": combos }), &lines.join("\n"));
            Ok(())
        }
        KeymapCmd::Combo {
            index,
            keys,
            output,
            clear,
        } => {
            let (keys, output) = if *clear {
                (Vec::new(), 0)
            } else {
                let keys = keys
                    .as_deref()
                    .unwrap_or("")
                    .split(',')
                    .filter(|k| !k.trim().is_empty())
                    .map(parse_u16_keycode)
                    .collect::<Result<Vec<_>, _>>()?;
                if !(2..=4).contains(&keys.len()) {
                    return Err(format!(
                        "combo needs between 2 and 4 trigger keys (got {}); use --clear to remove a combo",
                        keys.len()
                    ));
                }
                (keys, keycode(output)?)
            };
            let label = if *clear {
                format!("Clear combo {index}")
            } else {
                format!("Combo {index}")
            };
            apply(
                cli,
                json!([{ "kind": "combo", "index": index, "keys": keys, "output": output }]),
                label,
            )?;
            Ok(())
        }
        KeymapCmd::TapDance {
            index,
            tap,
            hold,
            double_tap,
            tap_hold,
            term,
        } => {
            apply(
                cli,
                json!([{
                    "kind": "tap_dance", "index": index,
                    "on_tap": keycode(tap)?, "on_hold": keycode(hold)?,
                    "on_double_tap": keycode(double_tap)?, "on_tap_hold": keycode(tap_hold)?,
                    "tapping_term_ms": term,
                }]),
                format!("Tap dance {index}"),
            )?;
            Ok(())
        }
        KeymapCmd::Edit { path, label } => {
            let text = if path.as_os_str() == "-" {
                std::io::read_to_string(std::io::stdin()).map_err(|e| e.to_string())?
            } else {
                std::fs::read_to_string(path)
                    .map_err(|e| format!("read {}: {e}", path.display()))?
            };
            let changes: Value =
                serde_json::from_str(&text).map_err(|e| format!("parse changes: {e}"))?;
            let changes = match changes {
                Value::Object(mut o) if o.contains_key("changes") => o.remove("changes").unwrap(),
                other => other,
            };
            apply(
                cli,
                changes,
                label
                    .clone()
                    .unwrap_or_else(|| "fluxctl keymap edit".into()),
            )?;
            Ok(())
        }
    }
}
