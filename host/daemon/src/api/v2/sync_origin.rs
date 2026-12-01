//! Whose setup the keyboard holds, and whether this computer has caught up with it.
//!
//! Every sync writes `sync_meta.json` on the keyboard: which computer synced, when, and a digest
//! of the setup it left there. Each computer also keeps a local record of the keyboard setup it
//! last *reconciled* with: the one it pushed itself, the one it copied from the keyboard, or the
//! one it decided to replace with its own. The keyboard holds a setup from another computer when
//! another computer synced it and its digest differs from that record.

use crate::api::state::DeviceSink;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub(super) const REMOTE_META: &str = "/home/root/keyglass/v2/sync_meta.json";

/// What a sync left on the keyboard (`sync_meta.json`), and this computer's record of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct DeviceSyncMeta {
    pub host_id: String,
    #[serde(default)]
    pub host_name: Option<String>,
    /// When the setup was synced, in Unix ms. 0 when the syncing daemon didn't record it.
    #[serde(default)]
    pub synced_at_ms: u64,
    /// SHA-256 of `modules_state.json`.
    #[serde(default)]
    pub state_sha256: String,
    /// SHA-256 over every file the sync manages (modules, shortcuts, preferences, profiles,
    /// actions, media names), not just the module state. Absent from older daemons.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup_sha256: Option<String>,
    #[serde(default)]
    pub enabled_modules: Vec<String>,
    #[serde(default)]
    pub bg_media: Option<String>,
}

impl DeviceSyncMeta {
    /// Whether `self` and `other` describe the same setup. Compares the whole-setup digest when
    /// both have one, otherwise the module state.
    pub fn same_setup(&self, other: &DeviceSyncMeta) -> bool {
        match (
            non_empty(&self.setup_sha256),
            non_empty(&other.setup_sha256),
        ) {
            (Some(a), Some(b)) => a == b,
            _ => !self.state_sha256.is_empty() && self.state_sha256 == other.state_sha256,
        }
    }
}

fn non_empty(s: &Option<String>) -> Option<&str> {
    s.as_deref().filter(|s| !s.is_empty())
}

/// Whether the keyboard holds a setup from another computer that this one hasn't reconciled with.
pub(super) fn from_other_computer(
    remote: &DeviceSyncMeta,
    reconciled: Option<&DeviceSyncMeta>,
    host_id: &str,
) -> bool {
    if remote.host_id == host_id {
        return false;
    }
    match reconciled {
        Some(r) => !remote.same_setup(r),
        // A computer that never synced: only a setup with something in it is worth offering.
        None => !remote.enabled_modules.is_empty(),
    }
}

/// Where this computer records the keyboard setup it last reconciled with.
pub(super) fn reconciled_path(kb_state_path: &Path) -> PathBuf {
    kb_state_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("last_synced_device.json")
}

pub(super) fn read_reconciled(path: &Path) -> Option<DeviceSyncMeta> {
    std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
}

pub(super) fn record_reconciled(path: &Path, meta: &DeviceSyncMeta) -> Result<(), String> {
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    let raw = serde_json::to_vec_pretty(meta).map_err(|e| e.to_string())?;
    std::fs::write(path, raw).map_err(|e| format!("write {}: {e}", path.display()))
}

/// The keyboard's `sync_meta.json`: `Ok(None)` when no computer has synced it (or the file is
/// unreadable as metadata), `Err` when the keyboard couldn't be read.
pub(super) fn read_remote(device: &dyn DeviceSink) -> Result<Option<DeviceSyncMeta>, String> {
    if !device.stat_file(REMOTE_META)? {
        return Ok(None);
    }
    let raw = device.get_file(REMOTE_META)?;
    Ok(serde_json::from_slice(&raw).ok())
}

/// The keyboard's `sync_meta.json`, treating a read failure as absent.
pub(super) fn read_remote_lenient(device: &dyn DeviceSink) -> Option<DeviceSyncMeta> {
    device
        .get_file(REMOTE_META)
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
}

