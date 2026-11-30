//! Exercise the bundled legend provider and renderer together, via the same face inspection
//! protocol as `fluxctl keys explain`. No daemon, keyboard, or GPU needed.
use keyglass_bus::{Broker, FrameLayout, KeyboardGeometry, PublishOptions};
use keyglass_modules::{ModuleInstanceState, ModuleRegistry, ModuleRuntime};
use serde_json::{json, Value};
use std::path::PathBuf;

fn retained(bus: &Broker, topic: &str, value: Value) {
    bus.publish(topic, value, PublishOptions::retained())
        .unwrap();
}

struct Display {
    bus: Broker,
    runtime: ModuleRuntime,
    now: u64,
}

impl Display {
    fn start(bus: Broker) -> Self {
        let modules = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../modules");
        let registry = ModuleRegistry::new(modules, PathBuf::new(), PathBuf::new(), PathBuf::new());
        let mut runtime =
            ModuleRuntime::new(bus.clone(), KeyboardGeometry::build(FrameLayout::Ansi));
        let states = ["keys-keymap", "keys-renderer", "keys-shortcuts"].map(|id| {
            (
                id.to_owned(),
                ModuleInstanceState {
                    enabled: true,
                    ..Default::default()
                },
            )
        });
        runtime.sync_modules(&registry.discover(), &states.into());
        Self {
            bus,
            runtime,
            now: 0,
        }
    }

    fn frame(&mut self) {
        self.now += 16;
        self.runtime.step_frame(0.016, self.now);
        for module in self.runtime.statuses() {
            assert!(module.healthy, "{}: {:?}", module.id, module.last_error);
        }
    }

    fn face(&mut self, key: u16) -> Value {
        // Allow updates from other modules to reach the renderer, then ask for the winning face.
        self.frame();
        self.frame();
        let replies = self
            .bus
            .subscribe("keys/inspect/result", Default::default())
            .unwrap();
        self.bus
            .publish(
                "keys/inspect/request",
                json!({"key": key}),
                Default::default(),
            )
            .unwrap();
        self.frame();
        replies.try_recv().expect("renderer should answer").payload["face"].clone()
    }
}

fn dance(index: u8, tap: u16, hold: u16) -> Value {
    json!({"index":index, "on_tap":tap, "on_hold":hold, "on_double_tap":0,
           "on_tap_hold":0, "tapping_term_ms":180})
}

#[test]
fn lock_dance_follows_host_and_live_edits() {
    let bus = Broker::new("fixture");
    retained(&bus, "host/connection", json!({"host_platform":"macos"}));
    retained(&bus, "keyboard/layer_names", json!({"2":"Nav"}));
    retained(
        &bus,
        "keyboard/resolved_keys",
        json!({"keys":[{"keycode":0x5701,"source_layer":0}]}),
    );
    let dances = |tap, hold| json!({"count":2,"entries":[dance(0, 0, 0), dance(1, tap, hold)]});
    retained(&bus, "keyboard/tap_dances", dances(0x0914, 0x5262)); // Ctrl+Cmd+Q / TG(2)
    let mut display = Display::start(bus.clone());
    let lock = display.face(0);
    assert_eq!(lock["icon"], "lock");
    assert_eq!(lock["corners"]["tr"]["text"], "Nav");

    // An edited slot is immediately reflected even if the keymap still says TD(1).
    retained(&bus, "keyboard/tap_dances", dances(0x080f, 0x5262)); // GUI+L
    let mac_chord = display.face(0);
    assert_eq!(mac_chord["label"], "Cmd+L");
    assert!(mac_chord["icon"].is_null(), "Cmd+L does not lock a Mac");
    retained(&bus, "host/connection", json!({"host_platform":"windows"}));
    retained(
        &bus,
        "keyboard/layer_names",
        json!({"2":"Navigation tools"}),
    );
    let win_lock = display.face(0);
    assert_eq!(win_lock["icon"], "lock");
    assert_eq!(
        win_lock["corners"]["tr"]["text"], "L2",
        "long names must fit a cap"
    );

    retained(&bus, "keyboard/tap_dances", json!({"count":0,"entries":[]}));
    let unknown = display.face(0);
    assert_eq!(unknown["label"], "TD1");
    assert!(
        unknown["corners"].is_null(),
        "cleared slots must not show stale bindings"
    );
}

