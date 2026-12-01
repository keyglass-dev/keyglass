import type { v2Client } from "../api/v2Client";
import type { Notice } from "./Notifications";

export function syncNotice(result: Awaited<ReturnType<typeof v2Client.syncToKeyboard>>): Notice {
  if (!result.ok || result.persisted_verified !== true) {
    return {
      kind: !result.ok || result.persisted_verified === false ? "error" : "warning",
      title: "The keyboard didn’t confirm your settings were saved.",
      detail: "Check the connection and sync again.",
    };
  }
  if (result.runtime_applied === false) {
    return {
      kind: "warning",
      title: "Settings saved to keyboard",
      detail: "The keyboard last reported a different setup. Check what’s showing on its display.",
    };
  }
  // A display acknowledgement is optional; its absence isn't a sync failure.
  return { kind: "success", title: "Synced to keyboard" };
}
