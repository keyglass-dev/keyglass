//! What enabled modules need from the person before they can work, such as macOS Local Network
//! access for a module that talks to devices on the home network.
//!
//! A module says so on a status topic it publishes (a `modules/<name>/status` listed in its
//! `channels.publishes`), retained, with `"needs_permission": "local_network"` (or a list of
//! permission names) next to its usual `last_error`. Publishing the status again without the
//! field (for example once it connects) withdraws the request.
//!
//! Modules written before that field existed only report the operating system's error text.
//! On macOS the daemon also recognizes the text macOS produces while Local Network access is
//! off ("No route to host (os error 65)", "[Errno 65]", or a message naming Local Network) in
//! such a status's `last_error`, or in a module's host helper error, unless the status says the
//! module is connected.
//!
//! The answer is facts only (which module, which permission, what the module reported); what to
//! tell the person, and which settings to open, is the interface's business.

use super::V2State;
use keyglass_bus::Broker;
use keyglass_modules::{DiscoveredModule, ModulesStateFile};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

/// macOS Privacy & Security → Local Network.
pub(super) const LOCAL_NETWORK: &str = "local_network";

/// One permission one module is waiting for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(super) struct ModuleNeed {
    pub module_id: String,
    pub module_name: String,
    pub permission: String,
    /// What the module itself reported, verbatim (its `last_error`), if anything.
    pub detail: Option<String>,
}

/// Whether to read macOS's Local Network error text as a Local Network request (true on macOS;
/// elsewhere "No route to host" is an ordinary network problem).
const RECOGNIZE_MACOS_ERRORS: bool = cfg!(target_os = "macos");

/// The needs of every enabled module right now, in module id order, given the modules found
/// and their saved state.
pub(super) fn current(
    v2: &V2State,
    discovered: &BTreeMap<String, DiscoveredModule>,
    saved: &ModulesStateFile,
) -> Vec<ModuleNeed> {
    let host_errors: BTreeMap<String, String> = {
        let mut procs = v2.host_procs.lock().unwrap();
        discovered
            .iter()
            .filter(|(id, _)| saved.modules.get(*id).is_some_and(|m| m.enabled))
            .filter_map(|(id, dm)| {
                let status = procs.status(id, dm.manifest.entrypoints.host.is_some());
                status.error_message().map(|e| (id.clone(), e))
            })
            .collect()
    };
    collect(
        discovered,
        saved,
        &v2.broker,
        &host_errors,
        RECOGNIZE_MACOS_ERRORS,
    )
}

fn collect(
    discovered: &BTreeMap<String, DiscoveredModule>,
    saved: &ModulesStateFile,
    broker: &Broker,
    host_errors: &BTreeMap<String, String>,
    recognize_macos_errors: bool,
) -> Vec<ModuleNeed> {
    let mut out = Vec::new();
    for (id, dm) in discovered {
        if !saved.modules.get(id).is_some_and(|m| m.enabled) {
            continue;
        }
        let mut found: Vec<(String, Option<String>)> = Vec::new();
        for topic in dm
            .manifest
            .channels
            .publishes
            .iter()
            .filter(|t| is_status_topic(t))
        {
            if let Some(msg) = broker.get_retained(topic) {
                found.extend(from_status(&msg.payload, recognize_macos_errors));
            }
        }
        if let Some(err) = host_errors.get(id) {
            if let Some(p) = from_error_text(err, recognize_macos_errors) {
                found.push((p.to_string(), Some(err.clone())));
            }
        }
        let mut seen = Vec::new();
        for (permission, detail) in found {
            if seen.contains(&permission) {
                continue;
            }
            seen.push(permission.clone());
            out.push(ModuleNeed {
                module_id: id.clone(),
                module_name: dm.manifest.name.clone(),
                permission,
                detail,
            });
        }
    }
    out
}

/// `modules/<name>/status`: where a module reports how it is doing.
fn is_status_topic(topic: &str) -> bool {
    let parts: Vec<&str> = topic.split('/').collect();
    matches!(parts.as_slice(), ["modules", name, "status"] if !name.is_empty() && *name != "+" && *name != "#")
}

