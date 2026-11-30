/**
 * Native Vial / VIA Raw HID (`0xFF60:0x61`) protocol client & QMK keycode codec.
 *
 * Talks directly through `keyglassd`'s authenticated `/v2/vial/xfer` endpoint — no Vialite iframe,
 * no unrelated RGB/Backlight menus, 100% cohesive native Keyglass Studio experience.
 */
import { v2Client } from "./v2Client";

export const MATRIX_ROWS = 6;
export const MATRIX_COLS = 16;

/** QMK can address 32 layers with MO/TG/TO/DF/OSL/TT; Layer-Tap (LT) only reaches layers 0–15. */
export const MAX_QMK_LAYERS = 32;
export const MAX_LAYER_TAP_LAYER = 15;

// VIA / Vial Raw HID command opcodes (32-byte packets)
const ID_GET_KEYCODE = 0x04;
const ID_SET_KEYCODE = 0x05;
const ID_DYNAMIC_KEYMAP_GET_LAYER_COUNT = 0x11;
const ID_DYNAMIC_KEYMAP_GET_BUFFER = 0x12;
const ID_VIAL_PREFIX = 0xfe;
const VIAL_QMK_SETTINGS_QUERY = 0x09;
const VIAL_QMK_SETTINGS_GET = 0x0a;
const VIAL_QMK_SETTINGS_SET = 0x0b;
const VIAL_DYNAMIC_ENTRY_OP = 0x0d;
const DYNAMIC_ENTRY_GET_COUNTS = 0x00;
const DYNAMIC_ENTRY_TAP_DANCE_GET = 0x01;
const DYNAMIC_ENTRY_TAP_DANCE_SET = 0x02;

// QMK keycode ranges (quantum/keycodes.h)
export const KC_NO = 0x0000;
export const KC_TRNS = 0x0001;
const QK_MODS_MAX = 0x1fff;
const QK_MOD_TAP = 0x2000;
const QK_MOD_TAP_MAX = 0x3fff;
const QK_LAYER_TAP = 0x4000;
const QK_LAYER_TAP_MAX = 0x4fff;
const QK_LAYER_MOD = 0x5000;
const QK_LAYER_MOD_MAX = 0x51ff;
export const QK_TO = 0x5200;
export const QK_MOMENTARY = 0x5220;
export const QK_DEF_LAYER = 0x5240;
export const QK_TOGGLE_LAYER = 0x5260;
export const QK_ONE_SHOT_LAYER = 0x5280;
const QK_ONE_SHOT_MOD = 0x52a0;
export const QK_LAYER_TAP_TOGGLE = 0x52c0;
const QK_PERSISTENT_DEF_LAYER = 0x52e0;
const QK_TAP_DANCE = 0x5700;
const QK_TAP_DANCE_MAX = 0x57ff;

/** Standard lock-screen shortcuts: Ctrl+Cmd+Q locks macOS, Win+L locks Windows (either hand's modifiers). */
export const LOCK_SCREEN_MAC = 0x0914;
export const LOCK_SCREEN_WINDOWS = 0x080f;
const LOCK_SCREEN_CODES = new Map<number, string>([
  [LOCK_SCREEN_MAC, "Ctrl+Cmd+Q — locks the screen on macOS"],
  [0x1914, "Right Ctrl+Cmd+Q — locks the screen on macOS"],
  [LOCK_SCREEN_WINDOWS, "Win+L — locks the screen on Windows"],
  [0x180f, "Right Win+L — locks the screen on Windows"],
]);
export const LOCK_GLYPH = "🔒";

export interface ActionSlotInfo {
  slot: number;
  keycode: number;
  action_id: string;
  module_id?: string;
  /** The owning module's manifest name. Studio adds this from the module list; the daemon doesn't send it. */
  module_name?: string;
  label?: string;
  short_label?: string;
  icon?: string;
  accent?: string;
  mode?: string;
}

export interface DecodedKeycode {
  label: string;
  sub?: string;
  kind: "basic" | "mod" | "layer" | "hold_tap" | "action" | "gamepad" | "trns" | "none";
  accent?: string;
  /** A sentence-length description, for titles and the "Bound to" line. */
  detail?: string;
}

/** One Vial tap-dance entry, field names as on the `keyboard/tap_dances` bus topic. */
export interface TapDanceEntry {
  on_tap: number;
  on_hold: number;
  on_double_tap: number;
  on_tap_hold: number;
  tapping_term_ms: number;
}

export const EMPTY_TAP_DANCE: TapDanceEntry = {
  on_tap: 0,
  on_hold: 0,
  on_double_tap: 0,
  on_tap_hold: 0,
  tapping_term_ms: 0,
};

export interface KeycodeOption {
  code: number;
  label: string;
  sub?: string;
  group: string;
}

