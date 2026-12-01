/**
 * Says the keyboard holds a setup another computer synced, which this computer hasn't copied, and
 * offers the choices: copy it here, keep this computer's (the next sync replaces the keyboard's),
 * or decide later.
 */
import type React from "react";
import type { KeyboardSetupOrigin } from "../api/v2Client";

interface Props {
  origin: KeyboardSetupOrigin;
  busy: boolean;
  onCopy: () => void;
  onKeep: () => void;
  onNotNow: () => void;
}

function when(ms: number | undefined): string {
  if (!ms) return "";
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? ` at ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
    : ` on ${d.toLocaleDateString()}`;
}

export const KeyboardSetupBanner: React.FC<Props> = ({ origin, busy, onCopy, onKeep, onNotNow }) => {
  const remote = origin.remote;
  const who = remote?.host_name || remote?.host_id || "another computer";
  const modules = remote?.enabled_modules.length ?? 0;
  return (
    <section className="kg-setup-banner" aria-labelledby="kg-setup-banner-title">
      <div style={{ flex: 1, minWidth: 240 }}>
        <div id="kg-setup-banner-title" className="kg-row-title">
          This keyboard has a setup from {who}
        </div>
        <div className="kg-muted" style={{ marginTop: 4, lineHeight: 1.45 }}>
          Synced{when(remote?.synced_at_ms)}
          {modules > 0 ? ` · ${modules} active ${modules === 1 ? "module" : "modules"}` : ""}
          {remote?.bg_media ? ` · background: ${remote.bg_media}` : ""}. This computer is still showing its own setup.
          Copy the keyboard's to use it here too, or keep this computer's — the next Sync to Keyboard then replaces the
          keyboard's.
        </div>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <button type="button" className="kg-btn-primary" disabled={busy} onClick={onCopy}>
          {busy ? "Copying…" : "Copy setup from keyboard"}
        </button>
        <button type="button" className="kg-btn-ghost" disabled={busy} onClick={onKeep}>
          Keep this computer's setup
        </button>
        <button type="button" className="kg-btn-ghost" disabled={busy} onClick={onNotNow}>
          Not now
        </button>
      </div>
    </section>
  );
};
