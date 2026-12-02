use super::*;
use crate::api::state::ApiState;
use std::path::Path;

const W: (u8, u8, u8) = (0, 2, 2);
const MT_CTRL_W: u16 = 0x211A;
const DOOM: u16 = 0x7E20;
const KC_E: u16 = 0x08;

/// A Vial keyboard answering the way vial-qmk does: 16 layers, 32 tap dances and 32 combos.
struct Keyboard {
    keymap: Mutex<Vec<[[u16; 16]; 6]>>,
    entries: Mutex<BTreeMap<(u8, u8), [u16; 5]>>,
    /// Keycodes the firmware won't store (Vial's keycode firewall), stored as 0 instead.
    firewall: Vec<u16>,
    /// Transfers that succeed before the cable is pulled.
    unplug_after: Mutex<Option<usize>>,
}

impl Keyboard {
    fn new() -> Self {
        let mut layer0 = [[0x0001; 16]; 6];
        layer0[W.1 as usize][W.2 as usize] = MT_CTRL_W;
        layer0[2][3] = KC_E;
        let mut keymap = vec![[[0x0001; 16]; 6]; 16];
        keymap[0] = layer0;
        Self {
            keymap: Mutex::new(keymap),
            entries: Mutex::default(),
            firewall: vec![0x7C00],
            unplug_after: Mutex::new(None),
        }
    }
    fn key(&self, (l, r, c): (u8, u8, u8)) -> u16 {
        self.keymap.lock().unwrap()[l as usize][r as usize][c as usize]
    }
    fn set(&self, (l, r, c): (u8, u8, u8), kc: u16) {
        self.keymap.lock().unwrap()[l as usize][r as usize][c as usize] = kc;
    }
    fn combo(&self, index: u8) -> [u16; 5] {
        self.entries
            .lock()
            .unwrap()
            .get(&(3, index))
            .copied()
            .unwrap_or_default()
    }
}

impl DeviceSink for Keyboard {
    fn is_connected(&self) -> (bool, bool) {
        (true, true)
    }
    fn vial_xfer(&self, cmd: &[u8; 32]) -> Result<[u8; 32], String> {
        if let Some(left) = self.unplug_after.lock().unwrap().as_mut() {
            if *left == 0 {
                return Err("Vial HID write failed: device unplugged".into());
            }
            *left -= 1;
        }
        let mut r = *cmd;
        let mut keymap = self.keymap.lock().unwrap();
        match cmd[0] {
            0x11 => r[1] = keymap.len() as u8,
            0x04 => {
                let kc = keymap[cmd[1] as usize][cmd[2] as usize][cmd[3] as usize];
                r[4..6].copy_from_slice(&kc.to_be_bytes());
            }
            0x05 => {
                let kc = u16::from_be_bytes([cmd[4], cmd[5]]);
                let kept = if self.firewall.contains(&kc) { 0 } else { kc };
                keymap[cmd[1] as usize][cmd[2] as usize][cmd[3] as usize] = kept;
            }
            0x12 => {
                let flat: Vec<u8> = keymap
                    .iter()
                    .flat_map(|l| l.iter().flatten().flat_map(|k| k.to_be_bytes()))
                    .collect();
                let off = u16::from_be_bytes([cmd[1], cmd[2]]) as usize;
                let n = cmd[3] as usize;
                r[4..4 + n].copy_from_slice(&flat[off..off + n]);
            }
            0xFE if cmd[1] == 0x0D => {
                let (op, index) = (cmd[2], cmd[3]);
                r = [0; 32];
                let mut entries = self.entries.lock().unwrap();
                match op {
                    0 => r[..2].copy_from_slice(&[32, 32]),
                    _ if index >= 32 => r[0] = 1,
                    1 | 3 => {
                        let words = entries.get(&(op, index)).copied().unwrap_or_default();
                        for (i, w) in words.iter().enumerate() {
                            r[1 + 2 * i..3 + 2 * i].copy_from_slice(&w.to_le_bytes());
                        }
                    }
                    2 | 4 => {
                        let words = std::array::from_fn(|i| {
                            u16::from_le_bytes([cmd[4 + 2 * i], cmd[5 + 2 * i]])
                        });
                        entries.insert((op - 1, index), words);
                    }
                    _ => r[0] = 1,
                }
            }
            _ => r[0] = 0xFF,
        }
        Ok(r)
    }
    fn versions(&self) -> Value {
        json!({})
    }
    fn send_live_json(&self, _: &Value) -> Result<(), String> {
        Ok(())
    }
    fn set_active_profile(&self, _: u32) -> Result<(), String> {
        Ok(())
    }
    fn set_language(&self, _: u32) -> Result<(), String> {
        Ok(())
    }
    fn set_platform(&self, _: u32) -> Result<(), String> {
        Ok(())
    }
    fn save_config_dir(&self, _: &Value) -> Result<(), String> {
        Ok(())
    }
}

