/**
 * Plain words for keymap changes, e.g. "W on macOS → Play / Exit DOOM", for toasts, the Undo
 * button and the history. Works the same for changes made in Studio, fluxctl or through the API.
 */
import type { ComboEntry, KeymapChange, KeymapEntry, KeymapStep } from "../../api/keymapApi";
import { type ActionSlotInfo, decodeQmkKeycode, type TapDanceEntry } from "../../api/vialProtocol";

export interface DescribeContext {
  actionsBySlot: Record<number, ActionSlotInfo>;
  tapDances?: TapDanceEntry[];
  layerName: (layer: number) => string;
  /** The key index at a matrix position, for keys whose binding doesn't name them. */
  keyIndexAt?: (row: number, col: number) => number | undefined;
}

/** What a keycode does, in words: "A", "Play / Exit DOOM", "Tap: W · Hold: Ctrl (Mod-Tap)". */
export function actionWords(kc: number, ctx: DescribeContext): string {
  const dec = decodeQmkKeycode(kc, ctx.actionsBySlot, { tapDances: ctx.tapDances });
  if (dec.kind === "trns") return "Transparent";
  if (dec.kind === "none") return "Nothing";
  return dec.detail ?? dec.label;
}

/** The name a key goes by: its tap label ("W"), else "Key 33". */
export function keyName(row: number, col: number, keycode: number, ctx: DescribeContext): string {
  const dec = decodeQmkKeycode(keycode, ctx.actionsBySlot, { tapDances: ctx.tapDances });
  if (dec.kind !== "trns" && dec.kind !== "none" && !dec.label.startsWith("0x") && dec.label.length <= 12) {
    return dec.label;
  }
  const index = ctx.keyIndexAt?.(row, col);
  return index != null ? `Key ${index}` : `the key at R${row} C${col}`;
}

/** "W + E → Play / Exit DOOM". */
export function comboWords(combo: Pick<ComboEntry, "keys" | "output">, ctx: DescribeContext): string {
  const keys = combo.keys.map((k) => decodeQmkKeycode(k, ctx.actionsBySlot, { tapDances: ctx.tapDances }).label);
  return `${keys.join(" + ")} → ${actionWords(combo.output, ctx)}`;
}

function danceWords(td: TapDanceEntry, ctx: DescribeContext): string {
  const parts: string[] = [];
  if (td.on_tap) parts.push(`tap ${actionWords(td.on_tap, ctx)}`);
  if (td.on_hold) parts.push(`hold ${actionWords(td.on_hold, ctx)}`);
  if (td.on_double_tap) parts.push(`double tap ${actionWords(td.on_double_tap, ctx)}`);
  if (td.on_tap_hold) parts.push(`tap then hold ${actionWords(td.on_tap_hold, ctx)}`);
  return parts.length > 0 ? parts.join(", ") : "nothing";
}

const unusedCombo = (c: KeymapChange) => c.kind === "combo" && c.keys.length === 0 && c.output === 0;
const emptyDance = (c: KeymapChange) =>
  c.kind === "tap_dance" && !c.on_tap && !c.on_hold && !c.on_double_tap && !c.on_tap_hold;

/** One change: what was there, and what's there now. */
export function describeStep(step: KeymapStep, ctx: DescribeContext): string {
  const { before, after } = step;
  if (before.kind === "key" && after.kind === "key") {
    return `${keyName(before.row, before.col, before.keycode, ctx)} on ${ctx.layerName(before.layer)} → ${actionWords(after.keycode, ctx)}`;
  }
  if (after.kind === "combo" && before.kind === "combo") {
    if (unusedCombo(after)) return `Removed combo ${comboWords(before, ctx)}`;
    return `${unusedCombo(before) ? "New combo" : "Combo"} ${comboWords(after, ctx)}`;
  }
  if (after.kind === "tap_dance") {
    if (emptyDance(after)) return `Cleared tap dance ${after.index}`;
    return `Tap dance ${after.index}: ${danceWords(after, ctx)}`;
  }
  return "Keymap change";
}

/** One undoable step, in words. A step that changes several places uses its label. */
export function describeEntry(entry: KeymapEntry, ctx: DescribeContext): string {
  if (entry.change_count === 1 && entry.changes[0]) return describeStep(entry.changes[0], ctx);
  // A key and the tap dance it now uses read as the key's change.
  if (entry.change_count === 2 && !entry.label) {
    const key = entry.changes.find((s) => s.after.kind === "key");
    if (key) return describeStep(key, ctx);
  }
  return entry.label || `${entry.change_count} keymap changes`;
}

/** Where a change came from, for changes Studio didn't make. */
export function sourceWords(source: string): string {
  if (source === "fluxctl") return "fluxctl";
  if (source === "studio") return "another Studio window";
  return "another app";
}