export const ANALOG_GAMEPAD_KEYS: Array<{ code: number; label: string; name: string; group: string }> = [
  { code: 0x7e27, label: "LS↑", name: "Left Stick Up", group: "Left Stick" },
  { code: 0x7e28, label: "LS↓", name: "Left Stick Down", group: "Left Stick" },
  { code: 0x7e29, label: "LS←", name: "Left Stick Left", group: "Left Stick" },
  { code: 0x7e2a, label: "LS→", name: "Left Stick Right", group: "Left Stick" },
  { code: 0x7e2b, label: "RS↑", name: "Right Stick Up", group: "Right Stick" },
  { code: 0x7e2c, label: "RS↓", name: "Right Stick Down", group: "Right Stick" },
  { code: 0x7e2d, label: "RS←", name: "Right Stick Left", group: "Right Stick" },
  { code: 0x7e2e, label: "RS→", name: "Right Stick Right", group: "Right Stick" },
  { code: 0x7e2f, label: "LT", name: "Left Trigger (Analog)", group: "Triggers & Bumpers" },
  { code: 0x7e30, label: "RT", name: "Right Trigger (Analog)", group: "Triggers & Bumpers" },
  { code: 0x7e35, label: "LB", name: "Left Bumper", group: "Triggers & Bumpers" },
  { code: 0x7e36, label: "RB", name: "Right Bumper", group: "Triggers & Bumpers" },
  { code: 0x7e31, label: "A", name: "Button A (South)", group: "Face Buttons" },
  { code: 0x7e32, label: "B", name: "Button B (East)", group: "Face Buttons" },
  { code: 0x7e33, label: "X", name: "Button X (West)", group: "Face Buttons" },
  { code: 0x7e34, label: "Y", name: "Button Y (North)", group: "Face Buttons" },
  { code: 0x7e37, label: "L3", name: "Left Stick Click", group: "System & Sticks" },
  { code: 0x7e38, label: "R3", name: "Right Stick Click", group: "System & Sticks" },
  { code: 0x7e3d, label: "Start", name: "Start / Menu", group: "System & Sticks" },
  { code: 0x7e3e, label: "Back", name: "Back / View", group: "System & Sticks" },
  { code: 0x7e3f, label: "Guide", name: "Guide / Home", group: "System & Sticks" },
  { code: 0x7e39, label: "D↑", name: "D-Pad Up", group: "D-Pad" },
  { code: 0x7e3a, label: "D↓", name: "D-Pad Down", group: "D-Pad" },
  { code: 0x7e3b, label: "D←", name: "D-Pad Left", group: "D-Pad" },
  { code: 0x7e3c, label: "D→", name: "D-Pad Right", group: "D-Pad" },
];

const GP_BY_CODE = new Map(ANALOG_GAMEPAD_KEYS.map((g) => [g.code, g]));

const BUILTIN_FLUX_ACTIONS = new Map<number, { label: string; name: string }>([
  [0, { label: "Bright+", name: "Display Brightness Up" }],
  [1, { label: "Bright-", name: "Display Brightness Down" }],
  [2, { label: "Prof+", name: "Next Profile" }],
  [3, { label: "Prof-", name: "Previous Profile" }],
  [4, { label: "Act+", name: "Next Actuation Mode" }],
  [5, { label: "Act-", name: "Previous Actuation Mode" }],
  [6, { label: "Linux", name: "OS Mode: Linux" }],
  [7, { label: "macOS", name: "OS Mode: macOS" }],
  [8, { label: "Win", name: "OS Mode: Windows" }],
  [9, { label: "Lock", name: "Auto-Profile Lock" }],
  [10, { label: "Pomo", name: "Pomodoro Start / Pause" }],
  [11, { label: "Reset", name: "Pomodoro Reset" }],
  [12, { label: "Theme+", name: "Next Theme" }],
  [13, { label: "Theme-", name: "Previous Theme" }],
]);