struct Daemon {
    dir: PathBuf,
    v2: Arc<V2State>,
}

impl Daemon {
    fn start() -> Self {
        let dir = std::env::temp_dir().join(ApiState::generate_csprng_token().unwrap());
        Self::start_in(&dir)
    }
    fn start_in(dir: &Path) -> Self {
        Self {
            dir: dir.to_owned(),
            v2: V2State::new(Some(dir.to_owned()), None),
        }
    }
    fn restart(&mut self) {
        self.v2 = V2State::new(Some(self.dir.clone()), None);
    }
    fn edit(&self, kb: &Keyboard, label: &str, changes: Vec<Change>) -> Outcome {
        edit(
            &self.v2,
            kb,
            EditRequest {
                changes,
                label: Some(label.into()),
                source: Some("studio".into()),
            },
        )
    }
    fn undo(&self, kb: &Keyboard) -> Outcome {
        undo(&self.v2, kb, StepRequest::default())
    }
    fn redo(&self, kb: &Keyboard) -> Outcome {
        redo(&self.v2, kb, StepRequest::default())
    }
    fn published(&self) -> Value {
        self.v2.broker.get_retained(TOPIC).unwrap().payload
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn key((layer, row, col): (u8, u8, u8), keycode: u16) -> Change {
    Change::Key {
        layer,
        row,
        col,
        keycode,
    }
}

fn combo(index: u8, keys: &[u16], output: u16) -> Change {
    Change::Combo {
        index,
        keys: keys.to_vec(),
        output,
    }
}

#[test]
fn replacing_w_by_mistake_is_undone_and_redone_on_the_keyboard() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();

    let done = daemon
        .edit(&kb, "W on macOS → Play / Exit DOOM", vec![key(W, DOOM)])
        .unwrap();
    assert_eq!(kb.key(W), DOOM);
    assert_eq!(done["entry"]["changes"][0]["before"]["keycode"], MT_CTRL_W);
    assert_eq!(done["entry"]["changes"][0]["after"]["keycode"], DOOM);
    assert_eq!(
        done["history"]["undo"]["label"],
        "W on macOS → Play / Exit DOOM"
    );

    let undone = daemon.undo(&kb).unwrap();
    assert_eq!(kb.key(W), MT_CTRL_W);
    assert_eq!(undone["changes"], json!([key(W, MT_CTRL_W)]));
    assert_eq!(undone["history"]["can_undo"], false);
    assert_eq!(undone["history"]["redo"]["id"], done["entry"]["id"]);
    // Everyone watching sees the value the keyboard read back.
    let seen = daemon.published();
    assert_eq!(seen["last"]["op"], "undo");
    assert_eq!(seen["last"]["changes"], json!([key(W, MT_CTRL_W)]));
    assert_eq!(seen["revision"], undone["revision"]);

    daemon.redo(&kb).unwrap();
    assert_eq!(kb.key(W), DOOM);
    assert_eq!(daemon.redo(&kb).unwrap_err().status, StatusCode::CONFLICT);
}

#[test]
fn pasting_a_whole_layer_is_one_step_to_undo() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    let paste: Vec<Change> = (0..6)
        .flat_map(|r| (0..16).map(move |c| key((0, r, c), 0x04)))
        .collect();
    let done = daemon.edit(&kb, "Paste layer", paste).unwrap();
    assert_eq!(done["entry"]["change_count"], 96);
    assert_eq!(kb.key(W), 0x04);

    daemon.undo(&kb).unwrap();
    assert_eq!(kb.key(W), MT_CTRL_W);
    assert_eq!(kb.key((0, 2, 3)), KC_E);
    assert_eq!(kb.key((0, 5, 15)), 0x0001);
}

