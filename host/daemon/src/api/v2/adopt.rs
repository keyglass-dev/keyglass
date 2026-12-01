//! The keyboard uses Linux paths regardless of which host last synced it. Copy the setup
//! by module ID and re-home file settings in the destination registry's own media library.
use super::{sync_origin, ProfilesFile, V2State};
use crate::api::state::DeviceSink;
use crate::usb::vial::ModuleActionsMap;
use keyglass_modules::registry::{SyncedModuleInfo, OFFICIAL_CATALOG_URL};
use keyglass_modules::{
    DiscoveredModule, ModuleManifest, ModuleTier, ModulesStateFile, SettingKind,
};
use serde::{Deserialize, Serialize};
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

/// Exact legacy versions or a compatible SemVer upgrade (never an older or breaking version).
pub(super) fn compatible(have: &str, want: &str) -> bool {
    have == want
        || semver::Version::parse(have).is_ok_and(|v| {
            semver::Version::parse(want).is_ok()
                && semver::VersionReq::parse(&format!("^{want}")).is_ok_and(|req| req.matches(&v))
        })
}

#[derive(Default, Deserialize)]
pub(super) struct CopyOptions {
    pub setup_id: Option<String>,
    #[serde(default)]
    pub skip_modules: Vec<String>,
}

#[derive(Serialize)]
pub(super) struct MissingModule {
    id: String,
    name: String,
    required_version: Option<String>,
    installed_version: Option<String>,
    source: Option<String>,
    note: Option<String>,
}

// A missing source path on another OS is not an install candidate. Never probe network shares.
fn installable_source(source: &str) -> bool {
    if ["github:", "https://", "http://", "git@"]
        .iter()
        .any(|p| source.starts_with(p))
    {
        return true;
    }
    let path = Path::new(source);
    if !path.is_absolute() || source.starts_with("//") {
        return false;
    }
    // Windows canonicalizes normal disk paths as \\?\C:\...; allow those, but not UNC paths.
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return false;
    }
    path.join("module.toml").is_file()
        || (path.is_file()
            && [".zip", ".tgz", ".tar.gz"]
                .iter()
                .any(|ext| source.ends_with(ext)))
}

fn missing_module(
    id: &str,
    info: Option<SyncedModuleInfo>,
    installed: Option<&DiscoveredModule>,
) -> Option<MissingModule> {
    let version = info.as_ref().map(|m| m.version.as_str());
    if installed.is_some_and(|dm| version.is_none_or(|v| compatible(&dm.manifest.version, v))) {
        return None;
    }
    let note = installed.filter(|dm| dm.tier == ModuleTier::Local).map(|_| {
        "A local development module overrides installed versions. Update or move the local module, then try again.".into()
    });
    Some(MissingModule {
        id: id.into(),
        name: info.as_ref().map_or_else(|| id.into(), |m| m.name.clone()),
        required_version: info.map(|m| m.version),
        installed_version: installed.map(|dm| dm.manifest.version.clone()),
        source: None,
        note,
    })
}

/// Resolve remaining IDs against the daemon's official catalog, never a subscription supplied by
/// the keyboard. Only read the list if a module actually needs it, at most once per request.
fn resolve_sources(modules: &mut [MissingModule], catalog: &str) {
    let mut needed = modules
        .iter_mut()
        .filter(|m| m.source.is_none() && m.note.is_none())
        .peekable();
    if needed.peek().is_none() {
        return;
    }
    let catalog = keyglass_modules::fetch_curated_list_document(catalog);
    for m in needed {
        let Ok(doc) = &catalog else {
            m.note = Some("Couldn't read the official catalog. Check the connection and try again, or install the full module from its author.".into());
            continue;
        };
        let entry = doc.entries.iter().find(|e| {
            e.id == m.id
                && installable_source(&e.source)
                && m.required_version
                    .as_ref()
                    .is_none_or(|v| compatible(&e.version, v))
        });
        if let Some(e) = entry {
            m.source = Some(e.source.clone());
            if m.name == m.id {
                m.name.clone_from(&e.name);
            }
        } else {
            m.note = Some("No compatible source found. Get the full module from the other computer or its author and install it in Manage Modules.".into());
        }
    }
}

