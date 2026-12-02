/**
 * "How should this key trigger the action?": the plan for binding an action (a module action, a
 * shortcut, any keycode) to the selected key, keeping what the key does now wherever QMK can.
 *
 * - `instead`: the key does the action and nothing else (a plain key write).
 * - `hold`: tapping still does what the key does now, holding does the action (a tap dance).
 * - `double_tap`: one tap still does what the key does now, two quick taps do the action.
 * - `combo`: the key and the other keys picked, pressed together, do the action; each key keeps
 *   working on its own.
 *
 * A plan says what will be written (as one undoable step), what the key will do afterwards, what
 * it stops doing, and why it can't be done when it can't. Nothing here writes anything.
 */
import type { ComboEntry, KeymapChange } from "../../api/keymapApi";
import {
  EMPTY_TAP_DANCE,
  encodeTapDance,
  isLayerTap,
  KC_NO,
  KC_TRNS,
  layerOpOf,
  modifierKeycodeForMask,
  modsWords,
  QK_MOMENTARY,
  type TapDanceEntry,
  tapDanceIndex,
} from "../../api/vialProtocol";
import { comboProblem } from "./ComboEditor";
import { actionWords, comboWords, type DescribeContext } from "./describeKeymap";
import { chooseTapDanceSlot, DEFAULT_TAPPING_TERM_MS, type HoldChoice, splitTapHold } from "./tapHold";

export type BindTrigger = "instead" | "hold" | "double_tap" | "combo";

/** The key the action is being bound to, on the layer being edited. */
export interface BindKey {
  layer: number;
  row: number;
  col: number;
  /** Its keycode on this layer (may be transparent). */
  keycode: number;
  /** What it does here: `keycode`, or what a transparent key falls through to. */
  effective: number;
  /** What people call it, e.g. "Esc" or "Key 40". */
  name: string;
}

/** Another key pressed together with `BindKey` in a combo. */
export interface ComboPartner {
  keyIndex: number;
  /** What it does on the layer being edited (transparent resolved). */
  keycode: number;
  name: string;
}

export interface BindInput {
  trigger: BindTrigger;
  action: number;
  key: BindKey;
  /** Only for `combo`, in the order they were picked. */
  partners: ComboPartner[];
  keymaps: number[][][];
  tapDances: TapDanceEntry[];
  combos: ComboEntry[];
  /** The layer the keyboard falls back to; reaching it needs no key. */
  baseLayer: number;
  defaultTermMs?: number;
  ctx: DescribeContext;
}

export interface BindPlan {
  /** Written as one undoable step. Empty when `problem` is set. */
  changes: KeymapChange[];
  /** History label for steps that write more than one place. */
  label?: string;
  /** What it does now, in words. */
  before: string;
  /** What it will do afterwards, in the same words the editor shows for keys and combos. */
  after: string;
  /** What stops working, to be read before confirming. */
  warnings: string[];
  /** Layers nothing else reaches that this binding would leave unreachable (warned about too). */
  strandedLayers: number[];
  /** Worth knowing, nothing lost. */
  notes: string[];
  /** Why it can't be bound this way (or is already bound this way); null when it can. */
  problem: string | null;
}

/** Layers a keycode turns on. A tap only blips a hold-only layer key, so it reaches nothing then. */
function layersReached(kc: number, tapDances: TapDanceEntry[], as: "key" | "tap" | "hold"): number[] {
  const td = tapDanceIndex(kc);
  if (td != null) {
    const e = tapDances[td];
    if (as !== "key" || !e) return [];
    return [
      ...layersReached(e.on_tap, tapDances, "tap"),
      ...layersReached(e.on_double_tap, tapDances, "tap"),
      ...layersReached(e.on_hold, tapDances, "hold"),
      ...layersReached(e.on_tap_hold, tapDances, "hold"),
    ];
  }
  if (isLayerTap(kc)) return as === "tap" ? [] : [(kc >> 8) & 0x0f];
  // LM(layer, mods): 0x5000..0x51FF
  if (kc >= 0x5000 && kc <= 0x51ff) return as === "tap" ? [] : [(kc >> 5) & 0x0f];
  const op = layerOpOf(kc);
  if (op) return as === "tap" && op.base === QK_MOMENTARY ? [] : [op.layer];
  return [];
}

/** How many other places (keys on any layer, combos) turn on `layer`. */
function otherWaysTo(
  layer: number,
  keymaps: number[][][],
  tapDances: TapDanceEntry[],
  combos: ComboEntry[],
  here: { layer: number; row: number; col: number },
): number {
  let n = 0;
  for (const [l, rows] of keymaps.entries()) {
    for (const [r, cols] of rows.entries()) {
      for (const [c, kc] of cols.entries()) {
        if (l === here.layer && r === here.row && c === here.col) continue;
        if (layersReached(kc, tapDances, "key").includes(layer)) n++;
      }
    }
  }
  for (const combo of combos) {
    if (combo.keys.length > 0 && layersReached(combo.output, tapDances, "key").includes(layer)) n++;
  }
  return n;
}

