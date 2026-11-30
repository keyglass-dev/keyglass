/** Keyboard-wide settings that decide whether a tap/hold key was tapped or held. */
import type React from "react";
import { useEffect, useState } from "react";
import {
  QSID_LAYER_TAP_STYLE,
  QSID_MOD_TAP_STYLE,
  TAP_HOLD_STYLES,
  TAPPING_SETTINGS,
  type TappingSettingDef,
  type TappingSettingsState,
} from "./tappingSettings";

interface Props {
  state: TappingSettingsState;
  onSet: (qsid: number, value: number) => Promise<void>;
  onReload: () => void;
}

const MsInput: React.FC<{ def: TappingSettingDef; value: number; onCommit: (v: number) => void }> = ({
  def,
  value,
  onCommit,
}) => {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = Math.round(Number(draft));
    if (!Number.isFinite(n) || n < 0 || n > 65535) {
      setDraft(String(value));
      return;
    }
    if (n !== value) onCommit(n);
  };
  return (
    <input
      type="number"
      min={0}
      max={65535}
      aria-label={def.label}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
      }}
      style={{ width: 80 }}
    />
  );
};

export const TappingSettingsPanel: React.FC<Props> = ({ state, onSet, onReload }) => {
  const [note, setNote] = useState<string | null>(null);

  const write = async (def: TappingSettingDef, value: number) => {
    setNote(null);
    try {
      await onSet(def.qsid, value);
      setNote(`Saved ${def.label}.`);
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    }
  };

  if (state.status === "idle" || state.status === "loading") {
    return <div className="kg-muted">Reading tap &amp; hold settings from the keyboard…</div>;
  }
  if (state.status === "error") {
    return (
      <div className="kg-muted">
        Couldn't read tap &amp; hold settings: {state.error}{" "}
        <button type="button" className="kg-btn-ghost" onClick={onReload}>
          Try again
        </button>
      </div>
    );
  }
  const shown = TAPPING_SETTINGS.filter((d) => state.supported.has(d.qsid) && state.values[d.qsid] != null);
  if (shown.length === 0) {
    return <div className="kg-muted">This keyboard's firmware doesn't offer tap &amp; hold settings.</div>;
  }
  const hasStyles = state.supported.has(QSID_LAYER_TAP_STYLE) || state.supported.has(QSID_MOD_TAP_STYLE);
  const styles = shown.filter((d) => d.kind === "style");
  const general = shown.filter((d) => d.kind !== "style");

  return (
    <section aria-label="Tap and hold settings" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {hasStyles ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="kg-row-title">Style per key type</div>
          {styles.map((def) => {
            const v = state.values[def.qsid] ?? 0;
            const opt = TAP_HOLD_STYLES.find((s) => s.value === v);
            return (
              <div key={def.qsid} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
                  <span style={{ width: 120, fontWeight: 600 }}>{def.label}</span>
                  <select
                    aria-label={`${def.label} style`}
                    value={v}
                    onChange={(e) => void write(def, Number(e.target.value))}
                  >
                    {TAP_HOLD_STYLES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.goodFor ? `${s.name} — good for ${s.goodFor}` : s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="kg-muted" style={{ paddingLeft: 130 }}>
                  {def.help} {opt?.help}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="kg-muted">
          This firmware uses one set of rules for every tap/hold key. Newer Keyglass firmware lets layer keys and
          modifier keys each have their own style (e.g. "Hold on other key press" for layer keys and "Home-row" for
          home-row mods).
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div className="kg-row-title">General</div>
        {general.map((def) => {
          const v = state.values[def.qsid] ?? 0;
          return (
            <div key={def.qsid} style={{ display: "flex", alignItems: "baseline", gap: 10, fontSize: 13 }}>
              {def.kind === "bool" ? (
                <label style={{ display: "flex", alignItems: "center", gap: 8, width: 230, fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={v !== 0}
                    onChange={(e) => void write(def, e.target.checked ? 1 : 0)}
                  />
                  {def.label}
                </label>
              ) : (
                <span style={{ display: "flex", alignItems: "center", gap: 8, width: 230, fontWeight: 600 }}>
                  {def.label}
                  <MsInput def={def} value={v} onCommit={(n) => void write(def, n)} />
                  <span className="kg-muted">ms</span>
                </span>
              )}
              <span className="kg-muted" style={{ flex: 1 }}>
                {def.help}
              </span>
            </div>
          );
        })}
        {hasStyles && (
          <div className="kg-muted">
            Permissive hold, Hold on other key press and Chordal hold apply to tap/hold key types set to "Follow the
            general settings". Tap dances decide by their own tapping term.
          </div>
        )}
      </div>
      {note && (
        <div className="kg-muted" role="status">
          {note}
        </div>
      )}
    </section>
  );
};
