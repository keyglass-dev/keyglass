/**
 * Edits a key as two separate parts: what a tap does and what a hold does. Saves as a Mod-Tap or
 * Layer-Tap when QMK can express it, else as a tap dance, else says plainly why it can't.
 */
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  type ActionSlotInfo,
  decodeQmkKeycode,
  EMPTY_TAP_DANCE,
  encodeLayerOp,
  encodeTapDance,
  LAYER_OP_OPTIONS,
  layerOpOf,
  MAX_LAYER_TAP_LAYER,
  MOD_ALT,
  MOD_CTRL,
  MOD_GUI,
  MOD_RIGHT,
  MOD_SHIFT,
  modsWords,
  QK_MOMENTARY,
  type TapDanceEntry,
} from "../../api/vialProtocol";
import { ActionPicker } from "./ActionPicker";
import {
  chooseTapDanceSlot,
  DEFAULT_TAPPING_TERM_MS,
  type HoldChoice,
  type KeyPosition,
  planTapHold,
  splitTapHold,
} from "./tapHold";
import {
  QSID_LAYER_TAP_STYLE,
  QSID_MOD_TAP_STYLE,
  QSID_TAPPING_TERM,
  styleName,
  type TappingSettingsState,
} from "./tappingSettings";

type HoldMode = "none" | "mods" | "layer" | "action";

function holdModeOf(hold: HoldChoice): HoldMode {
  if (hold.kind === "none") return "none";
  if (hold.kind === "mods") return "mods";
  return layerOpOf(hold.keycode) ? "layer" : "action";
}

export interface TapHoldEditorProps {
  keycode: number;
  here: KeyPosition;
  keymaps: number[][][];
  tapDances: TapDanceEntry[] | null;
  tapping: TappingSettingsState;
  actionsBySlot: Record<number, ActionSlotInfo>;
  layerCount: number;
  layerName: (layer: number) => string;
  /** Writes a keycode to the key being edited. */
  onAssign: (kc: number, label?: string) => Promise<void>;
  onSaveTapDance: (index: number, entry: TapDanceEntry) => Promise<TapDanceEntry>;
  onOpenTapDance?: (index: number) => void;
  onOpenSettings?: () => void;
}

