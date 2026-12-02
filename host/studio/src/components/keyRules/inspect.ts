/**
 * "Why does this key look like this?": ask `keys-renderer` over the bus and put its answer
 * into words.
 *
 * Request: `keys/inspect/request` `{ key, request_id }`. Answer: `keys/inspect/result` with
 * every rule that targets the key in the order they apply (base first, then by order setting,
 * specificity, modules before yours, priority), whether each matched and why not, what each
 * applied step changed; plus the resolved face and any active signal.
 */

import { v2Client } from "../../api/v2Client";
import type { RuleRow } from "./rules";
import { CORNER_NAMES, describeConditions, joinAnd, modWords, rowToParts, str } from "./rules";

export interface InspectStep {
  provider: string;
  rule?: number;
  priority?: number;
  mode?: string;
  matched?: boolean;
  skipped?: string;
  source?: string;
  name?: string;
  /** The key's base information (the keymap legend), folded before every other rule. */
  base?: boolean;
  /** One of the person's own rules (Custom Legends). */
  by_user?: boolean;
  order?: "auto" | "top" | "bottom";
  /** How many situational conditions it waits for (held modifiers or keys, app, …). */
  specificity?: number;
  /** Those conditions: "mods", "held", "fn", "app", "caps", "time", "idle", "bus". */
  conditions?: string[];
  mods?: number;
  when?: Record<string, unknown>;
  provider_when?: Record<string, unknown>;
  label?: string;
  icon?: string;
  /** Applied steps: parts it showed or changed, parts it took away (`corner_tr`…). */
  sets?: string[];
  removes?: string[];
  blanked?: boolean;
  started_over?: boolean;
}

export interface InspectResult {
  key: number;
  request_id?: string;
  layer?: number;
  mods?: number;
  /** "specificity" from renderers that fold by specificity (keys-renderer 3.0+). */
  fold?: string;
  steps: InspectStep[];
  face?: Record<string, unknown>;
  signal?: { until_ms?: number } | null;
}

type Bus = Pick<typeof v2Client, "getStatus" | "publishBus" | "pollBusEvents">;

