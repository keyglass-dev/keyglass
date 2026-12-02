use keyglass_bus::{topics, FrameLayout, PeerBusFrame, SubscribeOptions};
use keyglass_display::v2_runtime::KeyboardV2Display;
use serde_json::{json, Value};
use std::path::PathBuf;

struct KeyboardFixture(PathBuf);

impl KeyboardFixture {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("kg-legends-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn boot(&self) -> KeyboardV2Display {
        KeyboardV2Display::new(
            self.0.join("bundled"),
            self.0.join("installed"),
            self.0.join("local"),
            self.0.join("modules_state.json"),
            FrameLayout::Ansi,
            None,
        )
    }
}

impl Drop for KeyboardFixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn from_host(topic: &str, payload: Value) -> PeerBusFrame {
    PeerBusFrame::Publish {
        source_node: "host".into(),
        topic: topic.into(),
        payload,
        retain: true,
        ttl_ms: None,
        origin: Some("host".into()),
    }
}

#[test]
fn firmware_bindings_are_retained_and_mirrored_and_survive_a_display_reboot() {
    let fixture = KeyboardFixture::new("bindings");
    let mut display = fixture.boot();
    let dances = json!({"count": 1, "entries": [{"index": 0, "on_tap": 41, "on_hold": 0x7e20,
        "on_double_tap": 0, "on_tap_hold": 0, "tapping_term_ms": 250}]});
    let combos = json!({"count": 1, "entries": [{"index": 0, "keys": [4, 5, 0, 0], "output": 41}]});
    for (topic, ty, data) in [
        (topics::KEYBOARD_TAP_DANCES, "tap_dances", &dances),
        (topics::KEYBOARD_COMBOS, "combos", &combos),
    ] {
        display.ingest_bridge_ipc_line(&json!({"type": ty, "data": data}).to_string());
        let subscriber = display
            .broker
            .subscribe(topic, SubscribeOptions::with_retained())
            .unwrap();
        let observed = subscriber
            .try_recv()
            .expect("late keyboard module gets the retained table");
        assert_eq!(observed.payload, *data);
        assert_eq!(observed.origin.as_deref(), Some("keyboard"));
    }
    let host_subscribe = || PeerBusFrame::Subscribe {
        node: "host".into(),
        session_id: 1,
        patterns: vec![
            topics::KEYBOARD_TAP_DANCES.into(),
            topics::KEYBOARD_COMBOS.into(),
        ],
    };
    let replay = display.on_mirror_frame(host_subscribe());
    for (expected, data) in [
        (topics::KEYBOARD_TAP_DANCES, &dances),
        (topics::KEYBOARD_COMBOS, &combos),
    ] {
        assert!(replay
            .iter()
            .any(|frame| matches!(frame, PeerBusFrame::Publish {
            source_node, topic, payload, retain: true, ..
        } if source_node == "keyboard" && topic == expected && payload == data)));
    }
    // An older daemon may still push its Vial snapshot; it can't override the firmware.
    let legacy = json!({"count": 0, "entries": []});
    display.on_mirror_frame(from_host(topics::KEYBOARD_TAP_DANCES, legacy.clone()));
    display.on_host_disconnect();
    assert_eq!(
        display
            .broker
            .get_retained(topics::KEYBOARD_TAP_DANCES)
            .unwrap()
            .payload,
        dances
    );
    drop(display);

    let mut rebooted = fixture.boot();
    assert_eq!(
        rebooted
            .broker
            .get_retained(topics::KEYBOARD_TAP_DANCES)
            .unwrap()
            .payload,
        dances
    );
    assert_eq!(
        rebooted
            .broker
            .get_retained(topics::KEYBOARD_COMBOS)
            .unwrap()
            .payload,
        combos
    );
    assert!(
        rebooted.on_mirror_frame(host_subscribe()).is_empty(),
        "a startup cache isn't a live firmware report"
    );
    // A firmware without the UART capability can still use an attached daemon's Vial fallback.
    rebooted.ingest_bridge_ipc_line(r#"{"type":"key_state","binding_tables":false}"#);
    rebooted.on_mirror_frame(from_host(topics::KEYBOARD_TAP_DANCES, legacy.clone()));
    assert_eq!(
        rebooted
            .broker
            .get_retained(topics::KEYBOARD_TAP_DANCES)
            .unwrap()
            .payload,
        legacy
    );
    assert!(rebooted
        .broker
        .get_retained(topics::KEYBOARD_COMBOS)
        .is_none());
}

#[test]
fn layer_names_receive_live_edits_and_reappear_on_battery_after_restart() {
    let fixture = KeyboardFixture::new("layer-names");
    let mut display = fixture.boot();
    let names = json!({"2": "Nav"});
    display.on_mirror_frame(from_host(topics::KEYBOARD_LAYER_NAMES, names.clone()));
    display.on_host_disconnect();
    let topic = topics::KEYBOARD_LAYER_NAMES;
    assert_eq!(display.broker.get_retained(topic).unwrap().payload, names);
    drop(display);
    let mut rebooted = fixture.boot();
    assert_eq!(rebooted.broker.get_retained(topic).unwrap().payload, names);

    rebooted.on_mirror_frame(from_host(topic, json!({})));
    drop(rebooted);
    assert_eq!(
        fixture.boot().broker.get_retained(topic).unwrap().payload,
        json!({})
    );
}
