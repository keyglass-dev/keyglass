use keyglass_bus::{topics, FrameLayout, PeerBusFrame};
use keyglass_display::v2_runtime::KeyboardV2Display;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant};

struct KeyboardFixture(PathBuf);

impl KeyboardFixture {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("kg-actions-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn display(&self) -> KeyboardV2Display {
        KeyboardV2Display::new(
            self.0.join("bundled"),
            self.0.join("installed"),
            self.0.join("local"),
            self.0.join("modules_state.json"),
            FrameLayout::Ansi,
            None,
        )
    }

    fn store(&self, label: &str) {
        let doc = json!({
            "slots": { "21": "mqtt.scenes_dim", "23": "keyboard.timer" },
            "entries": {
                "21": {
                    "action_id": "mqtt.scenes_dim", "module_id": "mqtt", "title": "Dim lights",
                    "short_label": label, "icon": "brightness", "accent": "#aabbcc", "dispatch": "host",
                    "topic": "modules/mqtt/scene", "payload": { "scene": "dim" }
                },
                "23": {
                    "action_id": "keyboard.timer", "module_id": "keyboard", "name": "Timer",
                    "dispatch": "keyboard", "mode": "hold", "topic": "modules/timer/command",
                    "payload": { "active": true }, "release_payload": { "active": false }, "retain": true
                }
            }
        });
        self.write(doc);
    }

    fn write(&self, doc: Value) {
        let staging = self.0.join("actions.staging");
        std::fs::write(&staging, serde_json::to_vec(&doc).unwrap()).unwrap();
        std::fs::rename(staging, self.0.join("module_actions.json")).unwrap();
    }
}

impl Drop for KeyboardFixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn retained(display: &KeyboardV2Display, topic: &str) -> Value {
    display.broker.get_retained(topic).unwrap().payload
}

fn from_host(display: &mut KeyboardV2Display, topic: &str, payload: Value) {
    display.on_mirror_frame(PeerBusFrame::Publish {
        source_node: "host".into(),
        topic: topic.into(),
        payload,
        retain: true,
        ttl_ms: None,
        origin: None,
    });
}

