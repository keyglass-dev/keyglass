import { describe, expect, it } from "vitest";
import { describeKeyboardSync, keyboardSyncAction, keyboardSyncState } from "../api/keyboardSync";
import type { KeyboardSetupOrigin } from "../api/v2Client";

const meta = (host: string) => ({
  host_id: host,
  host_name: host === "mac" ? "Scott's Mac" : "GAMING-PC",
  synced_at_ms: Date.now(),
  state_sha256: "s",
  setup_sha256: "d",
  enabled_modules: [],
});

const origin = (o: Partial<KeyboardSetupOrigin>): KeyboardSetupOrigin => ({
  conflict: false,
  local_host_id: "mac",
  remote: meta("mac"),
  ...o,
});

describe("sidebar sync status", () => {
  it("offers nothing right after this computer synced, because the keyboard already has its setup", () => {
    const s = keyboardSyncState(true, origin({ in_sync: true }));
    expect(keyboardSyncAction(s)).toBeNull();
    expect(describeKeyboardSync(s).title).toBe("Up to date on keyboard");
  });

  it("offers Sync once this computer has changes the keyboard doesn't have", () => {
    const s = keyboardSyncState(true, origin({ in_sync: false }));
    expect(keyboardSyncAction(s)).toBe("sync");
    expect(describeKeyboardSync(s).title).toBe("Changes not on keyboard");
  });

  it("still offers Sync when the daemon can't tell", () => {
    expect(keyboardSyncAction(keyboardSyncState(true, origin({})))).toBe("sync");
  });

  it("offers Copy for another computer's setup, unless it's already the same as this one", () => {
    const other = { remote: meta("pc"), from_other_computer: true, conflict: true };
    expect(keyboardSyncAction(keyboardSyncState(true, origin({ ...other, in_sync: false })))).toBe("copy");
    const same = keyboardSyncState(true, origin({ ...other, in_sync: true }));
    expect(keyboardSyncAction(same)).toBeNull();
    expect(describeKeyboardSync(same).detail).toBe("Same setup as GAMING-PC");
  });
});