#[test]
fn the_history_outlasts_a_daemon_restart() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    daemon.edit(&kb, "W → DOOM", vec![key(W, DOOM)]).unwrap();

    let mut daemon = daemon;
    daemon.restart();
    let history = history(&daemon.v2);
    assert_eq!(history["undo"]["label"], "W → DOOM");
    assert_eq!(history["entries"][0]["source"], "studio");
    daemon.undo(&kb).unwrap();
    assert_eq!(kb.key(W), MT_CTRL_W);
}

#[test]
fn the_history_keeps_the_latest_steps() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    for i in 0..MAX_ENTRIES + 5 {
        daemon
            .edit(&kb, "step", vec![key(W, 0x04 + (i % 2) as u16)])
            .unwrap();
    }
    let h = history(&daemon.v2);
    assert_eq!(h["undo_depth"], MAX_ENTRIES);
    assert_eq!(h["entries"].as_array().unwrap().len(), MAX_ENTRIES);
}

#[test]
fn a_change_that_leaves_the_keyboard_as_it_is_is_not_a_step() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    let same = daemon.edit(&kb, "same", vec![key(W, MT_CTRL_W)]).unwrap();
    assert_eq!(same["entry"], Value::Null);
    assert_eq!(same["unchanged"], 1);
    assert_eq!(history(&daemon.v2)["can_undo"], false);
}

#[test]
fn a_new_change_after_undo_replaces_what_could_be_redone() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    daemon.edit(&kb, "W → DOOM", vec![key(W, DOOM)]).unwrap();
    daemon.undo(&kb).unwrap();
    daemon
        .edit(&kb, "E → A", vec![key((0, 2, 3), 0x04)])
        .unwrap();
    let h = history(&daemon.v2);
    assert_eq!(h["can_redo"], false);
    assert_eq!(h["entries"].as_array().unwrap().len(), 1);
}

#[test]
fn undo_wont_overwrite_a_key_changed_outside_the_history() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    daemon.edit(&kb, "W → DOOM", vec![key(W, DOOM)]).unwrap();
    kb.set(W, 0x05); // e.g. the Vial app, straight over USB

    let refused = daemon.undo(&kb).unwrap_err();
    assert_eq!(refused.status, StatusCode::CONFLICT);
    assert!(refused.body["error"]
        .as_str()
        .unwrap()
        .starts_with("Key L0 R2 C2 changed since"));
    assert_eq!(refused.body["drifted"][0]["current"]["keycode"], 0x05);
    assert_eq!(kb.key(W), 0x05);

    undo(
        &daemon.v2,
        &kb,
        StepRequest {
            force: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(kb.key(W), MT_CTRL_W);
}

#[test]
fn an_old_undo_button_doesnt_undo_a_newer_change() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    let first = daemon.edit(&kb, "W → DOOM", vec![key(W, DOOM)]).unwrap();
    daemon
        .edit(&kb, "E → A", vec![key((0, 2, 3), 0x04)])
        .unwrap();
    let stale = StepRequest {
        expect: first["entry"]["id"].as_u64(),
        ..Default::default()
    };
    let refused = undo(&daemon.v2, &kb, stale).unwrap_err();
    assert_eq!(refused.status, StatusCode::CONFLICT);
    assert_eq!(refused.body["latest"]["label"], "E → A");
    assert_eq!(kb.key((0, 2, 3)), 0x04);
}

#[test]
fn a_combo_plays_doom_and_survives_export_and_import() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    daemon
        .edit(&kb, "Combo", vec![combo(0, &[MT_CTRL_W, KC_E], DOOM)])
        .unwrap();
    assert_eq!(kb.combo(0), [MT_CTRL_W, KC_E, 0, 0, DOOM]);
    let snap = snapshot(&daemon.v2, &kb).unwrap();
    assert_eq!(
        snap["combos"][0],
        json!({"index": 0, "keys": [MT_CTRL_W, KC_E], "output": DOOM})
    );
    assert_eq!(snap["layer_count"], 16);

    let file = export(&daemon.v2, &kb).unwrap();
    assert_eq!(file["combos"].as_array().unwrap().len(), 32);
    let setup: Setup = serde_json::from_value(file).unwrap();

    let fresh = Keyboard::new();
    let imported = import(
        &daemon.v2,
        &fresh,
        ImportRequest {
            setup,
            label: Some("Import backup.json".into()),
            source: Some("fluxctl".into()),
        },
    )
    .unwrap();
    assert_eq!(fresh.combo(0), [MT_CTRL_W, KC_E, 0, 0, DOOM]);
    assert_eq!(imported["entry"]["change_count"], 1);

    daemon.undo(&fresh).unwrap();
    assert_eq!(fresh.combo(0), [0; 5]);
}