pub(super) fn local_missing(v2: &V2State) -> Vec<MissingModule> {
    let state = v2.registry.load_state();
    let installed = v2.registry.discover();
    let mut missing = vec![];
    for (id, _) in state.modules.iter().filter(|(_, inst)| inst.enabled) {
        if let Some(mut m) = missing_module(id, None, installed.get(id)) {
            if let Some(record) = state.removed_sources.iter().find(|r| r.id == *id) {
                m.name.clone_from(&record.name);
                if installable_source(&record.source) {
                    m.source = Some(record.source.clone());
                }
            }
            missing.push(m);
        }
    }
    resolve_sources(&mut missing, OFFICIAL_CATALOG_URL);
    missing
}

pub(super) enum CopyOutcome {
    Review(Value),
    Applied(Value),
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

pub(super) fn from_keyboard(
    v2: &V2State,
    device: &dyn DeviceSink,
    options: &CopyOptions,
    official_catalog: &str,
) -> Result<CopyOutcome> {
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

    let marker = sync_origin::read_remote(device)?;
    let setup_id = super::sha256_hex_bytes(
        &serde_json::to_vec(&(super::sha256_hex_bytes(&bytes), &marker))
            .map_err(|e| e.to_string())?,
    );
    if options.setup_id.as_ref().is_some_and(|s| s != &setup_id)
        || (!options.skip_modules.is_empty() && options.setup_id.is_none())
    {
        return Err(
            "Keyboard setup changed or wasn't reviewed. Start Copy setup from keyboard again."
                .into(),
        );
    }
    let manifests = registry.discover();
    let mut missing = vec![];
    let mut skipped = vec![];
    for (id, inst) in adopted.modules.iter_mut().filter(|(_, m)| m.enabled) {
        if options.skip_modules.contains(id) {
            inst.enabled = false;
            skipped.push(id.clone());
            continue;
        }
        let meta = optional_file(device, &format!("modules/{id}/module.toml"))?
            .map(|bytes| SyncedModuleInfo::parse(&bytes))
            .transpose()
            .map_err(|e| format!("Cannot read module.toml for {id}: {e}"))?;
        if meta.as_ref().is_some_and(|m| m.id != *id) {
            return Err(format!("Module manifest ID doesn't match {id}"));
        }
        let Some(mut m) = missing_module(id, meta, manifests.get(id)) else {
            continue;
        };
        if m.note.is_none() {
            let path = format!(
                "modules/{id}/{}",
                keyglass_modules::installer::ORIGIN_FILENAME
            );
            m.source = optional_file(device, &path)?
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .and_then(|v| {
                    v["source"]
                        .as_str()
                        .filter(|s| installable_source(s))
                        .map(str::to_owned)
                });
        }
        missing.push(m);
    }
    if !missing.is_empty() {
        resolve_sources(&mut missing, official_catalog);
        return Ok(CopyOutcome::Review(
            json!({"ok":false, "setup_id":setup_id, "missing_modules":missing}),
        ));
    }
    // Subscriptions and uninstall history belong to this computer, not the keyboard.
    let local = registry.load_state();
    adopted.curated_lists = local.curated_lists;
    adopted.removed_sources = local.removed_sources;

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
    let mut media = Media {
        device,
        dir: base.join("media"),
        downloaded: vec![],
        warnings: vec![],
    };
    for (id, inst) in &mut adopted.modules {
        if let Some(m) = manifests.get(id) {
            media.rehome_config(&m.manifest, &mut inst.config);
        }
    }
    if let Some(p) = profiles.as_mut() {
        for profile in &mut p.profiles {
            for (id, config) in &mut profile.module_overrides {
                if let Some(m) = manifests.get(id) {
                    media.rehome_config(&m.manifest, config);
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
    // This computer now has the keyboard's setup: it's no longer offered.
    if let Some(meta) = marker {
        sync_origin::record_reconciled(&sync_origin::reconciled_path(&registry.state_path), &meta)?;
    }
    Ok(CopyOutcome::Applied(json!({
        "ok": true, "enabled_modules": adopted.modules.values().filter(|m| m.enabled).count(),
        "skipped_modules": skipped, "downloaded_media": media.downloaded, "warnings": media.warnings,
    })))
}