/** Layers only this key reaches today that it won't reach afterwards. */
function strandedLayers(
  input: BindInput,
  newKeycode: number,
  newTapDances: TapDanceEntry[],
  newCombos: ComboEntry[],
): number[] {
  const { key } = input;
  const before = new Set(layersReached(key.keycode, input.tapDances, "key"));
  const after = new Set(layersReached(newKeycode, newTapDances, "key"));
  return [...before].filter(
    (layer) =>
      !after.has(layer) &&
      layer !== input.baseLayer &&
      otherWaysTo(layer, input.keymaps, newTapDances, newCombos, key) === 0,
  );
}

const strandedWords = (layers: number[], input: BindInput) =>
  layers.map(
    (layer) =>
      `${input.key.name} is the only key that turns on L${layer} · ${input.ctx.layerName(layer)}. Afterwards nothing on the keyboard can reach that layer.`,
  );

function holdDoes(hold: HoldChoice, ctx: DescribeContext): string {
  if (hold.kind === "mods") return modsWords(hold.mods);
  if (hold.kind === "keycode") return actionWords(hold.keycode, ctx);
  return "nothing";
}

function beforeWords(key: BindKey, ctx: DescribeContext): string {
  if (key.keycode === KC_TRNS && key.effective !== KC_TRNS) {
    return `${actionWords(key.effective, ctx)} (from the layer below)`;
  }
  return actionWords(key.keycode, ctx);
}

const blocked = (before: string, problem: string, warnings: string[] = []): BindPlan => ({
  changes: [],
  before,
  after: before,
  warnings,
  strandedLayers: [],
  notes: [],
  problem,
});

function planInstead(input: BindInput): BindPlan {
  const { key, action, ctx } = input;
  const before = beforeWords(key, ctx);
  const what = actionWords(action, ctx);
  if (key.keycode === action) return blocked(before, `${key.name} already does ${what}.`);
  const stranded = strandedLayers(input, action, input.tapDances, input.combos);
  return {
    changes: [{ kind: "key", layer: key.layer, row: key.row, col: key.col, keycode: action }],
    label: `${key.name} on ${ctx.layerName(key.layer)} → ${what}`,
    before,
    after: what,
    warnings: strandedWords(stranded, input),
    strandedLayers: stranded,
    notes: [],
    problem: null,
  };
}

function planDance(input: BindInput, field: "on_hold" | "on_double_tap"): BindPlan {
  const { key, action, ctx, tapDances, keymaps } = input;
  const before = beforeWords(key, ctx);
  const what = actionWords(action, ctx);
  const holding = field === "on_hold";
  if (tapDances.length === 0) {
    return blocked(before, "This keyboard's firmware has no tap dances, so a key can't do two things.");
  }
  if (key.effective === KC_NO) {
    return blocked(before, `${key.name} does nothing now. Choose "Instead" to make it do ${what}.`);
  }
  const warnings: string[] = [];
  const notes: string[] = [];

  // What the key does now, as tap-dance parts.
  const src = key.effective;
  const own = tapDanceIndex(src);
  let base: TapDanceEntry;
  let alreadyWaits: boolean;
  if (own != null) {
    base = { ...(tapDances[own] ?? EMPTY_TAP_DANCE) };
    alreadyWaits = true;
  } else {
    const parts = splitTapHold(src, tapDances);
    base = { ...EMPTY_TAP_DANCE, on_tap: parts.tap };
    alreadyWaits = parts.source.kind !== "plain";
    if (parts.hold.kind !== "none") {
      const holdKc =
        parts.hold.kind === "mods"
          ? modifierKeycodeForMask(parts.hold.mods)
          : parts.hold.kind === "keycode"
            ? parts.hold.keycode
            : null;
      if (holding) {
        warnings.push(`Holding ${key.name} no longer does ${holdDoes(parts.hold, ctx)}.`);
      } else if (holdKc == null) {
        warnings.push(
          `Holding ${key.name} no longer does ${holdDoes(parts.hold, ctx)}: a tap dance can hold only one modifier.`,
        );
      } else {
        base.on_hold = holdKc;
      }
    }
  }

  const slot = chooseTapDanceSlot(src, tapDances, keymaps, key);
  if (own != null && slot?.reused && base[field] === action) {
    return blocked(before, `${key.name} already does ${what} when ${holding ? "held" : "double-tapped"}.`);
  }
  if (!slot) {
    return blocked(
      before,
      `All ${tapDances.length} tap dances are in use. Free one in the Tap Dance tab, or choose another way.`,
      warnings,
    );
  }
  if (own != null && !slot.reused) {
    notes.push(`Other keys share tap dance ${own}, so ${key.name} gets its own copy and they stay as they are.`);
  }
  const prior = base[field];
  if (prior && prior !== action) {
    warnings.push(`${holding ? "Holding" : "Double-tapping"} ${key.name} no longer does ${actionWords(prior, ctx)}.`);
  }

  const term = base.tapping_term_ms || input.defaultTermMs || DEFAULT_TAPPING_TERM_MS;
  const entry: TapDanceEntry = { ...base, [field]: action, tapping_term_ms: term };
  const newKeycode = encodeTapDance(slot.index);
  const newTapDances = [...tapDances];
  newTapDances[slot.index] = entry;
  if (!alreadyWaits) {
    notes.push(
      holding
        ? `A tap now waits a moment (up to ${term} ms) to tell a tap from a hold.`
        : `A single tap now waits a moment (up to ${term} ms) for a second tap.`,
    );
  }
  const stranded = strandedLayers(input, newKeycode, newTapDances, input.combos);
  warnings.push(...strandedWords(stranded, input));

  return {
    changes: [
      { kind: "tap_dance", index: slot.index, ...entry },
      { kind: "key", layer: key.layer, row: key.row, col: key.col, keycode: newKeycode },
    ],
    label: `${holding ? "Hold" : "Double-tap"} ${key.name} on ${ctx.layerName(key.layer)} → ${what}`,
    before,
    after: actionWords(newKeycode, { ...ctx, tapDances: newTapDances }),
    warnings,
    strandedLayers: stranded,
    notes,
    problem: null,
  };
}

