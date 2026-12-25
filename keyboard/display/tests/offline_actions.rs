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

#[test]
fn lua_modules_observe_the_host_link_without_subscribing_to_the_bus() {
    let fixture = KeyboardFixture::new("lua-link");
    let module = fixture.0.join("bundled/link-test");
    std::fs::create_dir_all(&module).unwrap();
    std::fs::write(
        module.join("module.toml"),
        r#"
        id = "link-test"
        name = "Host Link"
        version = "1.0.0"
        description = "Shows whether the computer is available"
        author = "Keyglass"
        category = "widget"
        [entrypoints]
        script = "script.lua"
    "#,
    )
    .unwrap();
    std::fs::write(
        module.join("script.lua"),
        r#"
        function on_init()
            bus.publish("modules/link-test/state", host.is_connected(), true)
        end
        function on_host_connection_changed(connected)
            assert(connected == host.is_connected())
            bus.publish("modules/link-test/state", connected, true)
        end
    "#,
    )
    .unwrap();
    std::fs::write(
        fixture.0.join("modules_state.json"),
        r#"{"modules":{"link-test":{"enabled":true}}}"#,
    )
    .unwrap();
    let mut display = fixture.display();
    let topic = "modules/link-test/state";
    assert_eq!(retained(&display, topic), false, "initially standalone");
    let states = display.broker.subscribe(topic, Default::default()).unwrap();
    from_host(
        &mut display,
        topics::HOST_CONNECTION,
        json!({"connected":true}),
    );
    display.runtime.step_frame(0.016, 16);
    assert_eq!(states.try_recv().unwrap().payload, true);
    from_host(
        &mut display,
        topics::HOST_CONNECTION,
        json!({"connected":true,"host_asleep":true}),
    );
    display.runtime.step_frame(0.016, 32);
    assert!(
        states.try_recv().is_none(),
        "screen sleep is not a link change"
    );
    display.poll_host_liveness(Instant::now() + Duration::from_secs(30));
    display.runtime.step_frame(0.016, 48);
    assert_eq!(states.try_recv().unwrap().payload, false);
    from_host(
        &mut display,
        topics::HOST_CONNECTION,
        json!({"connected":true}),
    );
    display.runtime.step_frame(0.016, 64);
    assert_eq!(states.try_recv().unwrap().payload, true);
}

fn install_clock(fixture: &KeyboardFixture, config: Value) {
    let module = fixture.0.join("bundled/widget-clock");
    std::fs::create_dir_all(&module).unwrap();
    std::fs::write(
        module.join("module.toml"),
        include_str!("../../../modules/widget-clock/module.toml"),
    )
    .unwrap();
    std::fs::write(
        module.join("script.lua"),
        include_str!("../../../modules/widget-clock/script.lua"),
    )
    .unwrap();
    let state = json!({"modules":{"widget-clock":{"enabled":true,"slot":0,"slot_span":2.0,"config":config}}});
    std::fs::write(fixture.0.join("modules_state.json"), state.to_string()).unwrap();
}

#[test]
fn bundled_clock_uses_local_wall_time_even_after_the_computer_disconnects() {
    use keyglass_modules::DrawCommand;

    let fixture = KeyboardFixture::new("clock-local-time");
    install_clock(&fixture, json!({"use_24h":true}));
    let mut display = fixture.display();
    from_host(
        &mut display,
        topics::HOST_CONNECTION,
        json!({"connected":true}),
    );
    // A stale telemetry sample must not overwrite the system clock the bridge set.
    from_host(
        &mut display,
        "host/time",
        json!({"unix_sec":1_100_000_000,"tz_offset_sec":32400}),
    );
    let take_time = |display: &mut KeyboardV2Display, ms| {
        let time = || {
            let now = jiff::Zoned::now();
            (
                now.strftime("%H:%M").to_string(),
                now.strftime(":%S").to_string(),
            )
        };
        let before = time();
        let scene = display.runtime.step_frame(0.016, ms);
        let after = time();
        let texts: Vec<_> = scene
            .tile_draws
            .iter()
            .filter_map(|cmd| match cmd {
                DrawCommand::Text { text, .. } => Some(text),
                _ => None,
            })
            .collect();
        assert!(
            texts.contains(&&before.0) || texts.contains(&&after.0),
            "local time was absent: {texts:?}"
        );
        let seconds = texts
            .into_iter()
            .find(|text| *text == &before.1 || *text == &after.1)
            .expect("clock at double width should show local seconds");
        seconds.clone()
    };
    let online = take_time(&mut display, 1);
    display.on_host_disconnect();
    std::thread::sleep(Duration::from_millis(1100));
    let offline = take_time(&mut display, 1200);
    assert_ne!(
        online, offline,
        "the local clock must tick with no further host messages"
    );
}

