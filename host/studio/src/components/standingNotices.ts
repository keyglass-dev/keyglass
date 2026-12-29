// Notices about conditions that hold until something changes, rather than one-off events: what
// modules wait for the person to allow, apps that ask for access, and key faces turned off. Each is a plain description;
// `useStandingNotice` keeps it up while it holds.
import type { PendingRegistration } from "../api/thirdParty";
import type { ModuleNeed, V2ModuleRecord } from "../api/v2Client";
import { KEY_FACE_FOUNDATION } from "./moduleNav";
import type { Notice } from "./Notifications";

export type StandingNotice = Notice & { id: string };

/** "A", "A and B", "A, B and C". */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

interface PermissionCopy {
  title: string;
  /** What to do, after which modules are affected. */
  steps: string;
  settingsLabel: string;
}

const PERMISSIONS: Readonly<Record<string, PermissionCopy>> = {
  local_network: {
    title: "Keyglass Studio needs Local Network access",
    steps:
      "macOS blocks this until you allow it: open System Settings → Privacy & Security → Local Network and turn on Keyglass Studio.",
    settingsLabel: "Open Local Network Settings",
  },
};

/**
 * One notice per permission modules are waiting for, naming every module affected. Permissions
 * Studio knows (`local_network`) say what to do and offer to open the settings.
 */
export function permissionNotices(
  needs: readonly ModuleNeed[],
  openSettings: (permission: string) => void,
): StandingNotice[] {
  const byPermission = new Map<string, ModuleNeed[]>();
  for (const n of needs) byPermission.set(n.permission, [...(byPermission.get(n.permission) ?? []), n]);
  return [...byPermission].map(([permission, list]) => {
    const names = listNames(list.map((n) => n.module_name));
    const ids = list.map((n) => n.module_id).join(",");
    const copy = PERMISSIONS[permission];
    if (!copy) {
      const detail = list.find((n) => n.detail)?.detail;
      return {
        id: `permission:${permission}:${ids}`,
        kind: "warning",
        title: `${names} ${list.length === 1 ? "needs" : "need"} a permission (${permission})`,
        detail: detail ?? "Allow it for Keyglass Studio in your system settings.",
      };
    }
    return {
      id: `permission:${permission}:${ids}`,
      kind: "warning",
      title: copy.title,
      detail: `${names} can’t reach devices on your network. ${copy.steps}`,
      action: { label: copy.settingsLabel, keepOpen: true, run: () => openSettings(permission) },
    };
  });
}

/** One notice per app that asks for access. It leads to Settings › Apps, where the person answers. */
export function appRequestNotices(pending: readonly PendingRegistration[], review: () => void): StandingNotice[] {
  return pending.map((p) => ({
    id: `app-request:${p.id}`,
    kind: "warning",
    title: `${p.app} asks to use your keyboard`,
    detail: "It waits for your answer for two minutes.",
    action: { label: "Review", keepOpen: true, run: review },
  }));
}

/**
 * Says so when this computer's setup has the key-face foundation modules turned off (without them
 * the keys show no faces), and offers to turn them back on.
 */
export function keyFacesOffNotice(
  modules: readonly V2ModuleRecord[],
  turnOn: (modules: V2ModuleRecord[]) => void,
): StandingNotice | null {
  const off = KEY_FACE_FOUNDATION.flatMap((id) => modules.filter((m) => m.id === id && !m.state.enabled));
  if (off.length === 0) return null;
  const names = listNames(off.map((m) => m.manifest.name));
  return {
    id: `key-faces-off:${off.map((m) => m.id).join(",")}`,
    kind: "warning",
    title: "Key faces are turned off on this computer",
    detail: `${names} ${off.length === 1 ? "is" : "are"} off, so the keys show no legends or icons. Your keymap isn’t affected.`,
    action: { label: "Turn back on", keepOpen: true, run: () => turnOn(off) },
  };
}
