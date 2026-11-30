/**
 * What a tap/hold key does, as two separate parts, and how to store that in QMK.
 *
 * QMK has three ways to give one key a tap action and a hold action:
 * - Mod-Tap `MT(mods, kc)`: tap a plain key, hold any modifier combination (one hand).
 * - Layer-Tap `LT(layer, kc)`: tap a plain key, hold layer 0–15 on while held.
 * - Tap dance `TD(n)`: tap and hold can each be any keycode (shortcuts, module actions, layer toggles),
 *   at the cost of one of the firmware's tap-dance entries.
 * `planTapHold` picks the simplest one that can express what was chosen, or explains why none can.
 */
import {
  decodeQmkKeycode,
  EMPTY_TAP_DANCE,
  encodeLayerTap,
  encodeModTap,
  encodeTapDance,
  isBasicKeycode,
  isLayerTap,
  isModTap,
  KC_NO,
  layerOpOf,
  MAX_LAYER_TAP_LAYER,
  maskForModifierKeycode,
  modifierKeycodeForMask,
  modsWords,
  QK_MOMENTARY,
  type TapDanceEntry,
  tapDanceIndex,
} from "../../api/vialProtocol";

export type HoldChoice = { kind: "none" } | { kind: "mods"; mods: number } | { kind: "keycode"; keycode: number };

export type TapHoldSource =
  | { kind: "plain" }
  | { kind: "mod_tap" }
  | { kind: "layer_tap" }
  | { kind: "tap_dance"; index: number };

export interface TapHoldParts {
  tap: number;
  hold: HoldChoice;
  source: TapHoldSource;
}

/** Splits a key's keycode into its tap part and hold part. Holding one modifier reads as a modifier. */
export function splitTapHold(kc: number, tapDances: TapDanceEntry[] | null | undefined): TapHoldParts {
  if (isModTap(kc))
    return { tap: kc & 0xff, hold: { kind: "mods", mods: (kc >> 8) & 0x1f }, source: { kind: "mod_tap" } };
  if (isLayerTap(kc)) {
    return {
      tap: kc & 0xff,
      hold: { kind: "keycode", keycode: QK_MOMENTARY | ((kc >> 8) & 0x0f) },
      source: { kind: "layer_tap" },
    };
  }
  const td = tapDanceIndex(kc);
  if (td != null) {
    const entry = tapDances?.[td] ?? EMPTY_TAP_DANCE;
    const mods = maskForModifierKeycode(entry.on_hold);
    const hold: HoldChoice =
      entry.on_hold === KC_NO
        ? { kind: "none" }
        : mods != null
          ? { kind: "mods", mods }
          : { kind: "keycode", keycode: entry.on_hold };
    return { tap: entry.on_tap, hold, source: { kind: "tap_dance", index: td } };
  }
  return { tap: kc, hold: { kind: "none" }, source: { kind: "plain" } };
}

export type TapHoldPlan =
  | { kind: "keycode"; keycode: number; how: "plain" | "mod_tap" | "layer_tap"; explain: string }
  | { kind: "tap_dance"; on_tap: number; on_hold: number; explain: string }
  | { kind: "impossible"; explain: string };

const TD_TIMING =
  "A tap dance sends its tap once the tapping term passes or you press another key, so the tap lands a moment later than on a Mod-Tap.";

function holdWords(hold: HoldChoice): string {
  if (hold.kind === "mods") return modsWords(hold.mods);
  if (hold.kind === "keycode") return decodeQmkKeycode(hold.keycode).detail ?? decodeQmkKeycode(hold.keycode).label;
  return "nothing";
}

