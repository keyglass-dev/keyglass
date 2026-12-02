import { invoke } from "@tauri-apps/api/core";
import { toDaemonError } from "./daemonError";

/** This computer's own settings, where the person grants Keyglass Studio what a module needs. */
export interface SystemSettingsClient {
  /**
   * Opens the settings pane for a permission a module asks for (see `ModuleNeed.permission`), such
   * as `local_network` (macOS Privacy & Security → Local Network). Fails where there is none.
   */
  openPermissionSettings(permission: string): Promise<void>;
}

export function createSystemSettingsClient(): SystemSettingsClient {
  return {
    openPermissionSettings: async (permission) => {
      try {
        await invoke("open_permission_settings", { permission });
      } catch (e) {
        throw toDaemonError(e);
      }
    },
  };
}
