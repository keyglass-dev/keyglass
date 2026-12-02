/**
 * Whether this computer and the keyboard are in step, in the terms Studio shows the person, and
 * the one action that makes sense from there.
 *
 * The daemon's sync check says whose setup the keyboard holds, which keyboard setup this
 * computer last pushed, copied or chose to replace, and (`in_sync`) whether the keyboard already
 * holds this computer's current setup. When it holds exactly that, nothing needs doing; when the
 * daemon can't tell, a sync is offered.
 */
import type { KeyboardSetupOrigin } from "./v2Client";

export type KeyboardSyncState =
  /** The keyboard isn't connected. */
  | { kind: "offline" }
  /** Connected, but the keyboard's sync record couldn't be read (yet). */
  | { kind: "unknown" }
  /** The bridge is connected but couldn’t read the keyboard’s setup. */
  | { kind: "unreadable" }
  /** No computer has synced this keyboard. */
  | { kind: "never" }
  /** This computer synced last. `inSync` false: it has changed since; undefined: not known. */
  | { kind: "fromHere"; syncedAtMs: number; inSync?: boolean }
  /**
   * Another computer synced last. `pending` when this computer hasn't copied that setup or
   * chosen to replace it, so copying it is the sensible next step.
   */
  | { kind: "fromOther"; who: string; syncedAtMs: number; pending: boolean; inSync?: boolean };

export type KeyboardSyncAction = "sync" | "copy" | null;

export function keyboardSyncState(
  connected: boolean,
  origin: KeyboardSetupOrigin | null,
  unreadable = false,
): KeyboardSyncState {
  if (!connected) return { kind: "offline" };
  if (unreadable) return { kind: "unreadable" };
  if (!origin) return { kind: "unknown" };
  const remote = origin.remote;
  if (!remote) return { kind: "never" };
  const inSync = typeof origin.in_sync === "boolean" ? origin.in_sync : undefined;
  if (remote.host_id === origin.local_host_id) return { kind: "fromHere", syncedAtMs: remote.synced_at_ms, inSync };
  return {
    kind: "fromOther",
    who: remote.host_name || remote.host_id,
    syncedAtMs: remote.synced_at_ms,
    pending: !!(origin.from_other_computer ?? origin.conflict) && inSync !== true,
    inSync,
  };
}

/**
 * What the sync control offers: copy a setup waiting on the keyboard; nothing when the keyboard
 * already holds this computer's setup; otherwise sync.
 */
export function keyboardSyncAction(s: KeyboardSyncState): KeyboardSyncAction {
  if (s.kind === "offline" || s.kind === "unreadable") return null;
  if (s.kind === "fromOther" && s.pending) return "copy";
  if ((s.kind === "fromHere" || s.kind === "fromOther") && s.inSync === true) return null;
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
    case "unreadable":
      return { title: "Couldn’t read keyboard setup", detail: "Check the keyboard connection" };
    case "unknown":
      return { title: "Keyboard connected", detail: "Last sync not known" };
    case "never":
      return { title: "Not synced yet", detail: "This setup isn't on the keyboard" };
    case "fromHere": {
      const ago = syncedAgo(s.syncedAtMs, now);
      if (s.inSync === false)
        return { title: "Changes not on keyboard", detail: ago ? `Last synced ${ago}` : "Sync to save them" };
      if (s.inSync === true)
        return { title: "Up to date on keyboard", detail: ago ? `Synced ${ago}` : "From this computer" };
      return { title: ago ? `Synced ${ago}` : "Synced", detail: "From this computer" };
    }
    case "fromOther": {
      const ago = syncedAgo(s.syncedAtMs, now);
      if (s.pending) return { title: "Setup from another computer", detail: `${s.who}${ago ? ` · ${ago}` : ""}` };
      if (s.inSync === true) return { title: "Up to date on keyboard", detail: `Same setup as ${s.who}` };
      if (s.inSync === false) return { title: "Changes not on keyboard", detail: `Keyboard has ${s.who}'s setup` };
      return { title: ago ? `Synced ${ago}` : "Synced", detail: `By ${s.who}` };
    }
  }
}