/** Asks the renderer to explain one key. Rejects if nothing answers within `timeoutMs`. */
export async function inspectKey(key: number, timeoutMs = 3000, bus: Bus = v2Client): Promise<InspectResult> {
  const requestId = `studio-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let since = (await bus.getStatus()).latest_bus_seq ?? 0;
  await bus.publishBus("keys/inspect/request", { key, request_id: requestId });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const wait = Math.max(50, Math.min(1000, deadline - Date.now()));
    const res = await bus.pollBusEvents("keys/inspect/result", since, wait);
    for (const ev of res.events) {
      const p = ev.payload as InspectResult | null;
      if (p && p.request_id === requestId) return { ...p, steps: Array.isArray(p.steps) ? p.steps : [] };
    }
    since = Math.max(since, res.latest_seq ?? since);
  }
  throw new Error("The key renderer didn't answer. Is keys-renderer enabled and running?");
}

export interface ExplainContext {
  /** Retained `keys/providers/<id>` payloads by topic. */
  providers: Record<string, unknown>;
  /** The user's Key Rules rows (for naming "your rule 3"). */
  rows: RuleRow[];
  activeLayer: number;
}

export interface ExplainedStep {
  /** Unique within one answer: provider topic and rule position. */
  id: string;
  /** Who: "keymap", "Your rule 2 “Hide legends”". */
  who: string;
  /** What it does: "sets the face to “A”", "hides the legend". */
  what: string;
  /** Why it didn't apply, if it didn't. */
  skipped?: string;
  priority?: number;
  mode?: string;
  matched: boolean;
  /** `rules:<n>` when the step is one of the user's rows. */
  source?: string;
  /** 0-based row index when the step is one of the user's rows. */
  rowIndex?: number;
  /** Where it sits in the fold, in words: "base", "while Cmd is held, more specific", "always on top". */
  place?: string;
}

const MODULE_NAMES: Record<string, string> = {
  keymap: "Keymap legends",
  "keymap-bindings": "Binding markers (layer-tap, mod-tap)",
  shortcuts: "Shortcut hint",
  "keymap-caps": "Caps Lock badge",
  custom: "Custom Legends",
};

function providerName(topic: string): string {
  const id = topic.replace(/^keys\/providers\//, "");
  return MODULE_NAMES[id] ?? id;
}

/** Which of the user's things a `keys/providers/custom` step comes from. */
function customSource(step: InspectStep): { source?: string; row?: number } {
  if (step.source) {
    const m = /^rules:(\d+)$/.exec(step.source);
    return { source: step.source, row: m ? Number(m[1]) - 1 : undefined };
  }
  // Older keys-custom without `source`: the band layout (100 action, 101 key, 110 + row).
  const p = step.priority ?? 0;
  if (p === 100) return { source: "by_action" };
  if (p === 101) return { source: "by_key" };
  if (p > 110) return { source: `rules:${p - 110}`, row: p - 111 };
  return {};
}

function lookup(ctx: ExplainContext, step: InspectStep): Record<string, unknown> | undefined {
  const prov = ctx.providers[step.provider] as { rules?: unknown[] } | undefined;
  if (!prov || !Array.isArray(prov.rules) || typeof step.rule !== "number") return undefined;
  const r = prov.rules[step.rule - 1];
  return r && typeof r === "object" ? (r as Record<string, unknown>) : undefined;
}

function quote(v: unknown): string {
  return `“${String(v)}”`;
}

function cornerText(item: unknown): string {
  if (item === false) return "nothing";
  if (!item || typeof item !== "object") return quote(item);
  const o = item as Record<string, unknown>;
  if (o.dot !== undefined) return "a dot";
  if (o.icon) return `the ${o.icon} icon`;
  return quote(o.text ?? "");
}

/** What a renderer rule does to a face, in words. */
export function describeRendererRule(rule: Record<string, unknown> | undefined, mode: string | undefined): string {
  if (mode === "hide" || rule?.hide === "all") return "blanks the key";
  if (!rule) return mode === "replace" ? "sets the face" : "changes the face";
  if (mode === "badge")
    return `adds a dot in the ${CORNER_NAMES[(rule.corner as keyof typeof CORNER_NAMES) ?? "tr"] ?? "top-right"} corner`;
  const bits: string[] = [];
  if (rule.hide === "legend" || rule.hide === true) bits.push("hides the legend");
  const sets = (k: string) => rule[k] !== undefined && rule[k] !== false;
  const clears: string[] = [];
  for (const k of ["label", "shifted", "icon", "image", "color", "glow", "outline", "backdrop", "corners"]) {
    if (rule[k] === false) clears.push(k);
  }
  if (sets("label") && String(rule.label) !== "") bits.push(`shows ${quote(rule.label)}`);
  if (sets("icon")) bits.push(`shows the ${rule.icon} icon`);
  if (sets("image")) bits.push(`shows ${String(rule.image).split("/").pop()}`);
  if (sets("color")) bits.push(`colors it ${rule.color}`);
  if (sets("glow")) bits.push("glows");
  if (sets("outline")) bits.push("draws an outline");
  if (sets("backdrop")) bits.push("tints the backdrop");
  if (typeof rule.sub === "string" && rule.sub) bits.push(`puts ${quote(rule.sub)} top-right`);
  if (rule.corners && typeof rule.corners === "object") {
    for (const [slot, item] of Object.entries(rule.corners as Record<string, unknown>)) {
      const where = CORNER_NAMES[slot as keyof typeof CORNER_NAMES] ?? slot;
      bits.push(item === false ? `clears the ${where} corner` : `puts ${cornerText(item)} ${where}`);
    }
  }
  if (rule.cd !== undefined) bits.push("shows a cooldown");
  if (rule.charges !== undefined) bits.push("shows charges");
  if (clears.length > 0) bits.push(`removes the ${joinAnd(clears)}`);
  const verb = mode === "replace" ? "sets the face" : "changes the face";
  if (bits.length === 0) return verb;
  return mode === "replace" ? `sets the face: ${joinAnd(bits)}` : joinAnd(bits);
}

const SKIP_WORDS: Record<string, string> = {
  modifiers: "it only applies while certain modifiers are held",
  "provider condition": "its module's condition doesn't hold right now",
  layer: "it's for another layer",
  app: "the app in front doesn't match",
  profile: "the active profile doesn't match",
  fn: "it depends on Fn being held",
  held: "it depends on a key being held",
  caps: "it depends on Caps Lock",
  time: "it's outside its time range",
  idle: "the keyboard hasn't been idle long enough",
  host: "it depends on whether a computer is connected",
  condition: "its condition doesn't hold right now",
};

function skipWords(why: string, rule: Record<string, unknown> | undefined, ctx: ExplainContext): string {
  if (why.startsWith("bus ")) {
    return `${why.slice(4)} doesn't have the value it waits for (or has no value yet)`;
  }
  let base = SKIP_WORDS[why] ?? why;
  const when = rule?.when as Record<string, unknown> | undefined;
  if (why === "layer" && when?.layer !== undefined)
    base = `it's for layer ${when.layer}, and layer ${ctx.activeLayer} is active`;
  if (why === "modifiers" && typeof rule?.mods === "number")
    base = `it only applies while ${modNames(rule.mods)} ${rule.mods & (rule.mods - 1) ? "are" : "is"} held`;
  if (why === "app" && when?.app) base = `it's only for ${when.app}`;
  if (why === "time" && when?.time) base = `it's only between ${String(when.time).replace("-", " and ")}`;
  return base;
}

