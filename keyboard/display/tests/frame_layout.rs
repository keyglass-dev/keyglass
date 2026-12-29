use keyglass_bus::{topics, FrameLayout, KeyboardGeometry};
use keyglass_display::v2_runtime::KeyboardV2Display;
use serde_json::json;

fn key_state(display: &mut KeyboardV2Display, seq: u32, layout: u8) {
    display.ingest_bridge_ipc_line(
        &json!({"type": "key_state", "seq": seq, "keyframe_layout": layout}).to_string(),
    );
}

fn published(display: &KeyboardV2Display) -> KeyboardGeometry {
    let retained = display
        .broker
        .get_retained(topics::KEYBOARD_GEOMETRY)
        .unwrap();
    serde_json::from_value(retained.payload).unwrap()
}

#[test]
fn geometry_follows_the_attached_frame_and_keeps_the_parallax() {
    let dir = std::env::temp_dir().join(format!("kg-frame-layout-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("display_prefs.json"),
        json!({"parallax": {"parallaxActive": false, "displayOffsetX": 7.0}}).to_string(),
    )
    .unwrap();
    let mut display = KeyboardV2Display::new(
        dir.join("bundled"),
        dir.join("installed"),
        dir.join("local"),
        dir.join("modules_state.json"),
        FrameLayout::Ansi,
        None,
    );
    let shift = |g: &KeyboardGeometry| g.keys[60].visual_x - g.keys[60].center_x;
    let ansi = published(&display);
    assert_eq!(ansi.layout, FrameLayout::Ansi);
    assert_ne!(shift(&ansi), 0.0);

    key_state(&mut display, 1, 2);
    let iso = published(&display);
    assert_eq!(iso.layout, FrameLayout::Iso);
    assert_eq!(iso.keys.len(), 87);
    assert_eq!(display.geometry.keys.len(), 87);
    assert!((shift(&iso) - shift(&ansi)).abs() < 0.01);

    for (seq, unknown) in [(2, 0), (3, 3)] {
        key_state(&mut display, seq, unknown);
        assert_eq!(published(&display).layout, FrameLayout::Iso);
    }
    key_state(&mut display, 4, 1);
    assert_eq!(published(&display).keys.len(), ansi.keys.len());
    let _ = std::fs::remove_dir_all(&dir);
}