/// What `GET /v2/keyboard/sync-check` reports.
#[derive(Debug, Clone, Serialize)]
pub(super) struct Origin {
    /// The keyboard holds a setup from another computer this one hasn't reconciled with. The
    /// older name `conflict` is kept in the response for existing callers.
    pub from_other_computer: bool,
    pub local_host_id: String,
    /// What the last sync left on the keyboard, if any computer synced it.
    pub remote: Option<DeviceSyncMeta>,
    /// The keyboard setup this computer last pushed, copied or chose to replace.
    pub reconciled: Option<DeviceSyncMeta>,
}

impl Origin {
    pub fn to_json(&self) -> serde_json::Value {
        let mut v = serde_json::to_value(self).unwrap_or_default();
        v["conflict"] = serde_json::Value::Bool(self.from_other_computer);
        v
    }
}

pub(super) fn check(
    device: &dyn DeviceSink,
    marker: &Path,
    host_id: &str,
) -> Result<Origin, String> {
    let remote = read_remote(device)?;
    let reconciled = read_reconciled(marker);
    let from_other = remote
        .as_ref()
        .is_some_and(|r| from_other_computer(r, reconciled.as_ref(), host_id));
    Ok(Origin {
        from_other_computer: from_other,
        local_host_id: host_id.to_string(),
        remote,
        reconciled,
    })
}

/// Keeps this computer's setup: records the keyboard's current setup as reconciled, so it's no
/// longer offered and the next sync replaces it without asking again. Nothing on the keyboard
/// or this computer changes otherwise.
pub(super) fn keep_this_computer(
    device: &dyn DeviceSink,
    marker: &Path,
    host_id: &str,
) -> Result<Origin, String> {
    if let Some(remote) = read_remote(device)? {
        if remote.host_id != host_id {
            record_reconciled(marker, &remote)?;
        }
    }
    check(device, marker, host_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(host: &str, state: &str, setup: Option<&str>) -> DeviceSyncMeta {
        DeviceSyncMeta {
            host_id: host.into(),
            host_name: None,
            synced_at_ms: 0,
            state_sha256: state.into(),
            setup_sha256: setup.map(str::to_string),
            enabled_modules: vec!["bg-media".into()],
            bg_media: None,
        }
    }

    #[test]
    fn a_setup_this_computer_pushed_or_reconciled_with_is_not_offered() {
        let mac = meta("macos-studio", "s1", Some("a"));
        assert!(!from_other_computer(&mac, None, "macos-studio"));
        assert!(!from_other_computer(&mac, Some(&mac), "windows-pc"));
        // Same whole-setup digest from another computer: the same setup.
        let win = meta("windows-pc", "s-other", Some("a"));
        assert!(!from_other_computer(&mac, Some(&win), "windows-pc"));
    }

    #[test]
    fn another_computers_newer_setup_is_offered_even_when_only_non_module_files_changed() {
        let before = meta("windows-pc", "s1", Some("a"));
        // The Mac changed only shortcuts: same module state, different setup.
        let mac = meta("macos-studio", "s1", Some("b"));
        assert!(from_other_computer(&mac, Some(&before), "windows-pc"));
    }

    #[test]
    fn a_computer_that_never_synced_is_offered_any_non_empty_setup() {
        let mac = meta("macos-studio", "s1", Some("a"));
        assert!(from_other_computer(&mac, None, "windows-pc"));
        let empty = DeviceSyncMeta {
            enabled_modules: vec![],
            ..mac
        };
        assert!(!from_other_computer(&empty, None, "windows-pc"));
    }

    #[test]
    fn records_from_older_daemons_compare_by_module_state() {
        let old_marker = meta("windows-pc", "s1", None);
        assert!(!from_other_computer(
            &meta("macos-studio", "s1", Some("a")),
            Some(&old_marker),
            "windows-pc"
        ));
        assert!(from_other_computer(
            &meta("macos-studio", "s2", Some("a")),
            Some(&old_marker),
            "windows-pc"
        ));
        // Old keyboards' metadata: no digest at all.
        assert!(from_other_computer(
            &meta("macos-studio", "", None),
            Some(&meta("windows-pc", "", None)),
            "windows-pc"
        ));
    }
}