#[test]
fn transparent_positions_show_the_resolved_action_or_nothing() {
    let bus = Broker::new("fixture");
    // If only a legacy map is available, an unresolved transparent binding has no legend.
    retained(
        &bus,
        "keyboard/keymap",
        json!({"layers":[{"keyActions":[{"keyCode":"KC_TRNS"}]}]}),
    );
    let mut display = Display::start(bus.clone());
    assert!(display.face(0)["label"].is_null());

    // On L2, the firmware's resolved key is the action from L0. A TD tapping that action
    // should present the same legend, accent and icon as the direct inherited binding.
    retained(&bus, "keyboard/state", json!({"active_layer_bitfield":5}));
    retained(
        &bus,
        "system/actions",
        json!({"slots":{"14":{"short_label":"Focus","icon":"star","accent":"#ff8844"}}}),
    );
    retained(
        &bus,
        "keyboard/tap_dances",
        json!({"count":1,"entries":[dance(0, 0x7e0e, 0)]}),
    );
    retained(
        &bus,
        "keyboard/resolved_keys",
        json!({"keys":[
        {"keycode":0x7e0e,"source_layer":0}, {"keycode":0x5700,"source_layer":2}]}),
    );
    let inherited = display.face(0);
    assert_eq!(inherited["label"], "Focus");
    assert_eq!(inherited["icon"], "star");
    assert_eq!(inherited["color"], "#ff8844");
    assert_eq!(display.face(1), inherited);
    retained(
        &bus,
        "keyboard/resolved_keys",
        json!({"keys":[{"keycode":1,"source_layer":0}]}),
    );
    assert!(
        display.face(0)["label"].is_null(),
        "all-transparent must not resurrect the offline ANSI preview"
    );
}

#[test]
fn layer_keys_keep_their_operation_as_well_as_their_target() {
    let bus = Broker::new("fixture");
    // The OSM block sits between OSL and TT, but takes a modifier, not a layer number.
    let keys: Vec<_> = [0x5242, 0x5262, 0x5282, 0x52a8, 0x52c2]
        .map(|kc| json!({"keycode":kc,"source_layer":0}))
        .into();
    retained(&bus, "keyboard/resolved_keys", json!({"keys":keys}));
    retained(&bus, "keyboard/layer_names", json!({"2":"Media"}));
    retained(&bus, "host/connection", json!({"host_platform":"macos"}));
    let mut display = Display::start(bus);
    for (key, label) in ["DF Media", "TG Media", "OSL Media", "OS Cmd", "TT Media"]
        .into_iter()
        .enumerate()
    {
        assert_eq!(display.face(key as u16)["label"], label);
    }
}

#[test]
fn shortcuts_and_caps_badges_follow_the_resolved_keys_not_their_factory_positions() {
    let bus = Broker::new("fixture");
    retained(
        &bus,
        "host/connection",
        json!({"connected":true,"host_platform":"linux"}),
    );
    retained(&bus, "host/app/active", json!({"app_id":"example.editor"}));
    retained(
        &bus,
        "host/app/shortcuts",
        json!({"app":"example.editor", "overlays":[{"keyCode":"KC_C", "usage":6,"mods":1,"label":"Clip"}]}),
    );
    retained(
        &bus,
        "keyboard/state",
        json!({"qmk_state_valid":true,"effective_mods":1,"caps_lock":true}),
    );
    retained(
        &bus,
        "keyboard/resolved_keys",
        json!({"keys":[{"keycode":6},{"keycode":6},{"keycode":0x39}]}),
    );
    let mut display = Display::start(bus.clone());
    assert_eq!(display.face(0)["label"], "Clip");
    assert_eq!(display.face(1)["label"], "Clip");
    assert!(display.face(2)["corners"]["tr"]["dot"] == true);
    assert!(display.face(63)["label"].is_null()); // factory C now types something else
    retained(&bus, "host/app/active", json!({"app_id":"elsewhere"}));
    assert_eq!(display.face(0)["label"], "c");
    retained(
        &bus,
        "keyboard/resolved_keys",
        json!({"keys":[{"keycode":0x39},{"keycode":4}]}),
    );
    assert!(display.face(0)["corners"]["tr"]["dot"] == true);
    assert!(display.face(2)["corners"].is_null());
}

#[test]
fn custom_position_names_still_follow_the_layer_zero_map() {
    let bus = Broker::new("fixture");
    retained(
        &bus,
        "keyboard/keymap",
        json!({"layers":[{"keyActions":[{"keyCode":"KC_B"},{"keyCode":"KC_A"}]}]}),
    );
    retained(
        &bus,
        "keys/providers/custom-example",
        json!({"priority":100,"rules":[{"key":"KC_A","label":"Named position"}]}),
    );
    let mut display = Display::start(bus.clone());
    assert_eq!(display.face(1)["label"], "Named position");
    retained(
        &bus,
        "keyboard/keymap",
        json!({"layers":[{"keyActions":[{"keyCode":"KC_A"},{"keyCode":"KC_B"}]}]}),
    );
    assert_eq!(display.face(0)["label"], "Named position");
    assert_eq!(display.face(1)["label"], "b");
}
