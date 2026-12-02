//! Holding a layer key on the real keyboard display: the bundled key-face modules, fed the
//! bridge's messages in the order the firmware sends them.
use keyglass_bus::{topics, FrameLayout};
use keyglass_display::v2_runtime::KeyboardV2Display;
use keyglass_modules::DrawCommand;
use serde_json::json;
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::time::{Duration, Instant};

struct KeyboardFixture(PathBuf);

impl KeyboardFixture {
    fn new(name: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("kg-layer-faces-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // Scott's own rule: don't print the letters on the base layer.
        let rules = json!([{"keys":"letters","hide":"legend","layer":"0"}]);
        let state = json!({"modules":{
            "keys-keymap":{"enabled":true},
            "keys-renderer":{"enabled":true},
            "keys-custom":{"enabled":true,"config":{"rules":rules}},
        }});
        std::fs::write(dir.join("modules_state.json"), state.to_string()).unwrap();
        Self(dir)
    }

    fn boot(&self) -> Keyboard {
        let bundled = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../modules");
        let display = KeyboardV2Display::new(
            bundled,
            self.0.join("installed"),
            self.0.join("local"),
            self.0.join("modules_state.json"),
            FrameLayout::Ansi,
            None,
        );
        Keyboard {
            display,
            now_ms: 0,
            seq: 0,
            draws: Vec::new(),
        }
    }
}

impl Drop for KeyboardFixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Keyboard {
    display: KeyboardV2Display,
    now_ms: u64,
    seq: u32,
    /// The keycap layer as last drawn (kept while the renderer reports no change).
    draws: Vec<DrawCommand>,
}

const LETTERS: [u16; 26] = [
    47, 65, 63, 49, 34, 50, 51, 52, 39, 53, 54, 55, 67, 66, 40, 41, 32, 35, 48, 36, 38, 64, 33, 62,
    37, 61,
];
const KC_F13: u16 = 0x68;
const LT2_F: u16 = 0x4209;

impl Keyboard {
    fn line(&mut self, mut line: serde_json::Value) {
        self.seq += 1;
        line["seq"] = json!(self.seq);
        self.display.ingest_bridge_ipc_line(&line.to_string());
    }

    /// The firmware's `key_state` with QMK state, on `layer` above the base layer.
    fn state(&mut self, layer: u32) {
        self.line(
            json!({"type":"key_state","qmk_state_valid":true,"effective_mods":0,
            "active_layer_bitfield": 1 | (1 << layer),"default_layer_bitfield":1}),
        );
    }

    /// The firmware's `resolved_keys`: letters on layer 0; on layer 2 they all send F13.
    fn resolved_keys(&mut self, layer: u8) {
        let mut keys = vec![json!([0, 0]); 85];
        for (letter, &ki) in LETTERS.iter().enumerate() {
            keys[ki as usize] = match layer {
                0 if ki == 50 => json!([LT2_F, 0]),
                0 => json!([4 + letter as u16, 0]),
                _ => json!([KC_F13, layer]),
            };
        }
        self.line(json!({"type":"resolved_keys","keymap_revision":7,"keys":keys}));
    }

    /// One display frame: what the keycaps show afterwards.
    fn frame(&mut self) -> BTreeSet<String> {
        // The display's frame without its timeout release: these frames are well inside it.
        self.now_ms += 16;
        let scene = self.display.runtime.step_frame(0.016, self.now_ms);
        for module in self.display.runtime.statuses() {
            assert!(module.healthy, "{}: {:?}", module.id, module.last_error);
        }
        if !scene.keep_under_key_layer {
            self.draws = scene.under_key_draws;
        }
        self.draws
            .iter()
            .filter_map(|cmd| match cmd {
                DrawCommand::Text { text, .. } => Some(text.clone()),
                _ => None,
            })
            .collect()
    }

    fn settle(&mut self) -> BTreeSet<String> {
        (0..4).map(|_| self.frame()).last().unwrap()
    }
}

fn shows_letters(texts: &BTreeSet<String>) -> bool {
    ["q", "w", "e", "Q", "W", "E"]
        .iter()
        .any(|l| texts.contains(*l))
}

#[test]
fn holding_a_layer_key_goes_straight_from_hidden_letters_to_the_layer_faces() {
    let fixture = KeyboardFixture::new("hold");
    let mut keyboard = fixture.boot();
    keyboard.state(0);
    keyboard.resolved_keys(0);
    let base = keyboard.settle();
    assert!(
        !shows_letters(&base),
        "letters are hidden on layer 0: {base:?}"
    );
    assert!(!base.contains("F13"));

    // Hold F (LT(2, F)): the firmware reports layer 2, then a few ms later its keys.
    for gap_frames in 0..3 {
        keyboard.state(2);
        let mut frames = Vec::new();
        for _ in 0..gap_frames {
            frames.push(keyboard.frame());
        }
        keyboard.resolved_keys(2);
        frames.push(keyboard.frame());
        frames.push(keyboard.settle());
        for (i, texts) in frames.iter().enumerate() {
            assert!(
                !shows_letters(texts),
                "frame {i} (gap {gap_frames}) shows layer-0 letters under layer-2 conditions: {texts:?}"
            );
        }
        let held = frames.last().unwrap();
        assert!(held.contains("F13"), "layer 2's faces: {held:?}");

        // Release F: back to layer 0 the same way.
        keyboard.state(0);
        for _ in 0..gap_frames {
            let texts = keyboard.frame();
            assert!(texts.contains("F13") || !shows_letters(&texts), "{texts:?}");
        }
        keyboard.resolved_keys(0);
        let released = keyboard.settle();
        assert!(
            !shows_letters(&released) && !released.contains("F13"),
            "{released:?}"
        );
    }
}

#[test]
fn a_layer_change_whose_keys_never_arrive_still_shows_shortly() {
    let fixture = KeyboardFixture::new("lost");
    let mut keyboard = fixture.boot();
    keyboard.state(0);
    keyboard.resolved_keys(0);
    keyboard.settle();
    let states = keyboard
        .display
        .broker
        .subscribe(topics::KEYBOARD_STATE, Default::default())
        .unwrap();
    keyboard.state(2);
    keyboard
        .display
        .release_overdue_layer_state(Instant::now() + Duration::from_millis(5));
    assert!(states.try_recv().is_none(), "waits for its resolved keys");
    keyboard
        .display
        .release_overdue_layer_state(Instant::now() + Duration::from_millis(100));
    let published = states.try_recv().expect("published after the timeout");
    assert_eq!(published.payload["active_layer_bitfield"], 5);
}

#[test]
fn firmware_that_sends_no_resolved_keys_reports_layers_immediately() {
    let fixture = KeyboardFixture::new("legacy");
    let mut keyboard = fixture.boot();
    let states = keyboard
        .display
        .broker
        .subscribe(topics::KEYBOARD_STATE, Default::default())
        .unwrap();
    keyboard.state(0);
    keyboard.state(2);
    let layers: Vec<_> = std::iter::from_fn(|| states.try_recv())
        .map(|m| m.payload["active_layer_bitfield"].clone())
        .collect();
    assert_eq!(layers, [json!(1), json!(5)]);
}