const HID_LABELS = new Map<number, string>([
  [0x1e, "1"],
  [0x1f, "2"],
  [0x20, "3"],
  [0x21, "4"],
  [0x22, "5"],
  [0x23, "6"],
  [0x24, "7"],
  [0x25, "8"],
  [0x26, "9"],
  [0x27, "0"],
  [0x28, "Enter"],
  [0x29, "Esc"],
  [0x2a, "Bksp"],
  [0x2b, "Tab"],
  [0x2c, "Space"],
  [0x2d, "-"],
  [0x2e, "="],
  [0x2f, "["],
  [0x30, "]"],
  [0x31, "\\"],
  [0x32, "#"],
  [0x33, ";"],
  [0x34, "'"],
  [0x35, "`"],
  [0x36, ","],
  [0x37, "."],
  [0x38, "/"],
  [0x39, "Caps"],
  [0x3a, "F1"],
  [0x3b, "F2"],
  [0x3c, "F3"],
  [0x3d, "F4"],
  [0x3e, "F5"],
  [0x3f, "F6"],
  [0x40, "F7"],
  [0x41, "F8"],
  [0x42, "F9"],
  [0x43, "F10"],
  [0x44, "F11"],
  [0x45, "F12"],
  [0x46, "PrtSc"],
  [0x47, "ScrLk"],
  [0x48, "Pause"],
  [0x49, "Ins"],
  [0x4a, "Home"],
  [0x4b, "PgUp"],
  [0x4c, "Del"],
  [0x4d, "End"],
  [0x4e, "PgDn"],
  [0x4f, "→"],
  [0x50, "←"],
  [0x51, "↓"],
  [0x52, "↑"],
  [0x53, "NumLk"],
  [0x54, "P/"],
  [0x55, "P*"],
  [0x56, "P-"],
  [0x57, "P+"],
  [0x58, "PEnt"],
  [0x59, "P1"],
  [0x5a, "P2"],
  [0x5b, "P3"],
  [0x5c, "P4"],
  [0x5d, "P5"],
  [0x5e, "P6"],
  [0x5f, "P7"],
  [0x60, "P8"],
  [0x61, "P9"],
  [0x62, "P0"],
  [0x63, "P."],
  [0x64, "ISO\\"],
  [0x65, "Menu"],
  [0x67, "P="],
  [0x68, "F13"],
  [0x69, "F14"],
  [0x6a, "F15"],
  [0x6b, "F16"],
  [0x6c, "F17"],
  [0x6d, "F18"],
  [0x6e, "F19"],
  [0x6f, "F20"],
  [0x70, "F21"],
  [0x71, "F22"],
  [0x72, "F23"],
  [0x73, "F24"],
  [0xa5, "Power"],
  [0xa6, "Sleep"],
  [0xa7, "Wake"],
  [0xa8, "Mute"],
  [0xa9, "Vol+"],
  [0xaa, "Vol-"],
  [0xab, "Next"],
  [0xac, "Prev"],
  [0xad, "Stop"],
  [0xae, "Play"],
  [0xbd, "Bri+"],
  [0xbe, "Bri-"],
  [0xc1, "Mission"],
  [0xc2, "Launch"],
  [0xe0, "LCtrl"],
  [0xe1, "LShift"],
  [0xe2, "LOpt"],
  [0xe3, "LCmd"],
  [0xe4, "RCtrl"],
  [0xe5, "RShift"],
  [0xe6, "ROpt"],
  [0xe7, "RCmd"],
]);

export const HOLD_MOD_OPTIONS: Array<{ bit: number; label: string; short: string }> = [
  { bit: 0x01, label: "Left Ctrl", short: "Ctrl" },
  { bit: 0x02, label: "Left Shift", short: "Shift" },
  { bit: 0x04, label: "Left Opt / Alt", short: "Opt" },
  { bit: 0x08, label: "Left Cmd / GUI", short: "Cmd" },
  { bit: 0x11, label: "Right Ctrl", short: "RCtl" },
  { bit: 0x12, label: "Right Shift", short: "RSft" },
  { bit: 0x14, label: "Right Opt / Alt", short: "ROpt" },
  { bit: 0x18, label: "Right Cmd / GUI", short: "RCmd" },
];

/** QMK 5-bit modifier mask: bits 0–3 Ctrl/Shift/Alt/GUI, bit 4 = right-hand (applies to all of them). */
export const MOD_CTRL = 0x01;
export const MOD_SHIFT = 0x02;
export const MOD_ALT = 0x04;
export const MOD_GUI = 0x08;
export const MOD_RIGHT = 0x10;

const MOD_PARTS: Array<{ bit: number; glyph: string; word: string }> = [
  { bit: MOD_CTRL, glyph: "⌃", word: "Ctrl" },
  { bit: MOD_SHIFT, glyph: "⇧", word: "Shift" },
  { bit: MOD_ALT, glyph: "⌥", word: "Alt/Opt" },
  { bit: MOD_GUI, glyph: "⌘", word: "Cmd/Win" },
];

/** Compact glyphs for a modifier mask, e.g. `⌃⇧` or `R⌘`. */
export function modsGlyphs(mask: number): string {
  const parts = MOD_PARTS.filter((p) => mask & p.bit).map((p) => p.glyph);
  return `${mask & MOD_RIGHT ? "R" : ""}${parts.join("")}`;
}

/** Words for a modifier mask, e.g. `Ctrl+Shift` or `Right Cmd/Win`. */
export function modsWords(mask: number): string {
  const parts = MOD_PARTS.filter((p) => mask & p.bit).map((p) => p.word);
  if (parts.length === 0) return "no modifier";
  return `${mask & MOD_RIGHT ? "Right " : ""}${parts.join("+")}`;
}

