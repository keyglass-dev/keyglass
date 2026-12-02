/**
 * The firmware's tap-dance entries: what each one does on tap, hold, double tap and tap-then-hold,
 * its tapping term, and which keys use it. Each action uses the same picker as the keymap.
 */
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  type ActionSlotInfo,
  decodeQmkKeycode,
  encodeTapDance,
  type TapDanceEntry,
  tapDanceIndex,
} from "../../api/vialProtocol";
import { ActionPicker } from "./ActionPicker";
import { DEFAULT_TAPPING_TERM_MS, isEmptyTapDance, tapDanceUses } from "./tapHold";

/** The keyboard's tap dances as last read (see `useKeymap`). */
export interface TapDancesState {
  status: "idle" | "loading" | "ready" | "error";
  entries: TapDanceEntry[];
  error?: string;
}

/** A tap dance to save in the same undoable step as the key that uses it. */
export interface TapDanceWrite {
  index: number;
  entry: TapDanceEntry;
}

type ActionField = "on_tap" | "on_hold" | "on_double_tap" | "on_tap_hold";

const FIELDS: Array<{ field: ActionField; label: string; help: string }> = [
  { field: "on_tap", label: "Tap", help: "One quick press." },
  { field: "on_hold", label: "Hold", help: "Pressed longer than the tapping term." },
  { field: "on_double_tap", label: "Double tap", help: "Two quick presses." },
  { field: "on_tap_hold", label: "Tap then hold", help: "A quick press, then press and hold." },
];

export interface TapDanceEditorProps {
  tapDances: TapDancesState;
  currentKeycode: number;
  /** Name of the key being edited, e.g. "Key 33". */
  keyName: string;
  keymaps: number[][][];
  actionsBySlot: Record<number, ActionSlotInfo>;
  layerCount: number;
  layerName: (layer: number) => string;
  defaultTermMs?: number;
  /** Entry to show first (e.g. the selected key's own tap dance). */
  focusIndex?: number | null;
  /** Saves one entry; the keymap owner reports how it went. */
  onSave: (index: number, entry: TapDanceEntry) => Promise<unknown>;
  /** Puts a keycode on the key being edited, with `withDance` saved in the same step. */
  onAssign: (kc: number, label?: string, withDance?: TapDanceWrite) => Promise<void>;
  onReload: () => void;
}