/** The simplest QMK encoding for "tap does `tap`, hold does `hold`". */
export function planTapHold(tap: number, hold: HoldChoice): TapHoldPlan {
  const tapBasic = isBasicKeycode(tap);
  if (hold.kind === "none" || (hold.kind === "keycode" && hold.keycode === KC_NO)) {
    return {
      kind: "keycode",
      keycode: tap,
      how: "plain",
      explain: "No hold action: the key just does its tap action.",
    };
  }
  if (hold.kind === "mods" && (hold.mods & 0x0f) === 0) {
    return { kind: "impossible", explain: "Pick at least one modifier to hold." };
  }
  const singleModKey = hold.kind === "mods" ? modifierKeycodeForMask(hold.mods) : null;
  const holdMods =
    hold.kind === "mods" ? hold.mods : hold.kind === "keycode" ? maskForModifierKeycode(hold.keycode) : null;

  if (holdMods != null && tapBasic) {
    return {
      kind: "keycode",
      keycode: encodeModTap(holdMods, tap),
      how: "mod_tap",
      explain: `Saved as a Mod-Tap: hold for ${modsWords(holdMods)}.`,
    };
  }
  const op = hold.kind === "keycode" ? layerOpOf(hold.keycode) : null;
  if (op && op.base === QK_MOMENTARY && op.layer <= MAX_LAYER_TAP_LAYER && tapBasic) {
    return {
      kind: "keycode",
      keycode: encodeLayerTap(op.layer, tap),
      how: "layer_tap",
      explain: `Saved as a Layer-Tap: layer ${op.layer} is on while you hold the key.`,
    };
  }

  const onHold = hold.kind === "mods" ? singleModKey : hold.keycode;
  if (onHold == null) {
    return {
      kind: "impossible",
      explain: `QMK can hold ${modsWords(
        holdMods ?? 0,
      )} together only in a Mod-Tap, and a Mod-Tap can only tap a plain key. Make the tap a plain key, or hold a single modifier.`,
    };
  }
  let why: string;
  if (!tapBasic) {
    why = "QMK's Mod-Tap and Layer-Tap can only tap a plain key, so this key uses a tap dance.";
  } else if (op && op.base === QK_MOMENTARY) {
    why = `Layer-Tap only reaches layers 0–${MAX_LAYER_TAP_LAYER}, so this key uses a tap dance.`;
  } else {
    why = `Holding for ${holdWords(hold)} needs a tap dance; Mod-Tap and Layer-Tap only hold modifiers or a layer.`;
  }
  return { kind: "tap_dance", on_tap: tap, on_hold: onHold, explain: `${why} ${TD_TIMING}` };
}

export interface KeyPosition {
  layer: number;
  row: number;
  col: number;
}

/** How many key positions (any layer) use `TD(index)`, not counting `except`. */
export function tapDanceUses(keymaps: number[][][], index: number, except?: KeyPosition): number {
  const kc = encodeTapDance(index);
  let n = 0;
  keymaps.forEach((rows, layer) => {
    rows.forEach((cols, row) => {
      cols.forEach((code, col) => {
        if (code !== kc) return;
        if (except && except.layer === layer && except.row === row && except.col === col) return;
        n++;
      });
    });
  });
  return n;
}

export function isEmptyTapDance(e: TapDanceEntry | undefined): boolean {
  return !e || (!e.on_tap && !e.on_hold && !e.on_double_tap && !e.on_tap_hold);
}

/**
 * The tap-dance entry a key's tap/hold should be written to: the key's own entry when no other key
 * shares it, else the first entry that is empty and unused. Null when every entry is taken.
 */
export function chooseTapDanceSlot(
  currentKeycode: number,
  entries: TapDanceEntry[],
  keymaps: number[][][],
  here: KeyPosition,
): { index: number; reused: boolean } | null {
  const own = tapDanceIndex(currentKeycode);
  if (own != null && own < entries.length && tapDanceUses(keymaps, own, here) === 0) {
    return { index: own, reused: true };
  }
  for (let i = 0; i < entries.length; i++) {
    if (isEmptyTapDance(entries[i]) && tapDanceUses(keymaps, i) === 0) return { index: i, reused: false };
  }
  return null;
}

export const DEFAULT_TAPPING_TERM_MS = 200;
