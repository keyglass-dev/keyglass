/**
 * The sidebar's sync status: whether this computer and the keyboard are in step, and the one
 * sensible action from here (sync this computer's setup, or copy the keyboard's when it holds
 * another computer's).
 */
import type React from "react";
import { describeKeyboardSync, type KeyboardSyncState, keyboardSyncAction } from "../api/keyboardSync";

interface Props {
  state: KeyboardSyncState;
  busy: boolean;
  onSync: () => void;
  onCopy: () => void;
}

export const KeyboardSyncControl: React.FC<Props> = ({ state, busy, onSync, onCopy }) => {
  const { title, detail } = describeKeyboardSync(state);
  const action = keyboardSyncAction(state);
  const tone =
    state.kind === "offline"
      ? ""
      : action === "copy" || ("inSync" in state && state.inSync === false)
        ? "is-attention"
        : state.kind === "fromHere" || (state.kind === "fromOther" && !state.pending)
          ? "is-on"
          : "is-idle";
  return (
    <section className="kg-sync-control" aria-label="Keyboard sync">
      <span className={`kg-sync-dot ${tone}`} aria-hidden="true" />
      <span className="kg-sync-text">
        <span className="kg-sync-title">{busy ? (action === "copy" ? "Copying…" : "Syncing…") : title}</span>
        <span className="kg-sync-detail">{detail}</span>
      </span>
      {action === "sync" && (
        <button
          type="button"
          className="kg-sync-btn"
          aria-label="Sync to keyboard"
          title="Put this computer's setup on the keyboard"
          disabled={busy}
          onClick={onSync}
        >
          Sync
        </button>
      )}
      {action === "copy" && (
        <button
          type="button"
          className="kg-sync-btn is-attention"
          aria-label="Copy from keyboard"
          title="Use the keyboard's setup on this computer too (asks first)"
          disabled={busy}
          onClick={onCopy}
        >
          Copy
        </button>
      )}
    </section>
  );
};

/** Settings › Keyboard: the same status in full, with both directions always available. */
export const KeyboardSyncCard: React.FC<Props> = ({ state, busy, onSync, onCopy }) => {
  const { title, detail } = describeKeyboardSync(state);
  const unavailable = state.kind === "offline" || state.kind === "unreadable";
  return (
    <section className="kg-calm-card" aria-labelledby="kg-sync-card-title">
      <div className="kg-calm-row" style={{ flexWrap: "wrap" }}>
        <div>
          <div className="kg-row-title" id="kg-sync-card-title">
            This computer and the keyboard
          </div>
          <div className="kg-muted" style={{ marginTop: 4 }}>
            {title} · {detail}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="kg-btn-primary" disabled={busy || unavailable} onClick={onSync}>
            Sync to keyboard
          </button>
          <button type="button" className="kg-btn-ghost" disabled={busy || unavailable} onClick={onCopy}>
            Copy from keyboard…
          </button>
        </div>
      </div>
      <p className="kg-muted" style={{ margin: "8px 0 0", lineHeight: 1.45 }}>
        Syncing saves this computer's setup on the keyboard: modules, shortcuts, profiles and preferences. Copying
        replaces this computer's setup with the one on the keyboard, for example one another computer synced.
      </p>
    </section>
  );
};