/** The modifier key itself (KC_LCTL..KC_RGUI) for a mask with exactly one modifier, else null. */
export function modifierKeycodeForMask(mask: number): number | null {
  const low = mask & 0x0f;
  const idx = [MOD_CTRL, MOD_SHIFT, MOD_ALT, MOD_GUI].indexOf(low);
  if (idx < 0) return null;
  return (mask & MOD_RIGHT ? 0xe4 : 0xe0) + idx;
}

/** The modifier mask a modifier key (KC_LCTL..KC_RGUI) holds, else null. */
export function maskForModifierKeycode(kc: number): number | null {
  if (kc < 0xe0 || kc > 0xe7) return null;
  const i = kc - 0xe0;
  return (1 << (i & 3)) | (i >= 4 ? MOD_RIGHT : 0);
}

export const LAYER_OP_OPTIONS: Array<{ base: number; prefix: string; name: string; desc: string }> = [
  { base: 0x5220, prefix: "MO", name: "Hold (MO)", desc: "Active while key is held" },
  { base: 0x5260, prefix: "TG", name: "Toggle (TG)", desc: "Tap to turn layer on or off" },
  { base: 0x5200, prefix: "TO", name: "Switch to (TO)", desc: "Turn on this layer, turn off others above base" },
  { base: 0x5240, prefix: "DF", name: "Default (DF)", desc: "Switch base default layer" },
  { base: 0x5280, prefix: "OSL", name: "One-Shot (OSL)", desc: "Active for next keypress" },
  { base: 0x52c0, prefix: "TT", name: "Tap-Toggle (TT)", desc: "Hold for momentary, tap to toggle" },
];

const hidKeys = (codes: number[]) => codes.map((c) => ({ code: c, label: HID_LABELS.get(c) ?? hexKeycode(c) }));

export const KEY_PICKER_GROUPS: Array<{ group: string; keys: Array<{ code: number; label: string }> }> = [
  {
    group: "Special",
    keys: [
      { code: KC_TRNS, label: "▽ Trans" },
      { code: KC_NO, label: "✕ None" },
      { code: 0x7c73, label: "CapsWord" },
      { code: 0x7c79, label: "Repeat" },
      { code: 0x7c7b, label: "Layer Lock" },
    ],
  },
  {
    group: "Letters",
    keys: Array.from({ length: 26 }, (_, i) => ({
      code: 0x04 + i,
      label: String.fromCharCode(65 + i),
    })),
  },
  {
    group: "Numbers & Symbols",
    keys: hidKeys([
      0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x35, 0x2d, 0x2e, 0x2f, 0x30, 0x31, 0x33, 0x34, 0x36,
      0x37, 0x38, 0x32, 0x64,
    ]),
  },
  {
    group: "Modifiers & Editing",
    keys: hidKeys([
      0xe0, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0x29, 0x2b, 0x39, 0x28, 0x2a, 0x2c, 0x4c, 0x49, 0x65,
    ]),
  },
  {
    group: "Navigation & Arrows",
    keys: hidKeys([0x52, 0x51, 0x50, 0x4f, 0x4a, 0x4d, 0x4b, 0x4e, 0x46, 0x47, 0x48]),
  },
  {
    group: "Function Keys",
    keys: hidKeys([
      0x3a, 0x3b, 0x3c, 0x3d, 0x3e, 0x3f, 0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x68, 0x69, 0x6a, 0x6b, 0x6c, 0x6d, 0x6e,
      0x6f, 0x70, 0x71, 0x72, 0x73,
    ]),
  },
  {
    group: "Media & System",
    keys: [
      ...hidKeys([0xa8, 0xaa, 0xa9, 0xac, 0xae, 0xab, 0xad, 0xbe, 0xbd, 0xc1, 0xc2, 0xa6]),
      { code: LOCK_SCREEN_MAC, label: `${LOCK_GLYPH} Lock (macOS)` },
      { code: LOCK_SCREEN_WINDOWS, label: `${LOCK_GLYPH} Lock (Windows)` },
    ],
  },
  {
    group: "Numpad",
    keys: hidKeys([
      0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f, 0x60, 0x61, 0x62, 0x63, 0x67,
    ]),
  },
];