/// The permissions one status payload asks for, each with the module's own error text.
fn from_status(payload: &Value, recognize_macos_errors: bool) -> Vec<(String, Option<String>)> {
    let last_error = payload
        .get("last_error")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let declared: Vec<String> = match payload.get("needs_permission") {
        Some(Value::String(p)) => vec![p.clone()],
        Some(Value::Array(ps)) => ps
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    };
    let declared: Vec<String> = declared
        .into_iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    if !declared.is_empty() {
        return declared
            .into_iter()
            .map(|p| (p, last_error.clone()))
            .collect();
    }
    if payload.get("connected").and_then(Value::as_bool) == Some(true) {
        return Vec::new();
    }
    match last_error
        .as_deref()
        .and_then(|e| from_error_text(e, recognize_macos_errors))
    {
        Some(p) => vec![(p.to_string(), last_error)],
        None => Vec::new(),
    }
}

/// The permission an error message shows is missing, if it shows one.
fn from_error_text(text: &str, recognize_macos_errors: bool) -> Option<&'static str> {
    if !recognize_macos_errors {
        return None;
    }
    let low = text.to_ascii_lowercase();
    let local_network = [
        "os error 65",
        "errno 65",
        "no route to host",
        "local network",
    ]
    .iter()
    .any(|s| low.contains(s));
    local_network.then_some(LOCAL_NETWORK)
}

#[cfg(test)]
mod tests {
    use super::*;
    use keyglass_bus::PublishOptions;
    use keyglass_modules::{ModuleInstanceState, ModuleManifest, ModuleTier};
    use serde_json::json;

    fn module(id: &str, name: &str, publishes: &[&str]) -> DiscoveredModule {
        let manifest: ModuleManifest = serde_json::from_value(json!({
            "id": id,
            "name": name,
            "version": "1.0.0",
            "description": "",
            "author": "Test",
            "category": "widget",
            "stages": [],
            "host_requirement": "none",
            "slot_capable": false,
            "stackable": true,
            "channels": { "subscribes": [], "publishes": publishes },
        }))
        .unwrap();
        DiscoveredModule {
            manifest,
            tier: ModuleTier::Installed,
            path: std::path::PathBuf::from(format!("/modules/{id}")),
        }
    }

    struct World {
        discovered: BTreeMap<String, DiscoveredModule>,
        saved: ModulesStateFile,
        broker: Broker,
        host_errors: BTreeMap<String, String>,
    }

    impl World {
        fn new(mods: Vec<DiscoveredModule>) -> Self {
            let mut saved = ModulesStateFile::default();
            for m in &mods {
                saved.modules.insert(
                    m.manifest.id.clone(),
                    ModuleInstanceState {
                        enabled: true,
                        ..Default::default()
                    },
                );
            }
            World {
                discovered: mods
                    .into_iter()
                    .map(|m| (m.manifest.id.clone(), m))
                    .collect(),
                saved,
                broker: Broker::new("test"),
                host_errors: BTreeMap::new(),
            }
        }

        fn status(&self, topic: &str, payload: Value) {
            self.broker
                .publish(topic, payload, PublishOptions::retained())
                .unwrap();
        }

        fn needs(&self, macos: bool) -> Vec<(String, String)> {
            collect(
                &self.discovered,
                &self.saved,
                &self.broker,
                &self.host_errors,
                macos,
            )
            .into_iter()
            .map(|n| (n.module_name, n.permission))
            .collect()
        }
    }

    fn mqtt_and_prusa() -> World {
        World::new(vec![
            module(
                "mqtt-bridge",
                "MQTT Bridge",
                &["modules/mqtt-bridge/status", "ui/toast"],
            ),
            module(
                "widget-prusa-connect",
                "Prusa Connect",
                &["modules/prusa-connect/status"],
            ),
            module("widget-clock", "Clock", &[]),
        ])
    }

