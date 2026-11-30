//! The keyboard uses Linux paths regardless of which host last synced it. Copy the setup
//! by module ID and re-home file settings in the destination registry's own media library.
use super::{local_last_synced_path, read_device_sync_meta, ProfilesFile, V2State};
use crate::api::state::{ApiState, DeviceSink};
use crate::usb::vial::ModuleActionsMap;
use keyglass_modules::{ModuleManifest, ModulesStateFile, SettingKind};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

const REMOTE: &str = "/home/root/keyglass/v2";
type Result<T> = std::result::Result<T, String>;

fn write(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(p) = path.parent() {
        fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    fs::write(path, bytes).map_err(|e| format!("write {}: {e}", path.display()))
}

fn optional_file(device: &dyn DeviceSink, name: &str) -> Result<Option<Vec<u8>>> {
    let path = format!("{REMOTE}/{name}");
    if device.stat_file(&path)? {
        Ok(Some(device.get_file(&path)?))
    } else {
        Ok(None)
    }
}

// A single filename usable on both hosts (including Windows device names and NTFS streams).
fn portable_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name.contains(['/', '\\', ':', '<', '>', '"', '|', '?', '*'])
        && !name.chars().any(char::is_control)
        && !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        && !(stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|n| matches!(n, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9")))
}

/// Install only the keyboard module's declared display/logic entrypoints. Never overwrite an
/// existing installation, or start a host executable recovered from another computer.
fn copy_missing_module(
    device: &dyn DeviceSink,
    installed: &Path,
    staging: &Path,
    id: &str,
) -> Result<ModuleManifest> {
    let dst = installed.join(id);
    if fs::symlink_metadata(&dst).is_ok() {
        return Err("installation path already exists".into());
    }
    fs::create_dir(staging).map_err(|e| e.to_string())?;
    let result = (|| {
        let remote = format!("{REMOTE}/modules/{id}");
        let manifest_bytes = device.get_file(&format!("{remote}/module.toml"))?;
        write(&staging.join("module.toml"), &manifest_bytes)?;
        let manifest = ModuleManifest::load_from_dir(staging).map_err(|e| e.to_string())?;
        if manifest.id != id {
            return Err("module.toml ID doesn't match the configured ID".into());
        }
        if manifest.entrypoints.host.is_some() {
            return Err("install this module's host program on this computer after reviewing its disclosure".into());
        }
        for rel in [&manifest.entrypoints.script, &manifest.entrypoints.shader]
            .into_iter()
            .flatten()
        {
            if !rel.split('/').all(portable_name) {
                return Err("entrypoint isn't a portable relative path".into());
            }
            let bytes = device.get_file(&format!("{remote}/{rel}"))?;
            write(&staging.join(rel), &bytes)?;
        }
        if let Ok(source) = device.get_file(&format!("{remote}/.keyglass-source.json")) {
            write(&staging.join(".keyglass-source.json"), &source)?;
        }
        fs::rename(staging, dst).map_err(|e| e.to_string())?;
        Ok(manifest)
    })();
    let _ = fs::remove_dir_all(staging);
    result
}

struct Media<'a> {
    device: &'a dyn DeviceSink,
    dir: PathBuf,
    downloaded: Vec<String>,
    warnings: Vec<String>,
}

impl Media<'_> {
    fn restore(&mut self, value: &mut Value, absolute: bool) -> Result<()> {
        let Some(raw) = value.as_str().filter(|s| !s.is_empty()) else {
            return Ok(());
        };
        // Current sync writes a bare name; older syncs wrote a Linux or source-host path.
        let name = raw.rsplit(['/', '\\']).next().unwrap_or("");
        if !portable_name(name) {
            return Err("media filename isn't portable".into());
        }
        let local = self.dir.join(name);
        if !local.is_file() {
            let bytes = self
                .device
                .get_file(&format!("/home/root/keyglass/media/{name}"))?;
            write(&local, &bytes)?;
            self.downloaded.push(name.to_string());
        }
        *value = if absolute { json!(local) } else { json!(name) };
        Ok(())
    }

    fn rehome_config(&mut self, manifest: &ModuleManifest, config: &mut BTreeMap<String, Value>) {
        for f in &manifest.settings {
            if f.kind == SettingKind::File {
                if let Some(v) = config.get_mut(&f.key) {
                    if let Err(e) = self.restore(v, true) {
                        self.warnings
                            .push(format!("{}.{}: {e}", manifest.id, f.key));
                    }
                }
            }
        }
        // These are synced as media, but keys-custom's image fields use library names, not paths.
        if manifest.id == "keys-custom" {
            for key in ["by_key", "by_action"] {
                if let Some(overrides) = config.get_mut(key).and_then(Value::as_object_mut) {
                    for v in overrides.values_mut().filter_map(|o| o.get_mut("image")) {
                        if let Err(e) = self.restore(v, false) {
                            self.warnings.push(format!("keys-custom.{key}: {e}"));
                        }
                    }
                }
            }
        }
    }
}