#[test]
fn action_faces_use_the_latest_synced_registry_when_the_daemon_goes_away() {
    let fixture = KeyboardFixture::new("lifecycle");
    fixture.store("Dim");
    let mut display = fixture.display();
    let catalog = retained(&display, topics::SYSTEM_ACTIONS);
    assert_eq!(
        retained(&display, topics::HOST_CONNECTION)["connected"],
        false
    );
    assert_eq!(catalog["slots"]["21"]["short_label"], "Dim");
    assert_eq!(catalog["slots"]["21"]["icon"], "brightness");
    assert_eq!(catalog["slots"]["21"]["keycode"], 0x7e15);
    assert_eq!(catalog["slots"]["21"]["dispatch"], "host");
    assert_eq!(catalog["module_slots"], json!({ "total": 472, "used": 2 }));

    let replies = display.on_mirror_frame(PeerBusFrame::Subscribe {
        node: "host".into(),
        session_id: 1,
        patterns: vec!["system/#".into(), "host/#".into()],
    });
    assert!(!replies
        .iter()
        .any(|f| matches!(f, PeerBusFrame::Publish { .. })));
    assert!(
        display.drain_mirror_outgoing().is_empty(),
        "fallbacks must not be sent to the host"
    );

    from_host(
        &mut display,
        topics::HOST_CONNECTION,
        json!({ "connected": true }),
    );
    let live = json!({ "slots": { "21": { "short_label": "Live" } } });
    from_host(&mut display, topics::SYSTEM_ACTIONS, live.clone());
    from_host(
        &mut display,
        "host/app/active",
        json!({ "app_id": "editor" }),
    );
    let probe = display.poll_host_liveness(Instant::now()).unwrap();
    assert!(matches!(probe, PeerBusFrame::Ping { .. }));

    fixture.store("New Sync");
    std::thread::sleep(Duration::from_millis(550));
    display.poll_reload();
    assert_eq!(retained(&display, topics::SYSTEM_ACTIONS), live);

    // Killing keyglassd needn't close the bridge's local Unix socket. Missed Pong(s) must
    // still flip host/connection, purge host app state, and reveal the most recent file.
    from_host(
        &mut display,
        "host/display/state",
        json!({ "asleep": true }),
    );
    display.poll_host_liveness(Instant::now() + Duration::from_secs(30));
    display.poll_power_and_host_state();
    assert!(!display.host_display_asleep);
    assert_eq!(
        retained(&display, topics::HOST_CONNECTION)["connected"],
        false
    );
    assert!(display.broker.get_retained("host/app/active").is_none());
    assert_eq!(
        retained(&display, topics::SYSTEM_ACTIONS)["slots"]["21"]["short_label"],
        "New Sync"
    );

    fixture.store("Offline Edit");
    std::thread::sleep(Duration::from_millis(550));
    display.poll_reload();
    assert_eq!(
        retained(&display, topics::SYSTEM_ACTIONS)["slots"]["21"]["short_label"],
        "Offline Edit"
    );

    // Reconnection wins again, then a physical disconnect chooses the same local fallback.
    from_host(
        &mut display,
        topics::HOST_CONNECTION,
        json!({ "connected": true }),
    );
    from_host(&mut display, topics::SYSTEM_ACTIONS, live.clone());
    assert_eq!(retained(&display, topics::SYSTEM_ACTIONS), live);
    display.on_host_disconnect();
    assert_eq!(
        retained(&display, topics::HOST_CONNECTION)["connected"],
        false
    );
    assert_eq!(
        retained(&display, topics::SYSTEM_ACTIONS)["slots"]["21"]["short_label"],
        "Offline Edit"
    );

    let scenes = display
        .broker
        .subscribe("modules/mqtt/scene", Default::default())
        .unwrap();
    display.ingest_bridge_ipc_line(r#"{"type":"flux_action","slot":21,"pressed":true}"#);
    assert!(
        scenes.try_recv().is_none(),
        "host-owned actions must not dispatch offline"
    );
    display.ingest_bridge_ipc_line(r#"{"type":"flux_action","slot":23,"pressed":true}"#);
    assert_eq!(
        retained(&display, "modules/timer/command"),
        json!({ "active": true })
    );
    display.ingest_bridge_ipc_line(r#"{"type":"flux_action","slot":23,"pressed":false}"#);
    assert_eq!(
        retained(&display, "modules/timer/command"),
        json!({ "active": false })
    );
}

#[test]
fn older_synced_files_keep_labels_and_use_any_synced_module_manifest_for_ownership() {
    let fixture = KeyboardFixture::new("legacy");
    let module = fixture.0.join("installed/mqtt");
    std::fs::create_dir_all(&module).unwrap();
    std::fs::write(
        module.join("module.toml"),
        r#"
        id = "mqtt"
        name = "Lighting"
        version = "1.0.0"
        description = "Publish lighting scenes"
        author = "Keyglass"
        category = "widget"
        host_requirement = "required"
    "#,
    )
    .unwrap();
    fixture.write(json!({
        "slots": { "21": "mqtt.scenes_dim", "23": "mqtt.scenes_medium" },
        "entries": { "21": { "action_id": "mqtt.scenes_dim", "module_id": "mqtt",
            "title": "Dim lights", "short_label": "Dim", "icon": "brightness" } }
    }));
    let display = fixture.display();
    let slots = retained(&display, topics::SYSTEM_ACTIONS)["slots"].clone();
    assert_eq!(slots["21"]["short_label"], "Dim");
    assert_eq!(slots["21"]["dispatch"], "host");
    assert_eq!(slots["23"]["action_id"], "mqtt.scenes_medium");
    assert_eq!(slots["23"]["keycode"], 0x7e17);
    assert_eq!(slots["23"]["dispatch"], "host");
}