    #[test]
    fn macos_local_network_errors_on_module_status_ask_for_local_network_until_they_clear() {
        let w = mqtt_and_prusa();
        assert!(w.needs(true).is_empty());

        // The texts the MQTT bridge (daemon Lua net) and Prusa Connect (Python) publish today.
        w.status(
            "modules/mqtt-bridge/status",
            json!({ "connected": false, "last_error": "No route to host (os error 65)" }),
        );
        w.status(
            "modules/prusa-connect/status",
            json!({ "state": "OFFLINE", "last_error": "macOS blocked Local Network access (Errno 65) — enable Keyglass Studio" }),
        );
        let local = LOCAL_NETWORK.to_string();
        assert_eq!(
            w.needs(true),
            vec![
                ("MQTT Bridge".to_string(), local.clone()),
                ("Prusa Connect".to_string(), local.clone()),
            ]
        );
        let detail = collect(&w.discovered, &w.saved, &w.broker, &w.host_errors, true)[0]
            .detail
            .clone();
        assert_eq!(detail.as_deref(), Some("No route to host (os error 65)"));

        // Elsewhere "No route to host" is an ordinary network problem, not a permission.
        assert!(w.needs(false).is_empty());

        // Connecting clears it, as does a status without an error.
        w.status(
            "modules/mqtt-bridge/status",
            json!({ "connected": true, "last_error": "No route to host (os error 65)" }),
        );
        w.status("modules/prusa-connect/status", json!({ "state": "IDLE" }));
        assert!(w.needs(true).is_empty());
    }

    #[test]
    fn a_module_can_ask_for_a_permission_by_name_on_any_platform() {
        let w = mqtt_and_prusa();
        w.status(
            "modules/mqtt-bridge/status",
            json!({ "connected": false, "needs_permission": "local_network", "last_error": "blocked" }),
        );
        w.status(
            "modules/prusa-connect/status",
            json!({ "needs_permission": ["camera", "local_network", ""] }),
        );
        assert_eq!(
            w.needs(false),
            vec![
                ("MQTT Bridge".to_string(), "local_network".to_string()),
                ("Prusa Connect".to_string(), "camera".to_string()),
                ("Prusa Connect".to_string(), "local_network".to_string()),
            ]
        );
    }

    #[test]
    fn only_enabled_modules_and_their_own_status_topics_count() {
        let mut w = mqtt_and_prusa();
        // Another module's status, or an undeclared topic, isn't this module's request.
        w.status(
            "modules/clock/status",
            json!({ "last_error": "No route to host (os error 65)" }),
        );
        assert!(w.needs(true).is_empty());

        w.status(
            "modules/mqtt-bridge/status",
            json!({ "last_error": "No route to host (os error 65)" }),
        );
        w.saved.modules.get_mut("mqtt-bridge").unwrap().enabled = false;
        assert!(w.needs(true).is_empty());

        // A host helper that died of the same error asks too.
        w.host_errors.insert(
            "widget-prusa-connect".into(),
            "host process exited (exit code 1): OSError: [Errno 65] No route to host".into(),
        );
        assert_eq!(
            w.needs(true),
            vec![("Prusa Connect".to_string(), LOCAL_NETWORK.to_string())]
        );
    }

    #[test]
    fn reads_what_a_running_daemon_holds_for_an_installed_module() {
        let dir = std::env::temp_dir().join(format!(
            "kg-module-needs-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let v2 = V2State::new(Some(dir.clone()), None);
        let module = dir.join("v2/modules/local/home-buttons");
        std::fs::create_dir_all(&module).unwrap();
        std::fs::write(
            module.join("module.toml"),
            "id = \"home-buttons\"\nname = \"Home Buttons\"\nversion = \"1.0.0\"\ncategory = \"widget\"\n[channels]\npublishes = [\"modules/home-buttons/status\"]\n",
        )
        .unwrap();
        let mut saved = v2.registry.load_state();
        saved.modules.insert(
            "home-buttons".into(),
            ModuleInstanceState {
                enabled: true,
                ..Default::default()
            },
        );
        v2.registry.save_state(&saved).unwrap();
        v2.broker
            .publish(
                "modules/home-buttons/status",
                json!({ "connected": false, "needs_permission": "local_network", "last_error": "blocked" }),
                PublishOptions::retained(),
            )
            .unwrap();

        let needs = current(&v2, &v2.registry.discover(), &v2.registry.load_state());
        assert_eq!(
            needs,
            vec![ModuleNeed {
                module_id: "home-buttons".into(),
                module_name: "Home Buttons".into(),
                permission: LOCAL_NETWORK.into(),
                detail: Some("blocked".into()),
            }]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn status_topics_are_modules_name_status() {
        assert!(is_status_topic("modules/mqtt-bridge/status"));
        assert!(!is_status_topic("modules/mqtt-bridge/faces"));
        assert!(!is_status_topic("modules/+/status"));
        assert!(!is_status_topic("modules/a/b/status"));
    }
}