#[test]
fn a_combo_that_would_swallow_keys_or_cant_fire_is_refused() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    for (bad, why) in [
        (combo(0, &[MT_CTRL_W], DOOM), "at least 2 keys"),
        (
            combo(0, &[MT_CTRL_W, KC_E], 0),
            "choose what the combo does",
        ),
        (combo(0, &[KC_E, KC_E], DOOM), "same key twice"),
        (combo(32, &[MT_CTRL_W, KC_E], DOOM), "has 32 combos"),
    ] {
        let refused = daemon.edit(&kb, "bad", vec![bad]).unwrap_err();
        assert_eq!(refused.status, StatusCode::BAD_REQUEST);
        assert!(
            refused.body["error"].as_str().unwrap().contains(why),
            "{why}"
        );
    }
    assert_eq!(kb.combo(0), [0; 5]);
    // Clearing one is fine.
    daemon.edit(&kb, "clear", vec![combo(1, &[], 0)]).unwrap();
}

#[test]
fn layer_16_exists_and_layer_17_doesnt() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    daemon
        .edit(&kb, "L15", vec![key((15, 0, 0), 0x04)])
        .unwrap();
    assert_eq!(kb.key((15, 0, 0)), 0x04);
    let refused = daemon
        .edit(&kb, "L16", vec![key((16, 0, 0), 0x04)])
        .unwrap_err();
    assert!(refused.body["error"]
        .as_str()
        .unwrap()
        .contains("16 layers"));
}

#[test]
fn a_keyboard_unplugged_partway_says_what_changed_and_that_part_can_be_undone() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    let paste: Vec<Change> = (0..4).map(|c| key((1, 0, c), 0x04)).collect();
    // Counts (2), layer 1 (7 reads of 28 bytes), then two keys (set + readback) before the cable goes.
    *kb.unplug_after.lock().unwrap() = Some(2 + 7 + 4);
    let failed = daemon.edit(&kb, "Paste", paste).unwrap_err();
    assert_eq!(failed.status, StatusCode::BAD_GATEWAY);
    assert!(
        failed.body["error"]
            .as_str()
            .unwrap()
            .starts_with("Made 2 of 4 changes; Key L1 R0 C2:"),
        "{}",
        failed.body["error"]
    );
    assert_eq!(failed.body["not_attempted"], 1);
    assert_eq!(failed.body["entry"]["change_count"], 2);

    *kb.unplug_after.lock().unwrap() = None;
    daemon.undo(&kb).unwrap();
    assert_eq!(kb.key((1, 0, 0)), 0x0001);
    assert_eq!(kb.key((1, 0, 1)), 0x0001);
}

#[test]
fn a_keycode_the_keyboard_wont_keep_is_reported() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    let refused = daemon.edit(&kb, "boot", vec![key(W, 0x7C00)]).unwrap_err();
    assert!(refused.body["error"]
        .as_str()
        .unwrap()
        .contains("kept 0x0000 instead of 0x7C00"));
    // What it did store is in the history, so it can be undone.
    daemon.undo(&kb).unwrap();
    assert_eq!(kb.key(W), MT_CTRL_W);
}

#[test]
fn raw_vial_packets_cant_change_the_keymap_behind_the_history() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    let mut set = [0u8; 32];
    set[..6].copy_from_slice(&[0x05, 0, 2, 2, 0x7E, 0x20]);
    let refused = daemon.v2.vial_passthrough(&kb, &set).unwrap_err();
    assert!(refused.contains("/v2/keymap/edit"));
    assert_eq!(kb.key(W), MT_CTRL_W);
    let mut get = [0u8; 32];
    get[..4].copy_from_slice(&[0x04, 0, 2, 2]);
    assert_eq!(
        daemon.v2.vial_passthrough(&kb, &get).unwrap()[4..6],
        [0x21, 0x1A]
    );
}