export const TapDanceEditor: React.FC<TapDanceEditorProps> = ({
  tapDances,
  currentKeycode,
  keyName,
  keymaps,
  actionsBySlot,
  layerCount,
  layerName,
  defaultTermMs,
  focusIndex,
  onSave,
  onAssign,
  onReload,
}) => {
  const entries = tapDances.entries;
  const ownIndex = tapDanceIndex(currentKeycode);
  const [selected, setSelected] = useState<number | null>(focusIndex ?? ownIndex);
  const [draft, setDraft] = useState<TapDanceEntry | null>(null);
  const [editing, setEditing] = useState<ActionField | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (focusIndex != null) setSelected(focusIndex);
    else if (ownIndex != null) setSelected(ownIndex);
  }, [focusIndex, ownIndex]);

  const saved = selected != null ? entries[selected] : undefined;
  useEffect(() => {
    if (!saved) {
      setDraft(null);
      return;
    }
    setDraft({
      ...saved,
      tapping_term_ms: saved.tapping_term_ms || defaultTermMs || DEFAULT_TAPPING_TERM_MS,
    });
    setEditing(null);
    setNote(null);
  }, [saved, defaultTermMs]);

  const listed = useMemo(
    () =>
      entries.map((e, i) => ({ e, i })).filter(({ e, i }) => !isEmptyTapDance(e) || i === selected || i === ownIndex),
    [entries, selected, ownIndex],
  );
  const firstFree = entries.findIndex((e, i) => isEmptyTapDance(e) && tapDanceUses(keymaps, i) === 0);

  const label = (kc: number) => (kc ? decodeQmkKeycode(kc, actionsBySlot).label : "—");
  const dirty = Boolean(draft && saved && JSON.stringify(draft) !== JSON.stringify(saved));

  const save = async (): Promise<boolean> => {
    if (selected == null || !draft) return false;
    if (draft.tapping_term_ms <= 0) {
      setNote("Set a tapping term above 0 ms.");
      return false;
    }
    setNote(null);
    setBusy(true);
    try {
      await onSave(selected, draft);
      return true;
    } catch {
      return false;
    } finally {
      setBusy(false);
    }
  };

  const assign = async () => {
    if (selected == null || !draft) return;
    if (dirty && draft.tapping_term_ms <= 0) {
      setNote("Set a tapping term above 0 ms.");
      return;
    }
    setBusy(true);
    try {
      await onAssign(
        encodeTapDance(selected),
        `TD(${selected})`,
        dirty ? { index: selected, entry: draft } : undefined,
      );
    } catch {
      // The keymap owner already said what went wrong.
    } finally {
      setBusy(false);
    }
  };

  if (tapDances.status === "loading" || tapDances.status === "idle") {
    return <div className="kg-muted">Reading tap dances from the keyboard…</div>;
  }
  if (tapDances.status === "error") {
    return (
      <div className="kg-muted">
        Couldn't read tap dances: {tapDances.error}{" "}
        <button type="button" className="kg-btn-ghost" onClick={onReload}>
          Try again
        </button>
      </div>
    );
  }
  if (entries.length === 0) {
    return <div className="kg-muted">This keyboard's firmware has no tap dances.</div>;
  }

  return (
    <div className="kg-tapdance" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="kg-muted">
        A tap dance does different things on a tap, a hold, a double tap and a tap-then-hold. Any action works for each,
        including shortcuts, layer toggles and module actions.
      </div>
      <fieldset className="kg-chip-grid" aria-label="Tap dances">
        {listed.map(({ e, i }) => {
          const uses = tapDanceUses(keymaps, i);
          return (
            <button
              key={i}
              type="button"
              className={`kg-kc-chip kg-kc-wide ${selected === i ? "is-selected" : ""}`}
              aria-pressed={selected === i}
              onClick={() => setSelected(i)}
            >
              <span>
                TD {i}
                {ownIndex === i ? ` · ${keyName}` : ""}
              </span>
              <small className="kg-muted">
                {isEmptyTapDance(e) ? "Empty" : `Tap ${label(e.on_tap)} · Hold ${label(e.on_hold)}`} ·{" "}
                {uses === 0 ? "unused" : `${uses} key${uses === 1 ? "" : "s"}`}
              </small>
            </button>
          );
        })}
        {firstFree >= 0 && (
          <button type="button" className="kg-btn-ghost" onClick={() => setSelected(firstFree)}>
            + New tap dance
          </button>
        )}
      </fieldset>

      {selected != null && draft && (
        <section className="kg-calm-card" aria-label={`Tap dance ${selected}`} style={{ padding: "12px 14px" }}>
          <div className="kg-row-title" style={{ marginBottom: 8 }}>
            Tap dance {selected}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {FIELDS.map(({ field, label: fl, help }) => {
              const kc = draft[field];
              const dec = kc ? decodeQmkKeycode(kc, actionsBySlot) : null;
              return (
                <div key={field} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <span style={{ width: 100, fontSize: 12, fontWeight: 600 }}>{fl}</span>
                    <span className="kg-kc-chip" style={{ cursor: "default" }}>
                      {dec ? (dec.detail ?? dec.label) : "Nothing"}
                    </span>
                    <button
                      type="button"
                      className="kg-btn-ghost"
                      aria-expanded={editing === field}
                      onClick={() => setEditing(editing === field ? null : field)}
                    >
                      {editing === field ? "Done" : `Change ${fl.toLowerCase()}`}
                    </button>
                    {kc !== 0 && (
                      <button type="button" className="kg-btn-ghost" onClick={() => setDraft({ ...draft, [field]: 0 })}>
                        Clear
                      </button>
                    )}
                    <span className="kg-muted">{help}</span>
                  </div>
                  {editing === field && (
                    <ActionPicker
                      label={`${fl} action`}
                      value={kc}
                      onPick={(code) => setDraft({ ...draft, [field]: code })}
                      actionsBySlot={actionsBySlot}
                      layerCount={layerCount}
                      layerName={layerName}
                      categories={["key", "shortcut", "layer", "action"]}
                    />
                  )}
                </div>
              );
            })}
            <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12 }}>
              <span style={{ width: 100, fontWeight: 600 }}>Tapping term</span>
              <input
                type="number"
                min={1}
                max={5000}
                aria-label="Tap dance tapping term"
                value={draft.tapping_term_ms}
                onChange={(e) => setDraft({ ...draft, tapping_term_ms: Math.max(0, Number(e.target.value) || 0) })}
                style={{ width: 80 }}
              />
              <span className="kg-muted">
                ms — how long it waits for another tap, and how long a press must be to count as a hold.
              </span>
            </label>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" className="kg-btn-primary" disabled={busy || !dirty} onClick={() => void save()}>
              Save tap dance
            </button>
            <button
              type="button"
              className="kg-btn-ghost"
              disabled={busy || (currentKeycode === encodeTapDance(selected) && !dirty)}
              onClick={() => void assign()}
            >
              {currentKeycode === encodeTapDance(selected) ? `${keyName} uses this` : `Put on ${keyName}`}
            </button>
            {note && <span className="kg-muted">{note}</span>}
          </div>
        </section>
      )}
    </div>
  );
};
