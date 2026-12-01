/**
 * What a module install or update will run and where, for the person to approve before the exact
 * inspected files are installed.
 */
import type React from "react";
import type { DisclosureReport, UpdateDisclosureDiff } from "../api/v2Client";

interface Props {
  title: string;
  disclosure: DisclosureReport;
  changelog?: string | null;
  /** What changed since the installed version, for updates. */
  diff?: UpdateDisclosureDiff | null;
  approveLabel: string;
  busy?: boolean;
  onApprove: () => void;
  onCancel: () => void;
}

export const ModuleDisclosureReview: React.FC<Props> = ({
  title,
  disclosure,
  changelog,
  diff,
  approveLabel,
  busy,
  onApprove,
  onCancel,
}) => (
  <section className="kg-calm-card kg-disclosure-box" style={{ marginTop: 0 }} aria-label={title}>
    <strong>
      {title}: {disclosure.name} v{disclosure.version}
    </strong>
    {changelog && (
      <div className="kg-muted" style={{ marginTop: 4, fontSize: 12 }}>
        What’s new: {changelog}
      </div>
    )}
    <div
      style={{
        marginTop: 8,
        padding: "8px 10px",
        borderRadius: 8,
        background: "rgba(251, 191, 36, 0.08)",
        border: "1px solid rgba(251, 191, 36, 0.35)",
        fontSize: 12,
        lineHeight: 1.45,
      }}
    >
      <strong style={{ color: "#fbbf24" }}>Only install modules you trust or that the community has reviewed.</strong>{" "}
      Modules run on your keyboard and/or computer — a malicious module with keyboard input, host, or network
      permissions could potentially log keystrokes or send data off your device.
    </div>
    {diff && diff.summary_lines.length > 0 && (
      <ul style={{ margin: "8px 0 6px 18px", padding: 0, fontSize: 12 }}>
        {diff.summary_lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    )}
    {disclosure.warnings && disclosure.warnings.length > 0 && (
      <ul style={{ margin: "8px 0 6px 18px", padding: 0, fontSize: 12, color: "#fde68a" }}>
        {disclosure.warnings.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
    )}
    <div className="kg-muted" style={{ margin: "6px 0" }}>
      Host execution:{" "}
      <strong>
        {disclosure.runs_host_process
          ? `YES (${disclosure.host_entrypoint}) — runs on your computer with your user permissions`
          : "None (sandboxed Lua only — no shell or filesystem write access)"}
      </strong>
    </div>
    <div className="kg-muted" style={{ fontSize: 11 }}>
      Verified staged snapshot ({disclosure.files?.length ?? 0} files · installs exact inspected bytes, no second
      download).
    </div>
    <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
      <button type="button" className="kg-btn-primary" disabled={busy} onClick={onApprove}>
        {approveLabel}
      </button>
      <button type="button" className="kg-btn-ghost" disabled={busy} onClick={onCancel}>
        Cancel
      </button>
    </div>
  </section>
);