function modNames(mask: number): string {
  const n: string[] = [];
  if (mask & 1) n.push("Ctrl");
  if (mask & 2) n.push("Shift");
  if (mask & 4) n.push("Alt");
  if (mask & 8) n.push("Cmd");
  return n.join("+") || "no modifier";
}

/** Each step, highest precedence first (the order people read "why"). */
export function explainSteps(result: InspectResult, ctx: ExplainContext): ExplainedStep[] {
  const out: ExplainedStep[] = [];
  for (const step of result.steps) {
    const rule = lookup(ctx, step);
    const isCustom = step.provider === "keys/providers/custom";
    let who = providerName(step.provider);
    let rowIndex: number | undefined;
    let source = step.source;
    if (isCustom) {
      const cs = customSource(step);
      source = cs.source;
      if (cs.row !== undefined) {
        rowIndex = cs.row;
        const row = ctx.rows[cs.row];
        const name = str(step.name) || str(row?.name);
        who = `Your rule ${cs.row + 1}${name ? ` ${quote(name)}` : ""}`;
      } else if (cs.source?.startsWith("by_key")) {
        who = "This key's override";
      } else if (cs.source?.startsWith("by_action")) {
        who = "The override for this action";
      }
    }
    const matched = step.matched !== false && !step.skipped;
    // A user row says the same thing as the rule it became (if the provider isn't retained yet).
    const row = rowIndex !== undefined ? ctx.rows[rowIndex] : undefined;
    const what = describeRendererRule(rule ?? (row ? rowToParts(row).set : undefined), step.mode);
    let skipped: string | undefined;
    if (!matched) {
      skipped = skipWords(step.skipped ?? "condition", rule, ctx);
      if (row && (step.skipped === "condition" || !step.skipped)) {
        const conds = describeConditions(row);
        if (conds.length > 0) skipped = `it only applies ${joinAnd(conds)}`;
      }
    }
    out.push({
      id: `${step.provider}#${step.rule ?? out.length}`,
      who,
      what,
      skipped,
      priority: step.priority,
      mode: step.mode,
      matched,
      source,
      rowIndex,
      place: placeWords(step),
    });
  }
  return out.reverse();
}

