/**
 * Updating an installed module, the one way Studio does it.
 *
 * The daemon inspects the update first. That gives a preview of what the new version may do and a
 * token tied to exactly those bytes. When the update changes what the module may do (new
 * executables or host helper, new bus channels), the person reviews the preview before
 * installing; otherwise it installs straight away. Installing with the token installs exactly
 * what was reviewed.
 */
import { type InstallPreview, type ModuleUpdateInfo, v2Client } from "./v2Client";

export type PreparedModuleUpdate =
  /** Ready to install: nothing the module may do changes. */
  | { kind: "ready"; preview: InstallPreview; token: string }
  /** Show the person `preview` and install with `token` only if they approve. */
  | { kind: "review"; preview: InstallPreview; token: string };

/** Whether an update changes what the module may do, so the person reviews it first. */
export function updateNeedsReview(preview: InstallPreview, hostChanged?: boolean): boolean {
  const diff = preview.update_diff;
  if (!diff) return true;
  return diff.executable_or_host_changed || diff.channels_added.length > 0 || !!hostChanged;
}

/** Inspects the update `info` describes. */
export async function prepareModuleUpdate(
  info: Pick<ModuleUpdateInfo, "source" | "host_changed">,
): Promise<PreparedModuleUpdate> {
  const { preview, inspect_token } = await v2Client.inspectModule(info.source);
  return {
    kind: updateNeedsReview(preview, info.host_changed) ? "review" : "ready",
    preview,
    token: inspect_token,
  };
}

/** Installs a prepared update; resolves to the version now installed. */
export async function installModuleUpdate(source: string, prepared: PreparedModuleUpdate): Promise<string> {
  const res = await v2Client.installModule(source, true, prepared.token);
  return res.preview.disclosure.version;
}

/**
 * The banner title for an available update. The same version with different contents is a
 * rebuild of that version, not "v1.0.0 → v1.0.0".
 */
export function updateTitle(info: Pick<ModuleUpdateInfo, "current_version" | "available_version">): string {
  return info.current_version === info.available_version
    ? `Updated build of v${info.available_version} available`
    : `Update available: v${info.current_version} → v${info.available_version}`;
}
