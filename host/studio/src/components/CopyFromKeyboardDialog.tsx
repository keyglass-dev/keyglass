/**
 * Asks before copying the keyboard's setup onto this computer, and says what's on the keyboard.
 * Available at any time, not only when a sync finds the keyboard was set up elsewhere.
 */
import type React from "react";
import { useEffect, useState } from "react";
import { v2Client } from "../api/v2Client";

interface KeyboardSetupInfo {
  hostName: string;
  modules: number;
  syncedAtMs: number;
  bgMedia?: string | null;
}

interface Props {
  open: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const CopyFromKeyboardDialog: React.FC<Props> = ({ open, busy, onConfirm, onCancel }) => {
  const [info, setInfo] = useState<KeyboardSetupInfo | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setInfo(null);
    setChecked(false);
    v2Client
      .checkKeyboardSync()
      .then((chk) => {
        if (!alive) return;
        if (chk.remote) {
          setInfo({
            hostName: chk.remote.host_name || chk.remote.host_id,
            modules: chk.remote.enabled_modules.length,
            syncedAtMs: chk.remote.synced_at_ms,
            bgMedia: chk.remote.bg_media,
          });
        }
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setChecked(true);
      });
    return () => {
      alive = false;
    };
  }, [open]);

  if (!open) return null;
  return (
    <div
      className="kg-modal-backdrop"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 100,
        background: "rgba(4, 7, 13, 0.72)",
        backdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="kg-copy-from-keyboard-title"
        className="kg-calm-card"
        style={{
          width: "100%",
          maxWidth: 460,
          padding: 22,
          display: "flex",
          flexDirection: "column",
          gap: 14,
          borderColor: "rgba(92, 225, 255, 0.35)",
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.65)",
        }}
      >
        <div>
          <h2 id="kg-copy-from-keyboard-title" style={{ margin: 0, fontSize: 17 }}>
            Copy Setup from Keyboard to This Computer?
          </h2>
          <p className="kg-muted" style={{ margin: "8px 0 0", fontSize: 13, lineHeight: 1.45 }}>
            This computer's Keyglass setup — modules, their settings and media — is replaced with what's on the keyboard
            now. The keyboard itself isn't changed.
          </p>
          <p className="kg-muted" style={{ margin: "8px 0 0", fontSize: 13, lineHeight: 1.45 }}>
            Module settings come over as they were synced, including secrets such as API tokens and passwords. This
            computer's name, host programs and the keymap (which lives in the keyboard) stay as they are.
          </p>
          <p className="kg-muted" style={{ margin: "8px 0 0", fontSize: 13, lineHeight: 1.45 }}>
            {!checked
              ? "Checking what's on the keyboard…"
              : info
                ? `On the keyboard: the setup from ${info.hostName} (${info.modules} active modules${
                    info.bgMedia ? ` · background: ${info.bgMedia}` : ""
                  })${info.syncedAtMs > 0 ? `, saved ${new Date(info.syncedAtMs).toLocaleString()}` : ""}.`
                : "The keyboard didn't say which computer its setup came from."}
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button type="button" className="kg-btn-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="kg-btn-primary" onClick={onConfirm} disabled={busy}>
            {busy ? "Copying…" : "Copy to This Computer"}
          </button>
        </div>
      </div>
    </div>
  );
};