pub(super) fn from_keyboard(v2: &V2State, device: &dyn DeviceSink) -> Result<Value> {
    let registry = &v2.registry;
    let v2_dir = registry.state_path.parent().ok_or("no v2 data directory")?;
    let base = v2_dir.parent().ok_or("no host data directory")?;
    let bytes = device.get_file(&format!("{REMOTE}/modules_state.json"))?;
    let doc: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if !doc["modules"].is_object() {
        return Err("invalid remote modules_state.json: missing modules object".into());
    }
    let mut adopted: ModulesStateFile = serde_json::from_value(doc).map_err(|e| e.to_string())?;
    for id in adopted.modules.keys() {
        keyglass_modules::registry::validate_module_id(id)?;
        if !portable_name(id) {
            return Err(format!("module ID {id:?} isn't portable"));
        }
    }

    // Fetch optional setup documents before committing the new configuration. Don't silently
    // treat a dropped connection, corrupted JSON or unwritable directory as a successful copy.
    let optional_json = |name: &str| -> Result<Option<Value>> {
        optional_file(device, name)?
            .map(|b| serde_json::from_slice(&b).map_err(|e| format!("{name}: {e}")))
            .transpose()
    };
    let prefs = optional_json("display_prefs.json")?;
    let shortcuts = optional_json("custom_shortcuts.json")?;
    let attachments = optional_json("top_bar_attachments.json")?;
    let actions: Option<ModuleActionsMap> = optional_json("module_actions.json")?
        .map(serde_json::from_value)
        .transpose()
        .map_err(|e| e.to_string())?;
    let mut profiles: Option<ProfilesFile> = optional_json("profiles.json")?
        .map(serde_json::from_value)
        .transpose()
        .map_err(|e| e.to_string())?;
    let marker = read_device_sync_meta(device);
    let mut media = Media {
        device,
        dir: base.join("media"),
        downloaded: vec![],
        warnings: vec![],
    };
    let mut manifests: BTreeMap<_, _> = registry
        .discover()
        .into_iter()
        .map(|(id, dm)| (id, dm.manifest))
        .collect();
    let mut adopted_modules = Vec::new();
    for (id, inst) in &mut adopted.modules {
        if !manifests.contains_key(id) && inst.enabled {
            let staging = v2_dir.join(format!("adopt-{}", ApiState::generate_csprng_token()?));
            match copy_missing_module(device, &registry.installed_dir, &staging, id) {
                Ok(manifest) => {
                    manifests.insert(id.clone(), manifest);
                    adopted_modules.push(id.clone());
                }
                Err(e) => media
                    .warnings
                    .push(format!("Module {id} not installed: {e}")),
            }
        }
        if let Some(m) = manifests.get(id) {
            media.rehome_config(m, &mut inst.config);
        }
    }
    if let Some(p) = profiles.as_mut() {
        for profile in &mut p.profiles {
            for (id, config) in &mut profile.module_overrides {
                if let Some(m) = manifests.get(id) {
                    media.rehome_config(m, config);
                }
            }
        }
        v2.save_profiles(p)?;
    }
    for (path, doc) in [
        (v2_dir.join("display_prefs.json"), prefs),
        (v2_dir.join("top_bar_attachments.json"), attachments),
        (base.join("config/custom_shortcuts.json"), shortcuts),
    ] {
        if let Some(v) = doc {
            write(
                &path,
                &serde_json::to_vec_pretty(&v).map_err(|e| e.to_string())?,
            )?;
        }
    }
    let mut slots = v2.vial_actions.lock().unwrap();
    if let Some(map) = actions {
        map.save(&v2.vial_actions_path)?;
        *slots = map;
    }
    registry.save_state(&adopted)?;
    drop(slots);
    if let Some(meta) = marker {
        write(
            &local_last_synced_path(&registry.state_path),
            &serde_json::to_vec_pretty(&meta).map_err(|e| e.to_string())?,
        )?;
    }
    Ok(json!({
        "ok": true, "enabled_modules": adopted.modules.values().filter(|m| m.enabled).count(),
        "adopted_modules": adopted_modules, "downloaded_media": media.downloaded, "warnings": media.warnings,
    }))
}