#[test]
fn a_tap_dance_and_the_key_using_it_are_one_step() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    let dance = Change::TapDance {
        index: 3,
        on_tap: 0x29,
        on_hold: 0x5264,
        on_double_tap: 0,
        on_tap_hold: 0,
        tapping_term_ms: 200,
    };
    daemon
        .edit(&kb, "Esc / TG(4)", vec![dance, key(W, 0x5703)])
        .unwrap();
    daemon.undo(&kb).unwrap();
    assert_eq!(kb.key(W), MT_CTRL_W);
    assert_eq!(kb.entries.lock().unwrap()[&(1, 3)], [0; 5]);
}

#[tokio::test]
async fn studio_and_fluxctl_share_one_history_over_http() {
    use tower::ServiceExt;
    let daemon = Daemon::start();
    let kb = Arc::new(Keyboard::new());
    let state = ApiState::with_v2(
        kb.clone(),
        Some("t0ken".into()),
        std::time::Duration::from_secs(20),
        daemon.dir.join("icons"),
        daemon.v2.clone(),
    );
    let app = crate::api::build_router(state);
    let call = |method: &str, path: &str, body: Option<Value>| {
        let req = axum::http::Request::builder()
            .method(method)
            .uri(path)
            .header("authorization", "Bearer t0ken")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                body.map(|b| b.to_string()).unwrap_or_default(),
            ))
            .unwrap();
        let app = app.clone();
        async move {
            let res = app.oneshot(req).await.unwrap();
            let status = res.status();
            let bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
                .await
                .unwrap();
            (status, serde_json::from_slice::<Value>(&bytes).unwrap())
        }
    };

    let (status, body) = call(
        "POST",
        "/v2/keymap/edit",
        Some(json!({"changes": [key(W, DOOM)], "label": "Set L0 (2,2)", "source": "fluxctl"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(kb.key(W), DOOM);

    let (_, keymap) = call("GET", "/v2/keymap", None).await;
    assert_eq!(keymap["layers"][0][2][2], DOOM);
    assert_eq!(keymap["history"]["undo"]["source"], "fluxctl");

    let (status, _) = call("POST", "/v2/keymap/undo", Some(json!({}))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(kb.key(W), MT_CTRL_W);
    let (_, history) = call("GET", "/v2/keymap/history", None).await;
    assert_eq!(history["entries"][0]["applied"], false);

    let (status, body) = call("POST", "/v2/keymap/edit", Some(json!({"changes": "W"}))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"]
        .as_str()
        .unwrap()
        .starts_with("Invalid request"));

    let (status, body) = call(
        "POST",
        "/v2/vial/xfer",
        Some(json!({"data": [0x05, 0, 2, 2, 0x7E, 0x20]})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert!(body["error"].as_str().unwrap().contains("/v2/keymap/edit"));
    assert_eq!(kb.key(W), MT_CTRL_W);
}

#[test]
fn a_backup_from_a_16_layer_keyboard_restores_its_last_key_and_wont_fit_an_8_layer_one() {
    let daemon = Daemon::start();
    let kb = Keyboard::new();
    kb.set((15, 5, 15), 0x7E15);
    let setup: Setup = serde_json::from_value(export(&daemon.v2, &kb).unwrap()).unwrap();

    let small = Keyboard::new();
    small.keymap.lock().unwrap().truncate(8);
    let req = |setup: &Setup| ImportRequest {
        setup: setup.clone(),
        label: None,
        source: None,
    };
    let refused = import(&daemon.v2, &small, req(&setup)).unwrap_err();
    assert!(refused.body["error"]
        .as_str()
        .unwrap()
        .contains("the keyboard has 8"));

    let fresh = Keyboard::new();
    import(&daemon.v2, &fresh, req(&setup)).unwrap();
    assert_eq!(fresh.key((15, 5, 15)), 0x7E15);
    // An older backup without combos or tap dances, and with text keycodes, still imports.
    let old: Setup =
        serde_json::from_value(json!({"layers": [[[], [], [1, 1, "0x211A", "0x0004"]]]})).unwrap();
    let res = import(&daemon.v2, &fresh, req(&old)).unwrap();
    assert_eq!(res["unchanged"], 3);
    assert_eq!(fresh.key((0, 2, 3)), 0x04);
}
