use keyglass_bus::{Broker, FrameLayout, KeyboardGeometry, PublishOptions};
use keyglass_modules::{ModuleInstanceState, ModuleRegistry, ModuleRuntime};
use serde_json::{json, Value};
use std::path::PathBuf;

fn legends(layout: Option<&str>, keycodes: &[u16]) -> Vec<Value> {
    faces(layout, keycodes, &[])
}

fn faces(layout: Option<&str>, keycodes: &[u16], retained: &[(&str, Value)]) -> Vec<Value> {
    let bus = Broker::new("fixture");
    for (topic, payload) in retained {
        bus.publish(*topic, payload.clone(), PublishOptions::retained())
            .unwrap();
    }
    let keys: Vec<Value> = keycodes
        .iter()
        .map(|kc| json!({"keycode": kc, "source_layer": 0}))
        .collect();
    bus.publish(
        "keyboard/resolved_keys",
        json!({ "keys": keys }),
        PublishOptions::retained(),
    )
    .unwrap();
    let modules = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../modules");
    let registry = ModuleRegistry::new(modules, PathBuf::new(), PathBuf::new(), PathBuf::new());
    let mut runtime = ModuleRuntime::new(bus.clone(), KeyboardGeometry::build(FrameLayout::Iso));
    let states = ["keys-keymap", "keys-renderer", "keys-shortcuts"].map(|id| {
        let config = layout
            .filter(|_| id == "keys-keymap")
            .map(|l| ("legend_layout".to_owned(), json!(l)));
        (
            id.to_owned(),
            ModuleInstanceState {
                enabled: true,
                config: config.into_iter().collect(),
                ..Default::default()
            },
        )
    });
    runtime.sync_modules(&registry.discover(), &states.into_iter().collect());
    let mut now = 0;
    let mut frame = |runtime: &mut ModuleRuntime| {
        now += 16;
        runtime.step_frame(0.016, now);
        for module in runtime.statuses() {
            assert!(module.healthy, "{}: {:?}", module.id, module.last_error);
        }
    };
    frame(&mut runtime);
    frame(&mut runtime);
    let replies = bus
        .subscribe("keys/inspect/result", Default::default())
        .unwrap();
    (0..keycodes.len())
        .map(|key| {
            bus.publish(
                "keys/inspect/request",
                json!({ "key": key }),
                Default::default(),
            )
            .unwrap();
            frame(&mut runtime);
            replies.try_recv().unwrap().payload["face"].clone()
        })
        .collect()
}

#[test]
fn swiss_layout_shows_what_the_keys_type() {
    let faces = legends(
        Some("ch"),
        &[
            0x1C, 0x1D, 0x1F, 0x2F, 0x32, 0x33, 0x64, 0x021D, 0x0224, 0x04,
        ],
    );
    let labels: Vec<_> = faces.iter().map(|f| f["label"].as_str().unwrap()).collect();
    assert_eq!(labels, ["z", "y", "2", "ü", "$", "ö", "<", "Y", "/", "a"]);
    assert_eq!(faces[2]["shifted"], "\"");
    assert_eq!(faces[2]["corners"]["br"]["text"], "@");
    assert_eq!(faces[3]["corners"]["br"]["text"], "[");
    assert_eq!(faces[5]["shifted"], "é");
    assert_eq!(faces[6]["corners"]["br"]["text"], "\\");
}

#[test]
fn default_layout_stays_us() {
    let faces = legends(None, &[0x1C, 0x1F, 0x2F]);
    assert_eq!(faces[0]["label"], "y");
    assert_eq!(faces[1]["shifted"], "@");
    assert_eq!(faces[2]["label"], "[");
    assert!(faces[1]["corners"].is_null());
}

#[test]
fn shortcut_hints_sit_on_the_key_that_types_the_character() {
    let ctrl = |key: &str, usage: u16, label: &str| json!({"keyCode": key, "usage": usage, "mods": 1, "label": label});
    let ctrl_held = [
        (
            "host/connection",
            json!({"connected": true, "host_platform": "linux"}),
        ),
        (
            "keyboard/state",
            json!({"qmk_state_valid": true, "effective_mods": 1}),
        ),
        (
            "host/app/shortcuts",
            json!({"scope": "os", "overlays": [
                ctrl("KC_Z", 0x1D, "Undo"),
                ctrl("KC_Y", 0x1C, "Redo"),
                ctrl("KC_C", 0x06, "Copy"),
                ctrl("KC_MINS", 0x2D, "Zoom out"),
                ctrl("KC_SLSH", 0x38, "Comment"),
                ctrl("KC_F5", 0x3E, "Reload"),
            ]}),
        ),
    ];
    let keys = [0x1C, 0x1D, 0x06, 0x2D, 0x38, 0x3E];
    let labels = |layout| -> Vec<String> {
        faces(layout, &keys, &ctrl_held)
            .iter()
            .map(|f| f["label"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(
        labels(Some("ch")),
        ["Undo", "Redo", "Copy", "'", "Zoom out", "Reload"]
    );
    assert_eq!(
        labels(None),
        ["Redo", "Undo", "Copy", "Zoom out", "Comment", "Reload"]
    );
}