/** Maps browser `KeyboardEvent.code` to standard USB HID Usage ID for instant "Press a key" capture! */
export function domCodeToHid(code: string): number | null {
  if (/^Key[A-Z]$/.test(code)) return 0x04 + (code.charCodeAt(3) - 65);
  if (/^Digit[1-9]$/.test(code)) return 0x1e + (code.charCodeAt(5) - 49);
  if (code === "Digit0") return 0x27;
  if (/^F([1-9]|1[0-2])$/.test(code)) return 0x3a + (Number(code.slice(1)) - 1);
  if (/^F(1[3-9]|2[0-4])$/.test(code)) return 0x68 + (Number(code.slice(1)) - 13);
  const map: Record<string, number> = {
    Enter: 0x28,
    Escape: 0x29,
    Backspace: 0x2a,
    Tab: 0x2b,
    Space: 0x2c,
    Minus: 0x2d,
    Equal: 0x2e,
    BracketLeft: 0x2f,
    BracketRight: 0x30,
    Backslash: 0x31,
    Semicolon: 0x33,
    Quote: 0x34,
    Backquote: 0x35,
    Comma: 0x36,
    Period: 0x37,
    Slash: 0x38,
    CapsLock: 0x39,
    PrintScreen: 0x46,
    ScrollLock: 0x47,
    Pause: 0x48,
    Insert: 0x49,
    Home: 0x4a,
    PageUp: 0x4b,
    Delete: 0x4c,
    End: 0x4d,
    PageDown: 0x4e,
    ArrowRight: 0x4f,
    ArrowLeft: 0x50,
    ArrowDown: 0x51,
    ArrowUp: 0x52,
    NumLock: 0x53,
    IntlBackslash: 0x64,
    ContextMenu: 0x65,
    ControlLeft: 0xe0,
    ShiftLeft: 0xe1,
    AltLeft: 0xe2,
    MetaLeft: 0xe3,
    ControlRight: 0xe4,
    ShiftRight: 0xe5,
    AltRight: 0xe6,
    MetaRight: 0xe7,
  };
  return map[code] ?? null;
}

export function hexKeycode(kc: number): string {
  return `0x${kc.toString(16).toUpperCase().padStart(4, "0")}`;
}

export function encodeModTap(modBit: number, tapHid: number): number {
  return QK_MOD_TAP | ((modBit & 0x1f) << 8) | (tapHid & 0xff);
}

export function encodeLayerTap(layer: number, tapHid: number): number {
  return QK_LAYER_TAP | ((layer & 0x0f) << 8) | (tapHid & 0xff);
}

export function encodeLayerOp(base: number, layer: number): number {
  return base | (layer & 0x1f);
}

/** Encodes a modified QMK keycode (`0x0100..0x1FFF`: e.g. `S(KC_1)` = `!`, `C(S(G(KC_4)))` = screenshot). */
export function encodeModifiedKey(modMask: number, tapHid: number): number {
  return ((modMask & 0x1f) << 8) | (tapHid & 0xff);
}

export function encodeTapDance(index: number): number {
  return QK_TAP_DANCE | (index & 0xff);
}

export function isBasicKeycode(kc: number): boolean {
  return kc >= 0 && kc <= 0xff;
}

export function isModTap(kc: number): boolean {
  return kc >= QK_MOD_TAP && kc <= QK_MOD_TAP_MAX;
}

export function isLayerTap(kc: number): boolean {
  return kc >= QK_LAYER_TAP && kc <= QK_LAYER_TAP_MAX;
}

/** Tap-dance index of a `TD(n)` keycode, else null. */
export function tapDanceIndex(kc: number): number | null {
  return kc >= QK_TAP_DANCE && kc <= QK_TAP_DANCE_MAX ? kc & 0xff : null;
}

/** `{ op base, layer }` for MO/TG/TO/DF/OSL/TT keycodes, else null. */
export function layerOpOf(kc: number): { base: number; layer: number } | null {
  if (kc < QK_TO || kc >= QK_PERSISTENT_DEF_LAYER) return null;
  const base = kc & 0xffe0;
  if (base === QK_ONE_SHOT_MOD) return null;
  return { base, layer: kc & 0x1f };
}

export interface DecodeContext {
  /** Firmware tap-dance entries by index, to show a `TD(n)` key as what it does. */
  tapDances?: TapDanceEntry[];
}