export const TapHoldEditor: React.FC<TapHoldEditorProps> = ({
  keycode,
  here,
  keymaps,
  tapDances,
  tapping,
  actionsBySlot,
  layerCount,
  layerName,
  onAssign,
  onSaveTapDance,
  onOpenTapDance,
  onOpenSettings,
}) => {
  const parts = useMemo(() => splitTapHold(keycode, tapDances), [keycode, tapDances]);
  const [tap, setTap] = useState(parts.tap);
  const [hold, setHold] = useState<HoldChoice>(parts.hold);
  const [holdMode, setHoldMode] = useState<HoldMode>(holdModeOf(parts.hold));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Start from the key's current binding whenever another key (or a new binding) is selected.
  useEffect(() => {
    setTap(parts.tap);
    setHold(parts.hold);
    setHoldMode(holdModeOf(parts.hold));
    setError(null);
  }, [parts]);

  const plan = planTapHold(tap, hold);
  const tapLabel = decodeQmkKeycode(tap, actionsBySlot);
  const holdLabel =
    hold.kind === "none"
      ? "nothing"
      : hold.kind === "mods"
        ? modsWords(hold.mods)
        : (decodeQmkKeycode(hold.keycode, actionsBySlot).detail ?? decodeQmkKeycode(hold.keycode, actionsBySlot).label);

  const mods = hold.kind === "mods" ? hold.mods : MOD_CTRL;
  const holdKc = hold.kind === "keycode" ? hold.keycode : 0;
  const holdOp = layerOpOf(holdKc);

  const chooseHoldMode = (m: HoldMode) => {
    setHoldMode(m);
    if (m === "none") setHold({ kind: "none" });
    if (m === "mods") setHold({ kind: "mods", mods: hold.kind === "mods" ? hold.mods : MOD_CTRL });
    if (m === "layer") setHold({ kind: "keycode", keycode: holdOp ? holdKc : encodeLayerOp(QK_MOMENTARY, 1) });
    if (m === "action") setHold({ kind: "keycode", keycode: holdOp ? 0 : holdKc });
  };

  const slot = plan.kind === "tap_dance" && tapDances ? chooseTapDanceSlot(keycode, tapDances, keymaps, here) : null;

  const styleLine = (() => {
    if (plan.kind !== "keycode" || plan.how === "plain") return null;
    const qsid = plan.how === "mod_tap" ? QSID_MOD_TAP_STYLE : QSID_LAYER_TAP_STYLE;
    const kind = plan.how === "mod_tap" ? "Mod-Tap" : "Layer-Tap";
    if (!tapping.supported.has(qsid)) return `Decided by the general tapping settings.`;
    const v = tapping.values[qsid] ?? 0;
    return v === 0
      ? `${kind} keys follow the general tapping settings.`
      : `${kind} keys use the ${styleName(v)} style.`;
  })();

  const save = async () => {
    setError(null);
    setSaving(true);
    try {
      if (plan.kind === "keycode") {
        await onAssign(plan.keycode);
      } else if (plan.kind === "tap_dance") {
        if (!tapDances) throw new Error("The keyboard's tap dances haven't loaded yet.");
        if (!slot) throw new Error(`All ${tapDances.length} tap dances are in use. Free one in the Tap Dance tab.`);
        const prev = slot.reused ? tapDances[slot.index] : EMPTY_TAP_DANCE;
        const term = prev.tapping_term_ms || tapping.values[QSID_TAPPING_TERM] || DEFAULT_TAPPING_TERM_MS;
        await onSaveTapDance(slot.index, {
          ...prev,
          on_tap: plan.on_tap,
          on_hold: plan.on_hold,
          tapping_term_ms: term,
        });
        await onAssign(encodeTapDance(slot.index), `${tapLabel.label} / ${holdLabel}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const unchanged =
    (plan.kind === "keycode" && plan.keycode === keycode) ||
    (plan.kind === "tap_dance" &&
      parts.source.kind === "tap_dance" &&
      slot?.reused === true &&
      parts.tap === plan.on_tap &&
      tapDances?.[parts.source.index]?.on_hold === plan.on_hold);

  return (
    <div className="kg-taphold" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="kg-taphold-grid">
        <section aria-label="When tapped" className="kg-calm-card" style={{ padding: "12px 14px" }}>
          <div className="kg-row-title" style={{ marginBottom: 6 }}>
            When tapped <span className="kg-muted">→ {tapLabel.detail ?? tapLabel.label}</span>
          </div>
          <ActionPicker
            label="Tap action"
            value={tap}
            onPick={(kc) => setTap(kc)}
            actionsBySlot={actionsBySlot}
            layerCount={layerCount}
            layerName={layerName}
            categories={["key", "shortcut", "layer", "action"]}
          />
        </section>

        <section aria-label="When held" className="kg-calm-card" style={{ padding: "12px 14px" }}>
          <div className="kg-row-title" style={{ marginBottom: 6 }}>
            When held <span className="kg-muted">→ {holdLabel}</span>
          </div>
          <fieldset className="kg-segmented kg-segmented-sm" aria-label="Hold action type">
            {(
              [
                ["none", "Nothing"],
                ["mods", "Modifier"],
                ["layer", "Layer"],
                ["action", "Other action"],
              ] as Array<[HoldMode, string]>
            ).map(([m, lbl]) => (
              <button
                key={m}
                type="button"
                aria-pressed={holdMode === m}
                className={`kg-seg-btn ${holdMode === m ? "is-active" : ""}`}
                onClick={() => chooseHoldMode(m)}
              >
                {lbl}
              </button>
            ))}
          </fieldset>

          {holdMode === "mods" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                {(
                  [
                    [MOD_CTRL, "Ctrl"],
                    [MOD_SHIFT, "Shift"],
                    [MOD_ALT, "Alt / Opt"],
                    [MOD_GUI, "Cmd / Win"],
                  ] as Array<[number, string]>
                ).map(([bit, lbl]) => (
                  <label key={bit} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(mods & bit)}
                      onChange={(e) => setHold({ kind: "mods", mods: e.target.checked ? mods | bit : mods & ~bit })}
                    />
                    {lbl}
                  </label>
                ))}
              </div>
              <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }} className="kg-muted">
                <input
                  type="checkbox"
                  checked={Boolean(mods & MOD_RIGHT)}
                  onChange={(e) =>
                    setHold({ kind: "mods", mods: e.target.checked ? mods | MOD_RIGHT : mods & ~MOD_RIGHT })
                  }
                />
                Right-hand modifiers (QMK holds all of them on one side)
              </label>
            </div>
          )}

          {holdMode === "layer" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
              <label className="kg-field-inline">
                <span>What the hold does</span>
                <select
                  aria-label="Hold layer switch"
                  value={holdOp?.base ?? QK_MOMENTARY}
                  onChange={(e) =>
                    setHold({ kind: "keycode", keycode: encodeLayerOp(Number(e.target.value), holdOp?.layer ?? 1) })
                  }
                >
                  {LAYER_OP_OPTIONS.map((op) => (
                    <option key={op.base} value={op.base}>
                      {op.base === QK_MOMENTARY ? "Layer on while held" : `${op.name} — ${op.desc}`}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset className="kg-chip-grid" aria-label="Hold layer">
                {Array.from({ length: Math.max(1, layerCount) }, (_, i) => {
                  const kc = encodeLayerOp(holdOp?.base ?? QK_MOMENTARY, i);
                  return (
                    <button
                      key={kc}
                      type="button"
                      className={`kg-kc-chip ${holdKc === kc ? "is-selected" : ""}`}
                      aria-pressed={holdKc === kc}
                      onClick={() => setHold({ kind: "keycode", keycode: kc })}
                    >
                      L{i} · {layerName(i)}
                    </button>
                  );
                })}
              </fieldset>
              {holdOp?.base === QK_MOMENTARY && holdOp.layer > MAX_LAYER_TAP_LAYER && (
                <div className="kg-muted">Layer-Tap reaches layers 0–{MAX_LAYER_TAP_LAYER}; this uses a tap dance.</div>
              )}
            </div>
          )}

          {holdMode === "action" && (
            <div style={{ marginTop: 10 }}>
              <ActionPicker
                label="Hold action"
                value={holdKc}
                onPick={(kc) => setHold({ kind: "keycode", keycode: kc })}
                actionsBySlot={actionsBySlot}
                layerCount={layerCount}
                layerName={layerName}
                categories={["action", "key", "shortcut"]}
              />
            </div>
          )}
        </section>
      </div>

      <div className="kg-calm-card kg-calm-row" style={{ padding: "10px 14px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, flex: 1, minWidth: 260 }}>
          <div>
            Tap → <strong>{tapLabel.detail ?? tapLabel.label}</strong> · Hold → <strong>{holdLabel}</strong>
          </div>
          <div className="kg-muted" role="note" aria-label="How this is saved">
            {plan.kind === "tap_dance"
              ? `${plan.explain}${slot ? ` Uses tap dance ${slot.index}.` : ""}`
              : plan.explain}
            {plan.kind === "tap_dance" &&
              tapDances &&
              !slot &&
              " Every tap dance is in use — free one in the Tap Dance tab."}
          </div>
          {styleLine && (
            <div className="kg-muted">
              {styleLine}{" "}
              {onOpenSettings && (
                <button type="button" className="kg-link-btn" onClick={onOpenSettings}>
                  Tap &amp; hold settings
                </button>
              )}
            </div>
          )}
          {parts.source.kind === "tap_dance" && onOpenTapDance && (
            <div className="kg-muted">
              This key is tap dance {parts.source.index}.{" "}
              <button
                type="button"
                className="kg-link-btn"
                onClick={() => parts.source.kind === "tap_dance" && onOpenTapDance(parts.source.index)}
              >
                Edit double tap &amp; timing
              </button>
            </div>
          )}
          {error && (
            <div role="alert" style={{ color: "#fca5a5" }}>
              {error}
            </div>
          )}
        </div>
        <button
          type="button"
          className="kg-btn-primary"
          disabled={saving || plan.kind === "impossible" || (plan.kind === "tap_dance" && !slot) || unchanged}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save Tap / Hold"}
        </button>
      </div>
    </div>
  );
};
