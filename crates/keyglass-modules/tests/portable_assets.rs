//! Host previews and keyboard Lua resolve bus image references in their own media library and
//! effective module registry. No daemon or display is needed.
use keyglass_bus::{Broker, FrameLayout, KeyboardGeometry};
use keyglass_modules::{ModuleInstanceState, ModuleRegistry, ModuleRuntime};
use std::{fs, path::Path};

fn package(root: &Path, id: &str, lua: &str) {
    let dir = root.join(id);
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("module.toml"),
        format!(
            r#"id = "{id}"
name = "{id}"
version = "1.0.0"
description = "test fixture"
author = "test"
category = "effect"
[entrypoints]
script = "script.lua"
"#
        ),
    )
    .unwrap();
    fs::write(dir.join("script.lua"), lua).unwrap();
}

#[test]
fn the_drawing_runtime_resolves_the_effective_module_and_its_local_media_library() {
    let tmp = std::env::temp_dir().join(format!("keyglass-portable-assets-{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    let registry = ModuleRegistry::new(
        tmp.join("system"),
        tmp.join("installed"),
        tmp.join("local"),
        tmp.join("state.json"),
    );
    package(
        &registry.bundled_dir,
        "display-test",
        r#"
function on_init()
    bus.publish("example/assets", {
        icon = module.resolve_asset("module://icons/symbol.png"),
        media = module.resolve_asset("media://portrait.png"),
        shadowed = module.resolve_asset("module://icons/old.png"),
        outside = module.resolve_asset("media://../private.png"),
    }, true)
end
"#,
    );
    package(&registry.installed_dir, "icons", "");
    package(&registry.local_dir, "icons", "");
    fs::write(registry.installed_dir.join("icons/old.png"), b"old").unwrap();
    let icon = registry.local_dir.join("icons/symbol.png");
    fs::write(&icon, b"symbol").unwrap();
    let media = tmp.join("custom media library");
    fs::create_dir_all(&media).unwrap();
    let portrait = media.join("portrait.png");
    fs::write(&portrait, b"portrait").unwrap();
    fs::write(tmp.join("private.png"), b"outside").unwrap();
    let bus = Broker::new("test");
    let mut rt = ModuleRuntime::new(bus.clone(), KeyboardGeometry::build(FrameLayout::Ansi))
        .with_media_dir(media);
    rt.sync_modules(
        &registry.discover(),
        &[(
            "display-test".into(),
            ModuleInstanceState {
                enabled: true,
                ..Default::default()
            },
        )]
        .into(),
    );
    let result = bus.get_retained("example/assets").unwrap().payload;
    assert_eq!(
        result["icon"].as_str(),
        icon.canonicalize().unwrap().to_str()
    );
    assert_eq!(
        result["media"].as_str(),
        portrait.canonicalize().unwrap().to_str()
    );
    assert!(result["shadowed"].is_null() && result["outside"].is_null());
    fs::remove_dir_all(tmp).unwrap();
}
