/**
 * Whether this computer and the keyboard are in step, in the terms Studio shows the person, and
 * the one action that makes sense from there.
 *
 * The daemon's sync check says whose setup the keyboard holds and which keyboard setup this
 * computer last pushed, copied or chose to replace. It doesn't say whether this computer changed
 * anything since, so a sync is offered whenever the keyboard is connected and nothing on it is
 * waiting to be copied.
 */
import type { KeyboardSetupOrigin } from "./v2Client";

export type KeyboardSyncState =
  /** The keyboard isn't connected. */
  | { kind: "offline" }
  /** Connected, but the keyboard's sync record couldn't be read (yet). */
  | { kind: "unknown" }
  /** No computer has synced this keyboard. */
  | { kind: "never" }
  /** This computer synced last. */
  | { kind: "fromHere"; syncedAtMs: number }
  /**
   * Another computer synced last. `pending` when this computer hasn't copied that setup or
   * chosen to replace it, so copying it is the sensible next step.
   */
  | { kind: "fromOther"; who: string; syncedAtMs: number; pending: boolean };

export type KeyboardSyncAction = "sync" | "copy" | null;

export function keyboardSyncState(connected: boolean, origin: KeyboardSetupOrigin | null): KeyboardSyncState {
  if (!connected) return { kind: "offline" };
  if (!origin) return { kind: "unknown" };
  const remote = origin.remote;
  if (!remote) return { kind: "never" };
  if (remote.host_id === origin.local_host_id) return { kind: "fromHere", syncedAtMs: remote.synced_at_ms };
  return {
    kind: "fromOther",
    who: remote.host_name || remote.host_id,
    syncedAtMs: remote.synced_at_ms,
    pending: !!(origin.from_other_computer ?? origin.conflict),
  };
}

/** What the sync control offers: copy a setup waiting on the keyboard, otherwise sync. */
export function keyboardSyncAction(s: KeyboardSyncState): KeyboardSyncAction {
  if (s.kind === "offline") return null;
  if (s.kind === "fromOther" && s.pending) return "copy";
  return "sync";
}

/** "just now", "5 min ago", "3 h ago", "2 days ago"; empty when the time isn't known. */
export function syncedAgo(ms: number, now = Date.now()): string {
  if (!ms) return "";
  const mins = Math.floor((now - ms) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** A short title and a detail line for the state. */
export function describeKeyboardSync(s: KeyboardSyncState, now = Date.now()): { title: string; detail: string } {
  switch (s.kind) {
    case "offline":
      return { title: "Keyboard not connected", detail: "Connect it to sync" };
    case "unknown":
      return { title: "Keyboard connected", detail: "Last sync not known" };
    case "never":
      return { title: "Not synced yet", detail: "This setup isn't on the keyboard" };
    case "fromHere": {
      const ago = syncedAgo(s.syncedAtMs, now);
      return { title: ago ? `Synced ${ago}` : "Synced", detail: "From this computer" };
    }
    case "fromOther": {
      const ago = syncedAgo(s.syncedAtMs, now);
      if (s.pending) return { title: "Setup from another computer", detail: `${s.who}${ago ? ` · ${ago}` : ""}` };
      return { title: ago ? `Synced ${ago}` : "Synced", detail: `By ${s.who}` };
    }
  }
}