export function decodeQmkKeycode(
  kc: number,
  actionsBySlot: Record<number, ActionSlotInfo> = {},
  ctx: DecodeContext = {},
): DecodedKeycode {
  if (kc === KC_NO) return { label: "✕", kind: "none", detail: "Nothing" };
  if (kc === KC_TRNS) return { label: "▽", kind: "trns", detail: "Transparent — uses the key from the layer below" };
  if (kc >= 0x04 && kc <= 0x1d) {
    return { label: String.fromCharCode(65 + (kc - 0x04)), kind: "basic" };
  }
  if (kc <= 0xff) {
    const lbl = HID_LABELS.get(kc) ?? hexKeycode(kc);
    const isMod = kc >= 0xe0 && kc <= 0xe7;
    return { label: lbl, kind: isMod ? "mod" : "basic" };
  }
  // Modified keycodes: 0x0100..0x1FFF (S(kc), C(kc), A(kc), G(kc), combos like Ctrl+Shift+Cmd+4!)
  if (kc <= QK_MODS_MAX) {
    const lock = LOCK_SCREEN_CODES.get(kc);
    if (lock) return { label: `${LOCK_GLYPH} Lock`, kind: "mod", accent: "#fbbf24", detail: lock };
    const mods = (kc >> 8) & 0x1f;
    const baseDec = decodeQmkKeycode(kc & 0xff, actionsBySlot);
    return {
      label: `${modsGlyphs(mods)}${baseDec.label}`,
      sub: "Mod",
      kind: "mod",
      accent: "#60a5fa",
      detail: `${modsWords(mods)}+${baseDec.label}`,
    };
  }
  // Mod-Tap: MT(mod, kc)
  if (isModTap(kc)) {
    const tap = decodeQmkKeycode(kc & 0xff, actionsBySlot);
    const modBits = (kc >> 8) & 0x1f;
    return {
      label: tap.label,
      sub: modsGlyphs(modBits),
      kind: "hold_tap",
      accent: "#a78bfa",
      detail: `Tap: ${tap.label} · Hold: ${modsWords(modBits)} (Mod-Tap)`,
    };
  }
  // Layer-Tap: LT(layer, kc)
  if (isLayerTap(kc)) {
    const tap = decodeQmkKeycode(kc & 0xff, actionsBySlot);
    const lyr = (kc >> 8) & 0x0f;
    return {
      label: tap.label,
      sub: `L${lyr}`,
      kind: "hold_tap",
      accent: "#a78bfa",
      detail: `Tap: ${tap.label} · Hold: layer ${lyr} (Layer-Tap)`,
    };
  }
  // Layer-Mod: LM(layer, mod) — layer on with modifiers held
  if (kc >= QK_LAYER_MOD && kc <= QK_LAYER_MOD_MAX) {
    const lyr = (kc >> 5) & 0x0f;
    const mods = kc & 0x1f;
    return {
      label: `LM(${lyr})`,
      sub: modsGlyphs(mods),
      kind: "layer",
      accent: "#c084fc",
      detail: `Hold: layer ${lyr} with ${modsWords(mods)}`,
    };
  }
  if (kc >= QK_ONE_SHOT_MOD && kc < QK_ONE_SHOT_MOD + 0x20) {
    const mods = kc & 0x1f;
    return {
      label: `OSM ${modsGlyphs(mods)}`,
      kind: "mod",
      accent: "#60a5fa",
      detail: `One-shot ${modsWords(mods)} (applies to the next key)`,
    };
  }
  // Layer keys: TO / MO / DF / TG / OSL / TT / PDF
  if (kc >= QK_TO && kc <= 0x52ff) {
    const lyr = kc & 0x1f;
    const layer = (label: string, detail: string): DecodedKeycode => ({
      label,
      sub: `L${lyr}`,
      kind: "layer",
      accent: "#c084fc",
      detail,
    });
    if (kc < QK_MOMENTARY) return layer(`TO(${lyr})`, `Switch to layer ${lyr}`);
    if (kc < QK_DEF_LAYER) return layer(`MO(${lyr})`, `Layer ${lyr} while held`);
    if (kc < QK_TOGGLE_LAYER) return layer(`DF(${lyr})`, `Make layer ${lyr} the base layer`);
    if (kc < QK_ONE_SHOT_LAYER) return layer(`TG(${lyr})`, `Toggle layer ${lyr} on or off`);
    if (kc < QK_ONE_SHOT_MOD) return layer(`OSL(${lyr})`, `Layer ${lyr} for the next key`);
    if (kc < QK_PERSISTENT_DEF_LAYER) return layer(`TT(${lyr})`, `Layer ${lyr} while held, tap to toggle`);
    return layer(`PDF(${lyr})`, `Make layer ${lyr} the saved base layer`);
  }
  // Tap Dance: TD(n) (0x5700..0x57FF)
  const td = tapDanceIndex(kc);
  if (td != null) {
    const entry = ctx.tapDances?.[td];
    if (entry && (entry.on_tap || entry.on_hold || entry.on_double_tap || entry.on_tap_hold)) {
      const tap = entry.on_tap ? decodeQmkKeycode(entry.on_tap, actionsBySlot) : null;
      const hold = entry.on_hold ? decodeQmkKeycode(entry.on_hold, actionsBySlot) : null;
      const parts = [
        tap ? `Tap: ${tap.detail ?? tap.label}` : null,
        hold ? `Hold: ${hold.detail ?? hold.label}` : null,
        entry.on_double_tap ? `Double tap: ${decodeQmkKeycode(entry.on_double_tap, actionsBySlot).label}` : null,
        entry.on_tap_hold ? `Tap then hold: ${decodeQmkKeycode(entry.on_tap_hold, actionsBySlot).label}` : null,
      ].filter(Boolean);
      return {
        label: tap?.label ?? hold?.label ?? `TD(${td})`,
        sub: hold && tap ? hold.label : `TD${td}`,
        kind: "hold_tap",
        accent: "#f472b6",
        detail: `${parts.join(" · ")} (Tap Dance ${td})`,
      };
    }
    return { label: `TD(${td})`, sub: "Dance", kind: "hold_tap", accent: "#f472b6", detail: `Tap Dance ${td} (empty)` };
  }
  // Fixed 25-slot Analog Gamepad block (0x7E27..0x7E3F)
  const gp = GP_BY_CODE.get(kc);
  if (gp) {
    return { label: gp.label, sub: "Pad", kind: "gamepad", accent: "#58f29c", detail: gp.name };
  }
  // QK_USER_31 is the firmware's macOS Globe key, not an action.
  if (kc === 0x7e5f) return { label: "Globe", kind: "basic" };
  // Actions: QK_KB_0..63 (0x7E00..0x7E3F) + QK_USER (0x7E40..0x7FFF), slot = keycode - 0x7E00.
  // Firmware before 2.1.6 only forwards QK_USER up to 0x7E5E.
  if (kc >= 0x7e00 && kc <= 0x7fff) {
    const slot = kc - 0x7e00;
    const act = actionsBySlot[slot];
    if (act && slot >= 14) {
      const lbl = act.short_label || act.label || act.action_id.split(".").pop() || `Act${slot}`;
      return {
        label: lbl,
        sub: act.mode === "hold" ? "Hold" : undefined,
        kind: "action",
        accent: act.accent || "#fa6831",
        detail: act.label || act.action_id,
      };
    }
    const bi = BUILTIN_FLUX_ACTIONS.get(slot);
    if (bi) return { label: bi.label, kind: "action", accent: "#7ae7ff", detail: bi.name };
    return { label: `Act${slot}`, kind: "action", accent: "#fa6831" };
  }
  if (kc === 0x7c73) return { label: "CW", kind: "mod", detail: "Caps Word" };
  if (kc === 0x7c79) return { label: "Rep", kind: "basic", detail: "Repeat the last key" };
  if (kc === 0x7c7b) return { label: "LLock", kind: "layer", accent: "#c084fc", detail: "Lock the current layer on" };
  return { label: hexKeycode(kc), kind: "basic" };
}

