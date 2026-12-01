//! Keyboard fallback for the host's live action catalog, backed by the last synced slot file.

use keyglass_bus::action_catalog::{
    system_actions_payload, ActionDispatch, ActionSlotEntry, VIAL_BUILTIN_SLOTS,
    VIAL_EXTENDED_SLOT_END, VIAL_GAMEPAD_SLOT_START, VIAL_KEYCODE_BASE, VIAL_MAX_CUSTOM_SLOTS,
};
use keyglass_bus::{topics, Broker, PublishOptions};
use keyglass_modules::{HostRequirement, ModuleRegistry};
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::io::ErrorKind;
use std::path::PathBuf;
use std::time::SystemTime;

pub(crate) const OFFLINE_ACTIONS_ORIGIN: &str = "keyboard:offline-actions";

#[derive(Deserialize, Default)]
struct SyncedActions {
    #[serde(default)]
    slots: BTreeMap<u16, String>,
    #[serde(default)]
    entries: BTreeMap<u16, ActionSlotEntry>,
}

impl SyncedActions {
    fn into_payload(mut self, registry: &ModuleRegistry) -> Value {
        for (slot, id) in self.slots {
            if (slot as usize) < VIAL_EXTENDED_SLOT_END {
                let entry = self.entries.entry(slot).or_insert_with(|| {
                    ActionSlotEntry::assignment(slot, id.clone(), String::new())
                });
                if entry.action_id.is_empty() {
                    entry.action_id = id;
                }
            }
        }
        self.entries
            .retain(|&slot, _| (slot as usize) < VIAL_EXTENDED_SLOT_END);
        let discovered = registry.discover();
        for (&slot, entry) in &mut self.entries {
            entry.keycode = VIAL_KEYCODE_BASE + slot;
            if entry.module_id.is_empty() {
                if let Some((id, _)) = entry.action_id.split_once(['.', ':']) {
                    entry.module_id = id.to_owned();
                }
            }
            // Older hosts didn't persist dispatch. Use the synced manifest if available. If
            // there is no record of who owns a legacy custom action, show its legend but don't
            // introduce offline execution for a topic we can't identify as keyboard-owned.
            if entry.dispatch.is_none() {
                entry.dispatch = if (slot as usize) < VIAL_BUILTIN_SLOTS
                    || (VIAL_GAMEPAD_SLOT_START..VIAL_MAX_CUSTOM_SLOTS).contains(&(slot as usize))
                {
                    Some(ActionDispatch::Keyboard)
                } else if entry.topic.as_deref() == Some("modules/streamdeck/key") {
                    Some(ActionDispatch::Host)
                } else {
                    discovered.get(&entry.module_id).map(|dm| {
                        if dm.manifest.host_requirement == HostRequirement::Required {
                            ActionDispatch::Host
                        } else {
                            ActionDispatch::Keyboard
                        }
                    })
                };
            }
        }
        system_actions_payload(&self.entries, &[], |id| {
            discovered
                .get(id)
                .map(|dm| dm.path.to_string_lossy().into_owned())
        })
    }
}

pub(crate) struct OfflineActions {
    path: PathBuf,
    mtime: Option<SystemTime>,
    payload: Value,
}

impl OfflineActions {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self {
            path,
            mtime: None,
            payload: system_actions_payload(&BTreeMap::new(), &[], |_| None),
        }
    }

    /// Watch the file independently of modules_state.json. Leave any live host catalog in place.
    pub(crate) fn poll(&mut self, registry: &ModuleRegistry, broker: &Broker) {
        if self.reload(registry)
            && broker
                .get_retained(topics::SYSTEM_ACTIONS)
                .is_none_or(|msg| msg.origin.as_deref() == Some(OFFLINE_ACTIONS_ORIGIN))
        {
            self.publish(broker);
        }
    }

    pub(crate) fn restore(&mut self, registry: &ModuleRegistry, broker: &Broker) {
        self.reload(registry);
        self.publish(broker);
    }

    fn reload(&mut self, registry: &ModuleRegistry) -> bool {
        let mtime = match std::fs::metadata(&self.path) {
            Ok(meta) => meta.modified().ok(),
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            Err(_) => return false,
        };
        if mtime == self.mtime {
            return false;
        }
        let actions = match std::fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice::<SyncedActions>(&bytes).ok(),
            Err(e) if e.kind() == ErrorKind::NotFound => Some(SyncedActions::default()),
            Err(_) => None,
        };
        let Some(actions) = actions else {
            // A failed read must not replace the last good faces with placeholder labels.
            return false;
        };
        self.mtime = mtime;
        let payload = actions.into_payload(registry);
        if self.payload == payload {
            return false;
        }
        self.payload = payload;
        true
    }

    fn publish(&self, broker: &Broker) {
        let _ = broker.publish(
            topics::SYSTEM_ACTIONS,
            self.payload.clone(),
            PublishOptions::retained().with_origin(OFFLINE_ACTIONS_ORIGIN),
        );
    }
}
