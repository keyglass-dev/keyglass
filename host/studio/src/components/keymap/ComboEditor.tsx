/**
 * Combos: "press these keys together → do this". The keys are picked on the keyboard above (each
 * key's binding is what the firmware matches), and "do this" uses the same picker as a key's
 * binding, module actions included.
 */
import type React from "react";
import { useState } from "react";
import type { ComboEntry } from "../../api/keymapApi";
import { type ActionSlotInfo, decodeQmkKeycode, hexKeycode, KC_NO, KC_TRNS } from "../../api/vialProtocol";
import { ActionPicker } from "./ActionPicker";
import { actionWords, comboWords, type DescribeContext } from "./describeKeymap";

/** Why a combo can't be saved as it is, or null when it can. Mirrors the daemon's checks. */
export function comboProblem(keys: number[], output: number): string | null {
  if (keys.length < 2) return "Pick at least 2 keys to press together.";
  if (keys.length > 4) return "A combo has at most 4 keys.";
  if (new Set(keys).size !== keys.length) return "Each key can be in a combo once.";
  if (output === KC_NO) return "Choose what the combo does.";
  return null;
}

const inUse = (c: ComboEntry) => c.keys.length > 0 || c.output !== 0;

export interface ComboEditorProps {
  combos: ComboEntry[];
  /** The key selected on the keyboard above: its name and the binding a combo would match. */
  selected: { name: string; keycode: number } | null;
  actionsBySlot: Record<number, ActionSlotInfo>;
  describe: DescribeContext;
  layerCount: number;
  layerName: (layer: number) => string;
  busy: boolean;
  /** Saves one combo (no keys and output 0 removes it); the keymap owner reports how it went. */
  onSave: (combo: ComboEntry) => Promise<unknown>;
}

export const ComboEditor: React.FC<ComboEditorProps> = ({
  combos,
  selected,
  actionsBySlot,
  describe,
  layerCount,
  layerName,
  busy,
  onSave,
}) => {
  const [draft, setDraft] = useState<ComboEntry | null>(null);
  const used = combos.filter(inUse);
  const free = combos.find((c) => !inUse(c));

  const keyLabel = (kc: number) => decodeQmkKeycode(kc, actionsBySlot, { tapDances: describe.tapDances }).label;
  const problem = draft ? comboProblem(draft.keys, draft.output) : null;
  const canAdd =
    draft != null &&
    selected != null &&
    selected.keycode !== KC_NO &&
    selected.keycode !== KC_TRNS &&
    !draft.keys.includes(selected.keycode) &&
    draft.keys.length < 4;

  const save = async (combo: ComboEntry) => {
    try {
      await onSave(combo);
      setDraft(null);
    } catch {
      // The keymap owner already said what went wrong.
    }
  };

  return (
    <section aria-label="Combos" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="kg-muted">
        Press keys together to do something else. A combo matches what its keys are bound to, so it works on every layer
        where those keys keep those bindings.
      </div>
      {combos.length === 0 && <div className="kg-muted">This keyboard's firmware has no combos.</div>}
      {used.length > 0 && (
        <ul aria-label="Combos in use" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
          {used.map((c) => (
            <li key={c.index} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span className="kg-kc-chip" style={{ cursor: "default" }}>
                {comboWords(c, describe)}
              </span>
              <button
                type="button"
                className="kg-btn-ghost"
                aria-label={`Edit combo ${comboWords(c, describe)}`}
                disabled={busy}
                onClick={() => setDraft({ ...c, keys: [...c.keys] })}
              >
                Edit
              </button>
              <button
                type="button"
                className="kg-btn-ghost"
                aria-label={`Remove combo ${comboWords(c, describe)}`}
                disabled={busy}
                onClick={() => void save({ index: c.index, keys: [], output: 0 })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {combos.length > 0 && !draft && (
        <div>
          <button
            type="button"
            className="kg-btn-ghost"
            disabled={!free || busy}
            onClick={() => free && setDraft({ index: free.index, keys: [], output: 0 })}
          >
            + New combo
          </button>
          {!free && <span className="kg-muted"> All {combos.length} combos are in use; remove one first.</span>}
        </div>
      )}

      {draft && (
        <section className="kg-calm-card" aria-label={`Combo ${draft.index}`} style={{ padding: "12px 14px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ width: 150, fontSize: 12, fontWeight: 600 }}>Press these keys together</span>
            {draft.keys.map((k) => (
              <span key={k} className="kg-kc-chip" style={{ cursor: "default" }} title={hexKeycode(k)}>
                {keyLabel(k)}
                <button
                  type="button"
                  className="kg-link-btn"
                  aria-label={`Take ${keyLabel(k)} out of the combo`}
                  onClick={() => setDraft({ ...draft, keys: draft.keys.filter((x) => x !== k) })}
                >
                  ×
                </button>
              </span>
            ))}
            <button
              type="button"
              className="kg-btn-ghost"
              disabled={!canAdd}
              onClick={() => selected && setDraft({ ...draft, keys: [...draft.keys, selected.keycode] })}
              title="Select a key on the keyboard above, then add it"
            >
              {selected ? `+ Add ${selected.name}` : "Select a key above to add it"}
            </button>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
            <span style={{ width: 150, fontSize: 12, fontWeight: 600 }}>To do this</span>
            <span className="kg-kc-chip" style={{ cursor: "default" }}>
              {draft.output ? actionWords(draft.output, describe) : "Nothing yet"}
            </span>
          </div>
          <div style={{ marginTop: 8 }}>
            <ActionPicker
              label="Combo action"
              value={draft.output}
              onPick={(code) => setDraft({ ...draft, output: code })}
              actionsBySlot={actionsBySlot}
              layerCount={layerCount}
              layerName={layerName}
              categories={["key", "shortcut", "layer", "action"]}
            />
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              className="kg-btn-primary"
              disabled={busy || problem != null}
              onClick={() => void save(draft)}
            >
              Save combo
            </button>
            <button type="button" className="kg-btn-ghost" onClick={() => setDraft(null)}>
              Cancel
            </button>
            {problem && (
              <span className="kg-muted" role="note">
                {problem}
              </span>
            )}
          </div>
        </section>
      )}
    </section>
  );
};