/** The situational conditions a step waits for, in words ("while Cmd is held", "in figma"). */
export function conditionWords(step: InspectStep): string[] {
  const when = (k: string) => step.when?.[k] ?? step.provider_when?.[k];
  const out: string[] = [];
  for (const c of step.conditions ?? []) {
    let w: string;
    switch (c) {
      case "mods":
        w =
          typeof step.mods === "number"
            ? step.mods === 0
              ? "while no modifier is held"
              : `while ${modWords(step.mods)} is held`
            : "while certain modifiers are held";
        break;
      case "app":
        w = when("app") ? `in ${String(when("app"))}` : "in certain apps";
        break;
      case "held":
        w =
          when("held") === true
            ? "while the key is held"
            : when("held") === false
              ? "while the key isn't held"
              : `while ${String(when("held"))} is held`;
        break;
      case "fn":
        w = "while Fn is held";
        break;
      case "caps":
        w = when("caps") === true ? "while Caps Lock is on" : "while Caps Lock is off";
        break;
      case "time":
        w = when("time") ? `between ${String(when("time")).replace("-", " and ")}` : "at certain times";
        break;
      case "idle":
        w = "after the keyboard is idle";
        break;
      case "bus":
        w = "while a bus value matches";
        break;
      default:
        w = `while ${c}`;
    }
    if (!out.includes(w)) out.push(w);
  }
  return out;
}

/** Where a step sits in the fold: "base", "always on top", or its conditions. */
function placeWords(step: InspectStep): string | undefined {
  if (step.specificity === undefined && !step.base) return undefined; // an older renderer
  if (step.base) return "base";
  const bits = conditionWords(step);
  if (step.order === "top") bits.push("always on top");
  else if (step.order === "bottom") bits.push("always underneath");
  if (bits.length === 0) return step.by_user ? "yours, for every moment" : "for every moment";
  return bits.join(", ");
}

const PART_WORDS: Record<string, string> = { shifted: "shifted symbol", color: "legend color" };
function partWords(p: string): string {
  if (p.startsWith("corner_")) return `${CORNER_NAMES[p.slice(7) as keyof typeof CORNER_NAMES] ?? p} corner`;
  return PART_WORDS[p] ?? p.replace(/_/g, " ");
}

