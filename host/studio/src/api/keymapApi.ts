/**
 * The daemon's keymap API (`/v2/keymap*`): the one place keys, tap dances and combos change.
 *
 * Every change is written to the keyboard, confirmed by readback and recorded in the daemon's
 * history, so it can be undone from Studio, fluxctl or any other client. The values a result
 * carries are what the keyboard read back, never what was asked for.
 */
import { v2Call } from "./v2Client";
import type { TapDanceEntry } from "./vialProtocol";

/** Retained `{revision, history, last}`, published after every edit, undo and redo. */
export const KEYMAP_TOPIC = "host/keymap/edits";

export type KeyChange = { kind: "key"; layer: number; row: number; col: number; keycode: number };
export type TapDanceChange = { kind: "tap_dance"; index: number } & TapDanceEntry;
export type ComboChange = { kind: "combo"; index: number; keys: number[]; output: number };
/** One value on the keyboard, with where it lives. */
export type KeymapChange = KeyChange | TapDanceChange | ComboChange;

/** "Press `keys` together → `output`"; no keys and output 0 is an unused combo. */
export interface ComboEntry {
  index: number;
  keys: number[];
  output: number;
}

export interface KeymapStep {
  before: KeymapChange;
  after: KeymapChange;
}

export interface KeymapEntry {
  id: number;
  label: string | null;
  /** `studio`, `fluxctl` or `api`. */
  source: string;
  at_ms: number;
  change_count: number;
  /** Summaries carry at most 50; `change_count` has the total. */
  changes: KeymapStep[];
}

export interface KeymapHistory {
  revision: number;
  can_undo: boolean;
  can_redo: boolean;
  undo: KeymapEntry | null;
  redo: KeymapEntry | null;
  undo_depth: number;
  redo_depth: number;
  max_entries: number;
}

export interface KeymapSnapshot {
  revision: number;
  layer_count: number;
  rows: number;
  cols: number;
  layers: number[][][];
  tap_dances: Array<TapDanceEntry & { index: number }>;
  combos: ComboEntry[];
  history: KeymapHistory;
}

export interface KeymapResult {
  ok: boolean;
  revision: number;
  /** The step recorded; null when the keyboard already held every value. */
  entry: KeymapEntry | null;
  /** What the keyboard holds now at each place written. */
  changes: KeymapChange[];
  history: KeymapHistory;
}

/** What `host/keymap/edits` carries. `last.changes` is null for very large operations. */
export interface KeymapEvent {
  revision: number;
  history: KeymapHistory;
  last: {
    op: "edit" | "undo" | "redo";
    entry_id: number | null;
    changes: KeymapChange[] | null;
    change_count: number;
  } | null;
}

export interface StepOptions {
  /** Only undo/redo this entry; the daemon refuses when another change is now the latest. */
  expect?: number;
  /** Write values back even over keys changed outside the history since. */
  force?: boolean;
}

export const keymapApi = {
  get: () => v2Call<KeymapSnapshot>("GET", "/v2/keymap"),
  history: () =>
    v2Call<KeymapHistory & { entries: Array<KeymapEntry & { applied: boolean }> }>("GET", "/v2/keymap/history"),
  edit: (changes: KeymapChange[], label?: string) =>
    v2Call<KeymapResult>("POST", "/v2/keymap/edit", { changes, label, source: "studio" }),
  undo: (opts: StepOptions = {}) => v2Call<KeymapResult>("POST", "/v2/keymap/undo", opts),
  redo: (opts: StepOptions = {}) => v2Call<KeymapResult>("POST", "/v2/keymap/redo", opts),
};

/** The words of whatever a daemon call rejected with (an `Error`, or a desktop-shell error object). */
export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}