#[test]
fn analog_and_roman_clock_faces_draw_ticking_hands_instead_of_digits() {
    use keyglass_modules::DrawCommand;

    for style in ["analog", "roman_light", "roman_dark"] {
        let fixture = KeyboardFixture::new(&format!("clock-{style}"));
        install_clock(&fixture, json!({"style":style}));
        let mut display = fixture.display();
        let mut lines = |ms| {
            let scene = display.runtime.step_frame(0.016, ms);
            assert!(
                !scene
                    .tile_draws
                    .iter()
                    .any(|cmd| matches!(cmd, DrawCommand::Text { .. })),
                "{style} must not draw the digital time"
            );
            let lines: Vec<_> = scene
                .tile_draws
                .iter()
                .filter(|cmd| matches!(cmd, DrawCommand::Line { .. }))
                .map(|cmd| format!("{cmd:?}"))
                .collect();
            assert!(lines.len() > 60, "{style} drew only {} lines", lines.len());
            lines
        };
        let before = lines(1);
        std::thread::sleep(Duration::from_millis(1100));
        assert_ne!(before, lines(1200), "the {style} hands must move");
    }
}

#[test]
fn analog_clock_hands_point_at_the_time_with_the_hour_hand_shorter() {
    use keyglass_modules::DrawCommand;

    // (hour, minute, hour hand direction, minute hand direction), as unit vectors on screen.
    let r = std::f32::consts::FRAC_1_SQRT_2;
    let cases = [
        (3, 0, (1.0, 0.0), (0.0, -1.0)),
        (9, 0, (-1.0, 0.0), (0.0, -1.0)),
        // Halfway between 10 and 11 is 315 degrees.
        (10, 30, (-r, -r), (0.0, 1.0)),
    ];
    for (hour, minute, hour_dir, minute_dir) in cases {
        let fixture = KeyboardFixture::new(&format!("clock-hands-{hour}-{minute}"));
        install_clock(&fixture, json!({"style":"analog"}));
        let script = fixture.0.join("bundled/widget-clock/script.lua");
        let fixed_time = format!(
            "clock = {{ local_time = function() return {}, 0 end }}\n{}",
            hour * 3600 + minute * 60,
            std::fs::read_to_string(&script).unwrap()
        );
        std::fs::write(&script, fixed_time).unwrap();

        let mut display = fixture.display();
        let scene = display.runtime.step_frame(0.016, 1);
        // The hands are the lines drawn after the 60 tick marks: hour, minute, second.
        let hands: Vec<_> = scene
            .tile_draws
            .iter()
            .filter_map(|cmd| match cmd {
                DrawCommand::Line { x1, y1, x2, y2, .. } => Some((x2 - x1, y2 - y1)),
                _ => None,
            })
            .skip(60)
            .collect();
        assert_eq!(hands.len(), 3);
        let length = |(x, y): (f32, f32)| x.hypot(y);
        for (hand, expected) in [(hands[0], hour_dir), (hands[1], minute_dir)] {
            let len = length(hand);
            assert!(
                (hand.0 / len - expected.0).abs() < 0.01
                    && (hand.1 / len - expected.1).abs() < 0.01,
                "{hour}:{minute:02} drew a hand toward {hand:?}, expected {expected:?}"
            );
        }
        assert!(
            length(hands[0]) < length(hands[1]) * 0.8,
            "{hour}:{minute:02} hour hand {} must be clearly shorter than minute hand {}",
            length(hands[0]),
            length(hands[1])
        );
    }
}
