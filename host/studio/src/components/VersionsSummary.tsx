/** The versions of Keyglass, its background service and the keyboard's software, plainly. */
import type React from "react";
import { COMPONENT_LABELS } from "../api/updates";
import type { UpdateCenter } from "../hooks/useUpdateCenter";

const v = (s: string | null | undefined) => (s ? (/^\d/.test(s) ? `v${s}` : s) : "—");

export const VersionsSummary: React.FC<{ center: UpdateCenter; onOpenUpdates: () => void }> = ({
  center,
  onOpenUpdates,
}) => {
  const kb = center.daemon?.keyboard;
  const connected = !!kb && kb.mode !== "disconnected";
  const rows: Array<[string, string]> = [
    ["Keyglass on this computer", v(center.studio.installed)],
    ["Background service", v(center.daemon?.host.installed)],
    ...(kb?.components ?? []).map(
      (c) => [COMPONENT_LABELS[c.component], connected ? v(c.installed) : "Not connected"] as [string, string],
    ),
  ];
  const count = center.available.length;
  return (
    <section className="kg-calm-card" aria-label="Versions">
      <div className="kg-calm-row">
        <div className="kg-row-title">Versions</div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span className={`kg-status-badge ${count > 0 ? "is-warn" : "is-ok"}`}>
            {count > 0 ? `${count} ${count === 1 ? "update" : "updates"} available` : "Up to date"}
          </span>
          <button type="button" className="kg-btn-ghost" onClick={onOpenUpdates}>
            Updates →
          </button>
        </div>
      </div>
      <dl
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
          gap: "8px 18px",
          margin: "12px 0 0",
        }}
      >
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="kg-muted">{label}</dt>
            <dd style={{ margin: "2px 0 0", fontWeight: 600, fontSize: 13 }}>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
};