/** Who a step is, in the fold sentence ("Your rule 1 “Clean”", "Shortcut hint “Copy”"). */
function foldWho(step: InspectStep, explained: ExplainedStep): string {
  if (step.provider === "keys/providers/custom") return explained.who;
  const label = step.label ? ` ${quote(step.label)}` : "";
  const id = step.provider.replace(/^keys\/providers\//, "");
  if (id === "keymap-bindings" || id === "keymap-caps") return explained.who;
  return `${explained.who}${label}`;
}

/** What an applied step did ("hid the label", "shows “Copy”"), from the renderer's own diff. */
function foldWhat(step: InspectStep, named: boolean, onTop: boolean, plural: boolean): string {
  if (step.blanked) return "blanked the key";
  const shows = plural ? "show" : "shows";
  const adds = plural ? "add" : "adds";
  const sets = (step.sets ?? []).filter((p) => p !== "shift_case");
  const removes = (step.removes ?? []).filter((p) => p !== "shift_case");
  const bits: string[] = [];
  if (step.started_over) bits.push("replaced the face");
  const showsLegend = sets.includes("label") || sets.includes("icon");
  if (sets.includes("label") && step.label) bits.unshift(named ? shows : `${shows} ${quote(step.label)}`);
  else if (sets.includes("icon") && step.icon) bits.unshift(`${shows} the ${step.icon} icon`);
  if (onTop && bits[0]?.startsWith(shows)) bits[0] += " on top";
  const rest = sets.filter(
    (p) => !(p === "label" && step.label) && !(p === "icon" && showsLegend) && !(p === "color" && showsLegend),
  );
  if (rest.length > 0) bits.push(`${adds} the ${joinAnd(rest.map(partWords))}`);
  const legend = ["label", "icon", "image", "shifted"];
  const hidden = removes.filter((p) => legend.includes(p));
  const removed = removes.filter((p) => !legend.includes(p));
  if (hidden.length > 0) bits.push(`hid the ${joinAnd(hidden.map(partWords))}`);
  if (removed.length > 0) bits.push(`removed the ${joinAnd(removed.map(partWords))}`);
  return bits.length > 0 ? joinAnd(bits) : "changed nothing you can see";
}

/**
 * The fold in one sentence, in the order it applies: "Base: “c” · Your rule 1 “hide letters on
 * layer 0” hid the label · Shortcut hint “Copy” (while Cmd is held, more specific) shows on top".
 * `undefined` for renderers from before the specificity model.
 */
export function describeFold(result: InspectResult, ctx: ExplainContext): string | undefined {
  if (result.fold !== "specificity") return undefined;
  const explained = explainSteps(result, ctx).reverse();
  const applied = result.steps
    .map((step, i) => ({ step, ex: explained[i] }))
    .filter(({ step }) => step.matched !== false && !step.skipped);
  if (applied.length === 0) return undefined;
  let lastVisible = -1;
  applied.forEach(({ step }, i) => {
    if (step.sets || step.blanked) lastVisible = i;
  });
  let below = -1;
  return applied
    .map(({ step, ex }, i) => {
      if (step.base) {
        const shows = step.label ? quote(step.label) : step.icon ? `the ${step.icon} icon` : "nothing";
        return `Base: ${shows}`;
      }
      const spec = step.specificity ?? 0;
      const more = below >= 0 && spec > below;
      below = Math.max(below, spec);
      const who = foldWho(step, ex);
      const why = conditionWords(step);
      if (step.order === "top") why.push("always on top");
      else if (step.order === "bottom") why.push("always underneath");
      else if (more) why.push("more specific");
      const named = !!step.label && who.includes(quote(step.label));
      const what = foldWhat(step, named, i === lastVisible, who.startsWith("Binding markers"));
      return why.length > 0 ? `${who} (${why.join(", ")}) ${what}` : `${who} ${what}`;
    })
    .join(" · ");
}

/** The resolved face in one sentence ("Shows “A”, with “L2” top-right and a glow."). */
export function describeFace(face: Record<string, unknown> | undefined): string {
  if (!face || Object.keys(face).length === 0) return "Nothing is drawn on this key.";
  if (face.blank) return "The key is blank.";
  const bits: string[] = [];
  if (face.label) bits.push(`shows ${quote(face.label)}`);
  if (face.icon) bits.push(`shows the ${face.icon} icon`);
  if (face.image) bits.push(`shows ${String(face.image).split("/").pop()}`);
  if (!face.label && !face.icon && !face.image) bits.push("has no legend");
  if (face.corners && typeof face.corners === "object") {
    for (const [slot, item] of Object.entries(face.corners as Record<string, unknown>)) {
      bits.push(`${cornerText(item)} ${CORNER_NAMES[slot as keyof typeof CORNER_NAMES] ?? slot}`);
    }
  }
  if (face.glow) bits.push("a glow");
  if (face.outline) bits.push("an outline");
  if (face.backdrop) bits.push("a backdrop");
  const s = joinAnd(bits);
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}

/** Sends a 3 s pulsing outline to these keys, to find them on the keyboard. */
export async function testPulse(keys: number[], bus: Pick<typeof v2Client, "publishBus"> = v2Client): Promise<void> {
  await bus.publishBus("keys/signal", {
    id: "studio-test-pulse",
    keys,
    set: { outline: { pulse: true } },
    duration_ms: 3000,
  });
}
