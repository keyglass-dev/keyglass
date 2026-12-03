//! Exercise the bundled legend provider and renderer together, via the same face inspection
//! protocol as `fluxctl keys explain`. No daemon, keyboard, or GPU needed.
use keyglass_bus::{Broker, FrameLayout, KeyboardGeometry, PublishOptions};
use keyglass_modules::{
    DrawCommand, FrameScene, ModuleInstanceState, ModuleRegistry, ModuleRuntime,
};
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
        Self::start_with_custom_legends(bus, None)
    }

    /// Also runs Custom Legends with these `rules` rows (as Studio or `fluxctl keys rules` save them).
    fn start_with_custom_legends(bus: Broker, rules: Option<Value>) -> Self {
        let modules = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../modules");
        let registry = ModuleRegistry::new(modules, PathBuf::new(), PathBuf::new(), PathBuf::new());
        let mut runtime =
            ModuleRuntime::new(bus.clone(), KeyboardGeometry::build(FrameLayout::Ansi));
        let mut states: std::collections::BTreeMap<_, _> =
            ["keys-keymap", "keys-renderer", "keys-shortcuts"]
                .map(|id| {
                    (
                        id.to_owned(),
                        ModuleInstanceState {
                            enabled: true,
                            ..Default::default()
                        },
                    )
                })
                .into();
        if let Some(rules) = rules {
            states.insert(
                "keys-custom".to_owned(),
                ModuleInstanceState {
                    enabled: true,
                    config: [("rules".to_owned(), rules)].into(),
                    ..Default::default()
                },
            );
        }
        runtime.sync_modules(&registry.discover(), &states.into_iter().collect());
        Self {
            bus,
            runtime,
            now: 0,
        }
    }

    fn frame(&mut self) -> FrameScene {
        self.now += 16;
        let scene = self.runtime.step_frame(0.016, self.now);
        for module in self.runtime.statuses() {
            assert!(module.healthy, "{}: {:?}", module.id, module.last_error);
        }
        scene
    }

    fn redraw(&mut self) -> Vec<DrawCommand> {
        // Provider updates can take a frame to reach the renderer. Keep the last rendered layer.
        let mut draws = None;
        for _ in 0..3 {
            let scene = self.frame();
            if !scene.keep_under_key_layer {
                draws = Some(scene.under_key_draws);
            }
        }
        draws.expect("an input change should trigger a redraw")
    }

    fn face(&mut self, key: u16) -> Value {
        self.explain(key)["face"].clone()
    }

    /// The renderer's whole answer for one key, as `fluxctl keys explain` prints it.
    fn explain(&mut self, key: u16) -> Value {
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
        replies.try_recv().expect("renderer should answer").payload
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
fn only_host_actions_dim_and_keep_their_icon_and_caption_without_a_connection() {
    let bus = Broker::new("fixture");
    retained(
        &bus,
        "keyboard/resolved_keys",
        json!({"keys":[
        {"keycode":0x7e15}, {"keycode":0x7e17}, {"keycode":0x7e00}, {"keycode":0x7e27},
        {"keycode":0x7e1a}, {"keycode":0x7e1b}, {"keycode":0x7e1c}, {"keycode":0x5262}]}),
    );
    retained(
        &bus,
        "system/actions",
        json!({"slots":{
            "21":{"short_label":"Meeting","icon":"star","accent":"#ff8844","dispatch":"host"},
            "23":{"short_label":"Timer","icon":"play","dispatch":"keyboard"},
            "26":{"action_id":"lighting.scenes_medium"},
            "27":{"label":"Prusa Camera Glance — descriptive action title","short_label":"","icon":"preview.png","dispatch":"host","module_id":"keys-keymap"}
        }}),
    );
    let mut display = Display::start(bus.clone());
    let offline_draws = display.redraw();
    let meeting = display.face(0);
    assert_eq!(meeting["label"], "Meeting");
    assert_eq!(meeting["icon"], "star");
    assert_eq!(meeting["color"], "#ff8844");
    assert_eq!(meeting["host_unavailable"], true);
    let camera = display.face(5);
    assert_eq!(camera["image"], "module://keys-keymap/preview.png");
    assert_eq!(camera["label"], "", "explicitly image-only action");
    assert_eq!(camera["host_unavailable"], true);
    assert!(!offline_draws
        .iter()
        .any(|cmd| matches!(cmd, DrawCommand::Text { text, .. } if text.starts_with("Prusa"))));
    let locals = [1, 2, 3, 7].map(|key| display.face(key));
    assert_eq!(locals[0]["label"], "Timer");
    assert_eq!(locals[1]["icon"], "brightness");
    assert!(locals[2]["label"].as_str().unwrap().starts_with("LS"));
    assert_eq!(locals[3]["label"], "TG2");
    assert!(locals.iter().all(|face| face["host_unavailable"].is_null()));
    assert_eq!(display.face(4)["label"], "scenes medium");
    assert_eq!(
        display.face(6)["label"],
        "",
        "unknown action slot has a quiet blank face"
    );

    retained(&bus, "host/connection", json!({"connected":true}));
    let online_draws = display.redraw();
    assert_eq!(display.face(0)["icon"], "star");
    assert!(display.face(0)["host_unavailable"].is_null());
    assert!([1, 2, 3, 7]
        .into_iter()
        .zip(locals)
        .all(|(key, face)| display.face(key) == face));

    let text_alpha = |draws: &[DrawCommand], name: &str| {
        draws
            .iter()
            .filter_map(|cmd| match cmd {
                DrawCommand::Text { text, color, .. } if text == name => Some(color[3]),
                _ => None,
            })
            .reduce(f32::max)
            .expect("label must be drawn")
    };
    let image_alpha = |draws: &[DrawCommand]| {
        draws
            .iter()
            .find_map(|cmd| match cmd {
                DrawCommand::Image { path, tint, .. }
                    if path.replace('\\', "/").ends_with("keys-keymap/preview.png") =>
                {
                    Some(tint[3])
                }
                _ => None,
            })
            .expect("action artwork must be drawn")
    };
    let monitor_outlines = |draws: &[DrawCommand]| {
        draws.iter().filter(|cmd| matches!(cmd, DrawCommand::RoundRect { stroke_width, .. } if *stroke_width > 0.0)).count()
    };
    assert!(text_alpha(&offline_draws, "Meeting") < text_alpha(&online_draws, "Meeting"));
    assert!(image_alpha(&offline_draws) < image_alpha(&online_draws));
    assert_eq!(
        text_alpha(&offline_draws, "Timer"),
        text_alpha(&online_draws, "Timer")
    );
    assert_eq!(
        monitor_outlines(&offline_draws),
        monitor_outlines(&online_draws) + 2
    );

    retained(&bus, "host/connection", json!({"connected":false}));
    assert_eq!(display.face(0), meeting);
}

#[test]
fn a_provider_cannot_hide_the_offline_state_of_a_host_binding() {
    let bus = Broker::new("fixture");
    retained(&bus, "host/connection", json!({"connected":true}));
    retained(
        &bus,
        "system/actions",
        json!({"slots":{
            "21":{"keycode":0x7e15,"action_id":"mqtt-bridge.light","dispatch":"host"}
        }}),
    );
    retained(
        &bus,
        "keyboard/resolved_keys",
        json!({"keys":[
            {"keycode":0x7e15,"source_layer":0}, {"keycode":4,"source_layer":2},
            {"keycode":0x5702,"source_layer":2}, {"keycode":0x5703,"source_layer":2}
        ]}),
    );
    retained(
        &bus,
        "keyboard/tap_dances",
        json!({"entries":[
            dance(2, 0x7e15, 4), dance(3, 4, 0x7e15)
        ]}),
    );
    // Like MQTT, a higher-priority provider can replace the label/icon and show live state.
    retained(
        &bus,
        "keys/providers/custom",
        json!({"priority":42,"mode":"replace","rules":[
            {"key":0,"label":"Office","icon":"bulb","glow":true},
            {"key":1,"label":"Local","icon":"bulb"}
        ]}),
    );
    let mut display = Display::start(bus.clone());
    let online = display.face(0);
    assert_eq!(online["label"], "Office");
    assert!(online["host_unavailable"].is_null());

    retained(&bus, "host/connection", json!({"connected":false}));
    let mut offline = online.clone();
    offline["host_unavailable"] = json!(true);
    assert_eq!(display.face(0), offline);
    assert!(display.face(1)["host_unavailable"].is_null());
    assert_eq!(
        display.face(2)["host_unavailable"],
        true,
        "a tap dance displaying a host action is also marked"
    );
    assert!(
        display.face(3)["host_unavailable"].is_null(),
        "a keyboard tap is still available even if the hold needs the computer"
    );

    retained(
        &bus,
        "keyboard/resolved_keys",
        json!({"keys":[
            {"keycode":4,"source_layer":0}, {"keycode":0x7e15,"source_layer":2}
        ]}),
    );
    assert_eq!(
        display.face(0),
        online,
        "the mark follows the binding, not the face"
    );
    assert_eq!(display.face(1)["host_unavailable"], true);
    retained(&bus, "host/connection", json!({"connected":true}));
    assert!(display.face(1)["host_unavailable"].is_null());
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
    retained(
        &bus,
        "keys/providers/editor-test",
        json!({"priority":50, "when":{"app":"example.editor"},
        "rules":[{"key":3, "label":"Editor"}]}),
    );
    assert_eq!(display.face(3)["label"], "Editor");
    retained(&bus, "host/app/active", json!({"app_id":"elsewhere"}));
    assert_eq!(display.face(0)["label"], "c");
    retained(&bus, "host/app/active", json!({"app_id":"example.editor"}));
    assert_eq!(display.face(0)["label"], "Clip");
    // Leave the last app/pack values retained to exercise both disconnect paths even before LWT.
    retained(&bus, "host/connection", json!({"connected":false}));
    assert_eq!(display.face(0)["label"], "Copy");
    assert!(display.face(3)["label"].is_null());
    retained(
        &bus,
        "host/connection",
        json!({"connected":true,"host_platform":"linux"}),
    );
    assert_eq!(
        display.face(0)["label"],
        "Copy",
        "do not resurrect the old app's pack on reconnect"
    );
    assert!(display.face(3)["label"].is_null());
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

#[test]
fn battery_powered_faces_show_the_firmware_dance_and_combo_without_host_topics() {
    let bus = Broker::new("keyboard");
    retained(&bus, "keyboard/state", json!({"platform_code": 2}));
    retained(
        &bus,
        "keyboard/resolved_keys",
        json!({"keys":[
            {"keycode":0x5702,"source_layer":0}, {"keycode":4,"source_layer":0},
            {"keycode":5,"source_layer":0}, {"keycode":0xe3,"source_layer":0}
        ]}),
    );
    retained(
        &bus,
        "keyboard/tap_dances",
        json!({"count":1,"entries":[dance(2, 41, 0x7e20)]}),
    );
    retained(
        &bus,
        "keyboard/combos",
        json!({"count":1,"entries":[
            {"index":0,"keys":[4,5,0,0],"output":41}
        ]}),
    );
    // The actual keyboard obtains this from its synced on-disk action catalog.
    retained(
        &bus,
        "system/actions",
        json!({"slots":{"32":{
            "action_id":"doom.play","short_label":"DOOM","dispatch":"keyboard"
        }}}),
    );
    let mut display = Display::start(bus.clone());
    let escape = display.face(0);
    assert_eq!(escape["label"], "Esc");
    assert_eq!(escape["corners"]["tr"]["text"], "DOOM");
    assert!(escape["host_unavailable"].is_null());
    assert_eq!(display.face(1)["corners"]["br"]["text"], "Combo");
    assert_eq!(display.face(2)["corners"]["br"]["text"], "Combo");
    assert_eq!(display.face(3)["icon"], "kbd_cmd");

    retained(&bus, "keyboard/combos", json!({"count":0,"entries":[]}));
    assert!(display.face(1)["corners"]["br"].is_null());
    assert_eq!(display.face(0)["corners"]["tr"]["text"], "DOOM");
}

/// Letters on their ANSI positions, as the firmware resolves them on the base layer.
fn ansi_letters() -> Value {
    let positions = [
        47, 65, 63, 49, 34, 50, 51, 52, 39, 53, 54, 55, 67, 66, 40, 41, 32, 35, 48, 36, 38, 64, 33,
        62, 37, 61,
    ];
    let mut keys = vec![json!({"keycode":0,"source_layer":0}); 85];
    for (letter, ki) in positions.into_iter().enumerate() {
        keys[ki] = json!({"keycode": 4 + letter, "source_layer": 0});
    }
    json!({"keys": keys})
}

fn holding(mods: u8) -> Value {
    json!({"qmk_state_valid":true,"effective_mods":mods,"active_layer_bitfield":1,"default_layer_bitfield":1})
}

const KEY_C: u16 = 63;
const KEY_V: u16 = 64;
const KEY_B: u16 = 65;

const LT2_F: u16 = 0x4209;
const KEY_F: u16 = 50;

/// Scott's keyboard: letters on layer 0, F is LT(2, F), and C+V are a combo (a corner marker).
fn scotts_keyboard(bus: &Broker) {
    retained(
        bus,
        "host/connection",
        json!({"connected":true,"host_platform":"macos"}),
    );
    let mut keys = ansi_letters();
    keys["keys"][KEY_F as usize] = json!({"keycode": LT2_F, "source_layer": 0});
    retained(bus, "keyboard/resolved_keys", keys);
    retained(
        bus,
        "keyboard/combos",
        json!({"count":1,"entries":[{"index":0,"keys":[6,0x19,0,0],"output":41}]}),
    );
    retained(bus, "keyboard/state", holding(0));
}

/// The host's pack for the app in front. `scope` is "os" for the platform's generic shortcuts.
fn shortcut_pack(bus: &Broker, pack: &str, scope: Option<&str>, app: &str) {
    retained(bus, "host/app/active", json!({"app_id": app}));
    let mut payload = json!({"pack": pack, "app": app, "platform_code": 2, "overlays": [
        {"keyCode":"KC_C","usage":6,"mods":8,"label":"Copy"},
        {"keyCode":"KC_V","usage":0x19,"mods":8,"label":"Paste"},
    ]});
    if let Some(scope) = scope {
        payload["scope"] = json!(scope);
    }
    retained(bus, "host/app/shortcuts", payload);
}

/// Scott's own rule: "don't print the letters" on the base layer.
fn hide_letters_on_layer_0() -> Value {
    json!({"keys":"letters","hide":"legend","layer":"0","name":"hide letters on layer 0"})
}

fn matched_steps(why: &Value) -> Vec<Value> {
    why["steps"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|step| step["matched"] == true)
        .cloned()
        .collect()
}

#[test]
fn hidden_letters_show_what_cmd_does_only_while_cmd_is_held() {
    let bus = Broker::new("fixture");
    scotts_keyboard(&bus);
    shortcut_pack(&bus, "macos.json", Some("os"), "com.apple.Safari");
    let mut display =
        Display::start_with_custom_legends(bus.clone(), Some(json!([hide_letters_on_layer_0()])));

    // At rest: the letter is hidden, its markers stay.
    let c = display.face(KEY_C);
    assert!(
        c["label"].is_null() && c["icon"].is_null(),
        "C is blank: {c}"
    );
    assert_eq!(
        c["corners"]["br"]["text"], "Combo",
        "the combo marker stays"
    );
    let f = display.face(KEY_F);
    assert!(f["label"].is_null(), "F is hidden: {f}");
    assert_eq!(
        f["corners"]["tr"]["text"], "L2",
        "the layer-tap marker stays"
    );

    // Holding Cmd: the hint is more specific than the hide, so it shows, still with the marker.
    retained(&bus, "keyboard/state", holding(8));
    let copy = display.face(KEY_C);
    assert_eq!(copy["label"], "Copy");
    assert_eq!(copy["icon"], "copy");
    assert_eq!(copy["corners"]["br"]["text"], "Combo");
    assert_eq!(display.face(KEY_V)["label"], "Paste");
    assert!(
        display.face(KEY_B)["label"].is_null(),
        "a letter without a Cmd shortcut stays hidden"
    );

    // Explain tells the fold in order: base, your broad rule, then the more specific hint.
    let why = display.explain(KEY_C);
    let steps = matched_steps(&why);
    let providers: Vec<_> = steps.iter().map(|s| s["provider"].clone()).collect();
    assert_eq!(
        providers,
        [
            "keys/providers/keymap",
            "keys/providers/keymap-bindings",
            "keys/providers/custom",
            "keys/providers/shortcuts"
        ]
    );
    assert_eq!(steps[0]["base"], true);
    assert_eq!(steps[0]["sets"], json!(["label", "shift_case"]));
    assert_eq!(steps[2]["by_user"], true);
    assert_eq!(steps[2]["specificity"], 0, "the layer is the rule's scope");
    assert_eq!(steps[2]["name"], "hide letters on layer 0");
    assert_eq!(steps[2]["removes"], json!(["label", "shift_case"]));
    assert_eq!(steps[3]["specificity"], 1);
    assert_eq!(steps[3]["conditions"], json!(["mods"]));
    assert_eq!(steps[3]["label"], "Copy");
    assert_eq!(steps[3]["sets"], json!(["color", "icon", "label"]));

    // Releasing Cmd hides it again.
    retained(&bus, "keyboard/state", holding(0));
    let c = display.face(KEY_C);
    assert!(c["label"].is_null() && c["icon"].is_null(), "{c}");
    assert_eq!(c["corners"]["br"]["text"], "Combo");
}

#[test]
fn your_own_cmd_rule_beats_the_generic_shortcut_hint() {
    // Same specificity (both wait for Cmd); the person's rule wins. Also with an older host that
    // doesn't say the pack's scope: its generic packs are the platform packs.
    for scope in [Some("os"), None] {
        let bus = Broker::new("fixture");
        scotts_keyboard(&bus);
        shortcut_pack(&bus, "macos.json", scope, "com.apple.Safari");
        let rules = json!([
            hide_letters_on_layer_0(),
            {"keys":"c","mods":"cmd","label":"X"},
        ]);
        let mut display = Display::start_with_custom_legends(bus.clone(), Some(rules));
        assert!(display.face(KEY_C)["label"].is_null());
        retained(&bus, "keyboard/state", holding(8));
        assert_eq!(display.face(KEY_C)["label"], "X", "scope {scope:?}");
        assert_eq!(display.face(KEY_V)["label"], "Paste");
    }
}

#[test]
fn an_app_specific_hint_beats_a_rule_that_only_waits_for_cmd() {
    let bus = Broker::new("fixture");
    scotts_keyboard(&bus);
    shortcut_pack(&bus, "figma.json", Some("app"), "com.figma.Desktop");
    let rules = json!([
        {"keys":"c","mods":"cmd","label":"X"},
        {"keys":"v","mods":"cmd","app":"figma","label":"Mine in Figma"},
    ]);
    let mut display = Display::start_with_custom_legends(bus.clone(), Some(rules));
    retained(&bus, "keyboard/state", holding(8));
    assert_eq!(
        display.face(KEY_C)["label"],
        "Copy",
        "Figma's own hint is more specific than a rule for every app"
    );
    let why = display.explain(KEY_C);
    let hint = matched_steps(&why).pop().unwrap();
    assert_eq!(hint["conditions"], json!(["mods", "app"]));
    assert_eq!(
        display.face(KEY_V)["label"],
        "Mine in Figma",
        "as specific as the hint, and yours"
    );
}

#[test]
fn a_rules_order_setting_puts_it_on_top_or_underneath() {
    let bus = Broker::new("fixture");
    scotts_keyboard(&bus);
    shortcut_pack(&bus, "macos.json", Some("os"), "com.apple.Safari");
    let rules = json!([
        // B has no shortcut. A Cmd rule set to "Always underneath" loses to a broader rule...
        {"keys":"b","mods":"cmd","label":"Underneath","order":"bottom"},
        {"keys":"b","label":"Broad"},
        // ...and a broad rule set to "Always on top" beats the more specific Cmd hint.
        {"keys":"c","label":"Pinned","order":"top"},
        // Without a setting, the more specific rule wins.
        {"keys":"n","mods":"cmd","label":"Specific"},
        {"keys":"n","label":"Broad"},
    ]);
    let mut display = Display::start_with_custom_legends(bus.clone(), Some(rules));
    assert_eq!(display.face(KEY_B)["label"], "Broad");
    assert_eq!(display.face(KEY_C)["label"], "Pinned");
    assert_eq!(display.face(66)["label"], "Broad");
    retained(&bus, "keyboard/state", holding(8));
    assert_eq!(display.face(KEY_B)["label"], "Broad", "underneath");
    assert_eq!(display.face(KEY_C)["label"], "Pinned", "on top");
    assert_eq!(display.face(66)["label"], "Specific", "automatic");
    let why = display.explain(KEY_C);
    let top = matched_steps(&why).pop().unwrap();
    assert_eq!(top["order"], "top");
    assert_eq!(top["by_user"], true);

    // "Always underneath" is under other rules, not under the keymap's legend.
    let bus = Broker::new("fixture");
    scotts_keyboard(&bus);
    let rules = json!([{"keys":"b","label":"Mine","order":"bottom"}]);
    let mut display = Display::start_with_custom_legends(bus.clone(), Some(rules));
    assert_eq!(display.face(KEY_B)["label"], "Mine");
}

#[test]
fn module_priority_still_orders_rules_of_the_same_specificity() {
    let bus = Broker::new("fixture");
    scotts_keyboard(&bus);
    retained(&bus, "keyboard/state", holding(8));
    let rules = json!([{"keys":"c","label":"Mine"}, {"keys":"v","hide":"all"}]);
    // A module's own Cmd rule above the shortcut hints' priority hides the Cut hint.
    retained(
        &bus,
        "keys/providers/quiet-cmd",
        json!({"priority":120,"mode":"patch","rules":[{"key":"KC_X","mods":8,"hide":"legend"}]}),
    );
    // A module's broad face with a very high priority is still under a more specific hint.
    retained(
        &bus,
        "keys/providers/loud",
        json!({"priority":500,"mode":"patch","rules":[{"key":"KC_Z","label":"Loud"}]}),
    );
    let mut display = Display::start_with_custom_legends(bus.clone(), Some(rules));
    let cut = display.face(62);
    assert!(
        cut["label"].is_null() && cut["icon"].is_null(),
        "a higher-priority rule for the same modifiers hides the hint: {cut}"
    );
    assert_eq!(display.face(61)["label"], "Undo");
    assert_eq!(
        display.face(KEY_C)["label"],
        "Copy",
        "while Cmd is held, the hint is more specific than your rule for every moment"
    );
    assert_eq!(
        display.face(KEY_V)["label"],
        "Paste",
        "a hint shows even on a key you blanked"
    );
    retained(&bus, "keyboard/state", holding(0));
    assert_eq!(display.face(KEY_C)["label"], "Mine");
    assert_eq!(display.face(KEY_V)["blank"], true);
    assert_eq!(display.face(61)["label"], "Loud");
}

#[test]
fn home_row_mod_and_layer_taps_show_the_hint_for_the_letter_they_type() {
    let bus = Broker::new("fixture");
    scotts_keyboard(&bus);
    // W is MT(Ctrl, W) and F is LT(2, F) on Scott's macOS layer; both type their letter on tap.
    const MT_CTRL_W: u16 = 0x211A;
    const KEY_W: u16 = 34;
    let mut keys = ansi_letters();
    keys["keys"][KEY_F as usize] = json!({"keycode": LT2_F, "source_layer": 0});
    keys["keys"][KEY_W as usize] = json!({"keycode": MT_CTRL_W, "source_layer": 0});
    retained(&bus, "keyboard/resolved_keys", keys);
    retained(
        &bus,
        "host/app/active",
        json!({"app_id": "com.apple.Safari"}),
    );
    retained(
        &bus,
        "host/app/shortcuts",
        json!({"pack": "macos.json", "scope": "os", "app": "com.apple.Safari", "platform_code": 2, "overlays": [
            {"keyCode":"KC_F","usage":0x09,"mods":8,"label":"Find"},
            {"keyCode":"KC_W","usage":0x1A,"mods":8,"label":"Close"},
        ]}),
    );
    let mut display =
        Display::start_with_custom_legends(bus.clone(), Some(json!([hide_letters_on_layer_0()])));

    retained(&bus, "keyboard/state", holding(8));
    let f = display.face(KEY_F);
    assert_eq!(f["label"], "Find", "{f}");
    assert_eq!(f["corners"]["tr"]["text"], "L2", "the layer marker stays");
    assert_eq!(display.face(KEY_W)["label"], "Close");

    retained(&bus, "keyboard/state", holding(0));
    assert!(display.face(KEY_F)["label"].is_null());
}
