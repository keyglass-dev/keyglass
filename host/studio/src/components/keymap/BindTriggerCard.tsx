/**
 * Asks how a chosen action should be triggered on the selected key, in plain words, shows what the
 * key will do afterwards and what it stops doing, and binds it as one undoable step.
 */
import type React from "react";
import type { BindPlan, BindTrigger, ComboPartner } from "./bindTrigger";

export interface BindTriggerCardProps {
  /** What's being bound, e.g. "Play / Exit DOOM". */
  actionName: string;
  /** The key it's being bound to, e.g. "Esc". */
  keyName: string;
  trigger: BindTrigger;
  onTrigger: (t: BindTrigger) => void;
  plan: BindPlan;
  /** Only for combos. */
  partners: ComboPartner[];
  onRemovePartner: (keyIndex: number) => void;
  /** Why nothing can be bound right now (e.g. the keyboard isn't connected), or null. */
  unavailable: string | null;
  busy: boolean;
  onBind: () => void;
  onCancel: () => void;
}

export const BindTriggerCard: React.FC<BindTriggerCardProps> = ({
  actionName,
  keyName,
  trigger,
  onTrigger,
  plan,
  partners,
  onRemovePartner,
  unavailable,
  busy,
  onBind,
  onCancel,
}) => {
  const options: Array<{ value: BindTrigger; title: string; help: string }> = [
    {
      value: "instead",
      title: `Instead of what ${keyName} does now`,
      help: `${keyName} does ${actionName} and nothing else.`,
    },
    {
      value: "hold",
      title: `When ${keyName} is held`,
      help: `Tapping ${keyName} still does what it does now.`,
    },
    {
      value: "double_tap",
      title: `When ${keyName} is double-tapped`,
      help: `One tap still does what ${keyName} does now.`,
    },
    {
      value: "combo",
      title: `When ${keyName} is pressed together with another key`,
      help: "Pick the other keys on the keyboard. Each key keeps working on its own.",
    },
  ];
  const problem = unavailable ?? plan.problem;
  const onlyWay = plan.strandedLayers.length > 0;
  const verb =
    trigger === "instead"
      ? `Bind to ${keyName}`
      : trigger === "hold"
        ? `Bind to holding ${keyName}`
        : trigger === "double_tap"
          ? `Bind to double-tapping ${keyName}`
          : "Bind combo";

  return (
    <section
      className="kg-calm-card"
      aria-label={`Bind ${actionName}`}
      style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 10, marginBottom: 10 }}
    >
      <div className="kg-row-title">
        Bind <strong>{actionName}</strong> to {keyName}
      </div>
      {trigger !== "combo" && (
        <div className="kg-muted">Click another key on the keyboard to bind it there instead.</div>
      )}
      <fieldset
        aria-label="How it's triggered"
        style={{ border: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 6 }}
      >
        {options.map((o) => (
          <label key={o.value} style={{ display: "flex", gap: 8, alignItems: "baseline", cursor: "pointer" }}>
            <input
              type="radio"
              name="kg-bind-trigger"
              value={o.value}
              checked={trigger === o.value}
              onChange={() => onTrigger(o.value)}
            />
            <span>
              <span style={{ fontWeight: 600 }}>{o.title}</span>{" "}
              <span className="kg-muted" style={{ fontSize: 12 }}>
                {o.help}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      {trigger === "combo" && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>Press together</span>
          <span className="kg-kc-chip" style={{ cursor: "default" }}>
            {keyName}
          </span>
          {partners.map((p) => (
            <span key={p.keyIndex} className="kg-kc-chip" style={{ cursor: "default" }}>
              + {p.name}
              <button
                type="button"
                className="kg-link-btn"
                aria-label={`Take ${p.name} out of the combo`}
                onClick={() => onRemovePartner(p.keyIndex)}
              >
                ×
              </button>
            </span>
          ))}
          <span className="kg-muted">
            {partners.length === 0 ? "Click the other key on the keyboard." : "Click another key to add it."}
          </span>
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
        {trigger !== "combo" && (
          <div>
            Now: <strong>{plan.before}</strong>
          </div>
        )}
        {!problem && (
          <output aria-label="After binding">
            {trigger === "combo" ? "Combo" : "After"}: <strong>{plan.after}</strong>
          </output>
        )}
        {plan.warnings.length > 0 && (
          <ul aria-label="What stops working" style={{ margin: 0, paddingLeft: 18, color: "#fbbf24" }}>
            {plan.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
        {plan.notes.map((n) => (
          <div key={n} className="kg-muted">
            {n}
          </div>
        ))}
        {problem && (
          <div className="kg-muted" role="note">
            {problem}
          </div>
        )}
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" className="kg-btn-primary" disabled={busy || problem != null} onClick={onBind}>
          {busy ? "Binding…" : onlyWay ? `${verb} anyway` : verb}
        </button>
        <button type="button" className="kg-btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
};