async function xfer(packet: number[]): Promise<number[]> {
  const padded = new Array(32).fill(0);
  for (let i = 0; i < Math.min(32, packet.length); i++) padded[i] = packet[i] & 0xff;
  const res = await v2Client.vialXfer(padded);
  return res.data;
}

const le16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const readLe16 = (buf: number[], off: number) => ((buf[off] ?? 0) | ((buf[off + 1] ?? 0) << 8)) & 0xffff;

/** Number of keymap layers the firmware has (VIA `0x11`); every one of them is editable. */
export async function vialGetLayerCount(): Promise<number> {
  const resp = await xfer([ID_DYNAMIC_KEYMAP_GET_LAYER_COUNT]);
  return Math.max(1, Math.min(MAX_QMK_LAYERS, resp[1] ?? 1));
}

/** Reads the entire live `[layer][row][col]` keymap matrix from RP2040 Vial EEPROM. */
export async function vialReadAllLayers(
  rows = MATRIX_ROWS,
  cols = MATRIX_COLS,
): Promise<{ layerCount: number; keymaps: number[][][] }> {
  const layerCount = await vialGetLayerCount();
  const totalBytes = layerCount * rows * cols * 2;
  const buf = new Uint8Array(totalBytes);
  const chunkMax = 28;
  for (let off = 0; off < totalBytes; off += chunkMax) {
    const sz = Math.min(chunkMax, totalBytes - off);
    const resp = await xfer([ID_DYNAMIC_KEYMAP_GET_BUFFER, (off >> 8) & 0xff, off & 0xff, sz]);
    for (let i = 0; i < sz; i++) {
      buf[off + i] = resp[4 + i] ?? 0;
    }
  }
  const keymaps: number[][][] = [];
  let p = 0;
  for (let l = 0; l < layerCount; l++) {
    const layerRows: number[][] = [];
    for (let r = 0; r < rows; r++) {
      const colsArr: number[] = [];
      for (let c = 0; c < cols; c++) {
        const hi = buf[p++] ?? 0;
        const lo = buf[p++] ?? 0;
        colsArr.push((hi << 8) | lo);
      }
      layerRows.push(colsArr);
    }
    keymaps.push(layerRows);
  }
  return { layerCount, keymaps };
}

export async function vialGetKeycode(layer: number, row: number, col: number): Promise<number> {
  const resp = await xfer([ID_GET_KEYCODE, layer & 0xff, row & 0xff, col & 0xff]);
  return ((resp[4] ?? 0) << 8) | (resp[5] ?? 0);
}