const inUse = (c: ComboEntry) => c.keys.length > 0 || c.output !== 0;
const sameKeys = (a: number[], b: number[]) =>
  a.length === b.length && [...a].sort((x, y) => x - y).every((k, i) => k === [...b].sort((x, y) => x - y)[i]);

function planCombo(input: BindInput): BindPlan {
  const { key, action, ctx, combos, partners } = input;
  const before = beforeWords(key, ctx);
  const what = actionWords(action, ctx);
  if (combos.length === 0) return blocked(before, "This keyboard's firmware has no combos.");
  const unusable = (kc: number) => kc === KC_NO || kc === KC_TRNS;
  if (unusable(key.effective)) {
    return blocked(before, `${key.name} does nothing on this layer, so it can't be part of a combo.`);
  }
  if (partners.length === 0) {
    return blocked(before, `Click the other key or keys on the keyboard to press together with ${key.name}.`);
  }
  for (const p of partners) {
    if (unusable(p.keycode)) {
      return blocked(before, `${p.name} does nothing on this layer, so it can't be part of a combo.`);
    }
  }
  const members = [{ keycode: key.effective, name: key.name }, ...partners];
  for (let i = 0; i < members.length; i++) {
    const twin = members.slice(i + 1).find((m) => m.keycode === members[i].keycode);
    if (twin) {
      return blocked(
        before,
        `${members[i].name} and ${twin.name} do the same thing (${actionWords(twin.keycode, ctx)}), so a combo can't tell them apart.`,
      );
    }
  }
  const keys = members.map((m) => m.keycode);
  const shape = comboProblem(keys, action);
  if (shape) return blocked(before, shape);
  const existing = combos.find((c) => inUse(c) && sameKeys(c.keys, keys));
  if (existing) {
    const words = comboWords(existing, ctx);
    return blocked(
      before,
      existing.output === action
        ? `${words} is already a combo.`
        : `${words} is already a combo. Change or remove it under Combos first.`,
    );
  }
  const free = combos.find((c) => !inUse(c));
  if (!free) return blocked(before, `All ${combos.length} combos are in use. Remove one under Combos first.`);
  const combo: ComboEntry = { index: free.index, keys, output: action };
  return {
    changes: [{ kind: "combo", ...combo }],
    before,
    after: comboWords(combo, ctx),
    warnings: [],
    strandedLayers: [],
    notes: [
      `${members.map((m) => m.name).join(" and ")} keep working on their own; pressed together they do ${what}. This works on every layer where they keep these bindings.`,
    ],
    problem: null,
  };
}

export function planBind(input: BindInput): BindPlan {
  switch (input.trigger) {
    case "instead":
      return planInstead(input);
    case "hold":
      return planDance(input, "on_hold");
    case "double_tap":
      return planDance(input, "on_double_tap");
    case "combo":
      return planCombo(input);
  }
}
