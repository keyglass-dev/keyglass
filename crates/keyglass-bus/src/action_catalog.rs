//! Shared QMK action slot definitions and the `system/actions` retained catalog contract.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

pub const VIAL_KEYCODE_BASE: u16 = 0x7E00;
/// Action slots; a slot's keycode is always `0x7E00 + slot`.
/// - `0..13`  (`0x7E00..0x7E0D`, QK_KB): 14 built-in Keyglass actions
/// - `14..38` (`0x7E0E..0x7E26`, QK_KB): 25 sticky module action slots
/// - `39..63` (`0x7E27..0x7E3F`, QK_KB): 25 fixed Hall-effect Analog Gamepad keycodes (`GP_*`)
/// - `64..94` (`0x7E40..0x7E5E`, QK_USER_0..30): 31 more module action slots (any firmware 2.x).
/// - `95` (`0x7E5F`, QK_USER_31) is the firmware's macOS Globe key, not an action.
/// - `96..511` (`0x7E60..0x7FFF`): the rest of QK_USER, 416 more module action slots, forwarded
///   by firmware 2.1.6+. Allocated last, so older firmware only misses them past 56 actions.
///
/// Vial only names the 64 QK_KB codes in `customKeycodes`; external Vial apps show QK_USER
/// codes as raw numbers, while Studio and the keycaps label them.
pub const VIAL_MAX_CUSTOM_SLOTS: usize = 64;
pub const VIAL_BUILTIN_SLOTS: usize = 14;
pub const VIAL_GAMEPAD_SLOT_START: usize = 39;
pub const VIAL_GAMEPAD_SLOT_COUNT: usize = 25;
pub const VIAL_USER_SLOT_START: usize = 64;
pub const VIAL_USER_SLOT_COUNT: usize = 31;
pub const VIAL_GLOBE_SLOT: u16 = 95;
pub const VIAL_EXTENDED_SLOT_START: usize = 96;
pub const VIAL_EXTENDED_SLOT_END: usize = 512; // exclusive; slot 511 = 0x7FFF = QK_USER_MAX
/// First firmware that forwards slots `96..511`.
pub const EXTENDED_SLOTS_MIN_FIRMWARE: &str = "2.1.6";

/// Every slot a module action may occupy, in allocation order.
pub fn module_action_slots() -> impl Iterator<Item = u16> + Clone {
    (VIAL_BUILTIN_SLOTS as u16..VIAL_GAMEPAD_SLOT_START as u16)
        .chain(VIAL_USER_SLOT_START as u16..(VIAL_USER_SLOT_START + VIAL_USER_SLOT_COUNT) as u16)
        .chain(VIAL_EXTENDED_SLOT_START as u16..VIAL_EXTENDED_SLOT_END as u16)
}

/// The firmware version a slot needs, when it's newer than every 2.x firmware.
pub fn slot_requires_firmware(slot: u16) -> Option<&'static str> {
    (slot as usize >= VIAL_EXTENDED_SLOT_START).then_some(EXTENDED_SLOTS_MIN_FIRMWARE)
}

pub fn is_module_action_slot(slot: u16) -> bool {
    module_action_slots().any(|s| s == slot)
}

pub const MODULE_ACTION_SLOT_COUNT: usize = (VIAL_GAMEPAD_SLOT_START - VIAL_BUILTIN_SLOTS)
    + VIAL_USER_SLOT_COUNT
    + (VIAL_EXTENDED_SLOT_END - VIAL_EXTENDED_SLOT_START);

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ActionDispatch {
    /// The computer must be running Keyglass to execute the action.
    Host,
    /// The keyboard can execute the action without the computer.
    Keyboard,
}

/// Sticky slot assignment entry persisted in `module_actions.json` (both host and Linux SoC)
/// and published on the retained `system/actions` bus topic.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ActionSlotEntry {
    #[serde(default)]
    pub action_id: String,
    #[serde(default)]
    pub module_id: String,
    #[serde(default)]
    pub keycode: u16,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub short_name: String,
    #[serde(default)]
    pub short_label: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub accent: Option<String>,
    #[serde(default = "default_tap_mode")]
    pub mode: String,
    #[serde(default)]
    pub topic: Option<String>,
    #[serde(default)]
    pub payload: Value,
    #[serde(default)]
    pub release_payload: Option<Value>,
    #[serde(default)]
    pub retain: bool,
    #[serde(default = "default_true")]
    pub active: bool,
    /// `None` is a legacy file without an explicit owner.
    #[serde(default)]
    pub dispatch: Option<ActionDispatch>,
}

impl ActionSlotEntry {
    /// An assignment whose detailed metadata hasn't been recorded (e.g. a legacy slots-only map).
    pub fn assignment(slot: u16, action_id: String, module_id: String) -> Self {
        Self {
            action_id,
            module_id,
            keycode: VIAL_KEYCODE_BASE + slot,
            name: String::new(),
            short_name: String::new(),
            short_label: None,
            title: String::new(),
            icon: None,
            accent: None,
            mode: default_tap_mode(),
            topic: None,
            payload: Value::Null,
            release_payload: None,
            retain: false,
            active: true,
            dispatch: None,
        }
    }
}

fn default_true() -> bool {
    true
}

fn default_tap_mode() -> String {
    "tap".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct UnassignedAction {
    pub action_id: String,
    pub module_id: String,
    pub label: String,
    /// `"no_free_slot"` or `"invalid"`.
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

pub fn module_slots_used(entries: &BTreeMap<u16, ActionSlotEntry>) -> usize {
    entries
        .iter()
        .filter(|(&slot, entry)| is_module_action_slot(slot) && entry.active)
        .count()
}

/// Project either the live registry or the synced sticky slot file onto the same bus contract.
/// Module directories are resolved on the publishing device, never imported from the other peer.
pub fn system_actions_payload(
    entries: &BTreeMap<u16, ActionSlotEntry>,
    unassigned: &[UnassignedAction],
    module_dir: impl Fn(&str) -> Option<String>,
) -> Value {
    let slots: Map<_, _> = entries
        .iter()
        .map(|(&slot, entry)| {
            let label = if entry.title.is_empty() {
                &entry.name
            } else {
                &entry.title
            };
            (
                slot.to_string(),
                json!({
                    "slot": slot,
                    "keycode": entry.keycode,
                    "action_id": entry.action_id,
                    "module_id": entry.module_id,
                    "module_dir": module_dir(&entry.module_id),
                    "label": label,
                    "short_label": entry.short_label,
                    "icon": entry.icon,
                    "accent": entry.accent,
                    "mode": entry.mode,
                    "topic": entry.topic,
                    "payload": entry.payload,
                    "release_payload": entry.release_payload,
                    "retain": entry.retain,
                    "active": entry.active,
                    "requires_firmware": slot_requires_firmware(slot),
                    "dispatch": entry.dispatch,
                }),
            )
        })
        .collect();
    json!({
        "slots": slots,
        "unassigned": unassigned,
        "module_slots": { "total": MODULE_ACTION_SLOT_COUNT, "used": module_slots_used(entries) },
    })
}