/** Writes a single QMK keycode directly into live RP2040 Vial EEPROM (`< 2 ms`). */
export async function vialSetKeycode(layer: number, row: number, col: number, keycode: number): Promise<void> {
  await xfer([ID_SET_KEYCODE, layer & 0xff, row & 0xff, col & 0xff, (keycode >> 8) & 0xff, keycode & 0xff]);
}

/**
 * Every QMK Settings id the firmware serves (Vial `0xFE 0x09`), in ascending order. Firmware without
 * QMK Settings answers with no ids; a setting missing here isn't available on this keyboard.
 */
export async function vialQmkSettingsQuery(): Promise<number[]> {
  const ids: number[] = [];
  let greaterThan = 0;
  for (let page = 0; page < 64; page++) {
    const resp = await xfer([ID_VIAL_PREFIX, VIAL_QMK_SETTINGS_QUERY, ...le16(greaterThan)]);
    let added = 0;
    let done = false;
    for (let off = 0; off + 1 < 32; off += 2) {
      const qsid = readLe16(resp, off);
      if (qsid === 0xffff) {
        done = true;
        break;
      }
      if (qsid <= greaterThan) {
        done = true;
        break;
      }
      ids.push(qsid);
      greaterThan = qsid;
      added++;
    }
    if (done || added === 0) break;
  }
  return ids;
}

/** Reads a QMK setting's little-endian value (`width` bytes); null when the firmware refuses it. */
export async function vialQmkSettingGet(qsid: number, width: number): Promise<number | null> {
  const resp = await xfer([ID_VIAL_PREFIX, VIAL_QMK_SETTINGS_GET, ...le16(qsid)]);
  if ((resp[0] ?? 0xff) !== 0) return null;
  let v = 0;
  for (let i = 0; i < width; i++) v += (resp[1 + i] ?? 0) * 2 ** (8 * i);
  return v;
}

/** Writes a QMK setting (`width` little-endian bytes); the firmware saves it to EEPROM. */
export async function vialQmkSettingSet(qsid: number, value: number, width: number): Promise<void> {
  const bytes: number[] = [];
  for (let i = 0; i < width; i++) bytes.push(Math.floor(value / 2 ** (8 * i)) & 0xff);
  const resp = await xfer([ID_VIAL_PREFIX, VIAL_QMK_SETTINGS_SET, ...le16(qsid), ...bytes]);
  if ((resp[0] ?? 0xff) !== 0) throw new Error(`The keyboard refused QMK setting ${qsid}.`);
}

/** How many tap-dance, combo and key-override entries the firmware has (Vial `0xFE 0x0D 0x00`). */
export async function vialGetDynamicEntryCounts(): Promise<{ tapDance: number; combo: number; keyOverride: number }> {
  const resp = await xfer([ID_VIAL_PREFIX, VIAL_DYNAMIC_ENTRY_OP, DYNAMIC_ENTRY_GET_COUNTS]);
  return { tapDance: resp[0] ?? 0, combo: resp[1] ?? 0, keyOverride: resp[2] ?? 0 };
}

export async function vialGetTapDance(index: number): Promise<TapDanceEntry> {
  const resp = await xfer([ID_VIAL_PREFIX, VIAL_DYNAMIC_ENTRY_OP, DYNAMIC_ENTRY_TAP_DANCE_GET, index & 0xff]);
  if ((resp[0] ?? 0xff) !== 0) throw new Error(`The keyboard couldn't read tap dance ${index}.`);
  return {
    on_tap: readLe16(resp, 1),
    on_hold: readLe16(resp, 3),
    on_double_tap: readLe16(resp, 5),
    on_tap_hold: readLe16(resp, 7),
    tapping_term_ms: readLe16(resp, 9),
  };
}

export async function vialSetTapDance(index: number, entry: TapDanceEntry): Promise<void> {
  const resp = await xfer([
    ID_VIAL_PREFIX,
    VIAL_DYNAMIC_ENTRY_OP,
    DYNAMIC_ENTRY_TAP_DANCE_SET,
    index & 0xff,
    ...le16(entry.on_tap),
    ...le16(entry.on_hold),
    ...le16(entry.on_double_tap),
    ...le16(entry.on_tap_hold),
    ...le16(entry.tapping_term_ms),
  ]);
  if ((resp[0] ?? 0xff) !== 0) throw new Error(`The keyboard refused tap dance ${index}.`);
}

/** All tap-dance entries, in index order. */
export async function vialReadTapDances(): Promise<TapDanceEntry[]> {
  const { tapDance } = await vialGetDynamicEntryCounts();
  const out: TapDanceEntry[] = [];
  for (let i = 0; i < tapDance; i++) out.push(await vialGetTapDance(i));
  return out;
}
