/**
 * What is installed and what is available, for Keyglass on this computer, the keyboard's
 * software and every module, gathered from the places that know: the desktop shell's updater
 * (Keyglass itself), the daemon's signed release index (the keyboard) and the module catalogs.
 */

import type { HostUpdateSupport } from "./hostUpdate";
import type { HostUpdateState } from "./hostUpdateFlow";
import { COMPONENT_LABELS, type KeyboardComponent, type UpdatesStatus } from "./updates";
import type { ModuleUpdateInfo, V2ModuleRecord } from "./v2Client";

/** One thing that can be updated now. `key` names the exact version, for "already told you". */
export interface AvailableUpdate {
  key: string;
  kind: "studio" | "keyboard" | "module";
  label: string;
  from: string | null;
  to: string;
}

export interface StudioVersionInfo {
  /** This computer's Keyglass version. */
  installed: string | null;
  /** The newest release, when known. */
  latest: string | null;
  available: boolean;
  /** `inApp`: the Update button installs it. `notify`: the release page has it. */
  mode: HostUpdateSupport["mode"] | null;
  notesUrl: string | null;
}

/**
 * Keyglass's own version and update. The desktop shell's updater is what installs updates, so its
 * answer wins; the daemon's release index stands in when the updater can't say (it failed, or this
 * installation is updated by the system's package manager).
 */
export function studioVersionInfo(
  installed: string | null,
  support: HostUpdateSupport | null,
  flow: HostUpdateState,
  daemon: UpdatesStatus | null,
): StudioVersionInfo {
  const base = {
    installed: installed ?? daemon?.host.installed ?? null,
    mode: support?.mode ?? null,
    notesUrl: daemon?.host.notesUrl ?? null,
  };
  const update = "update" in flow ? flow.update : null;
  if (flow.phase === "upToDate") {
    return {
      ...base,
      installed: base.installed ?? flow.currentVersion,
      latest: base.installed ?? flow.currentVersion,
      available: false,
    };
  }
  if (update?.available && update.version && flow.phase !== "cancelled") {
    return { ...base, installed: base.installed ?? update.currentVersion, latest: update.version, available: true };
  }
  const daemonSays = daemon?.host.state === "updateAvailable" && !!daemon.host.latest;
  return { ...base, latest: daemon?.host.latest ?? null, available: daemonSays };
}

/** Installed, non-built-in modules with the newest version their catalog lists. */
export interface ModuleVersionRow {
  id: string;
  name: string;
  installed: string;
  /** `null` when no catalog this module came from lists it. */
  latest: string | null;
  hasUpdate: boolean;
  /** Moved to another module: updating means migrating, which Manage Modules does. */
  movedTo: string | null;
  info: ModuleUpdateInfo | null;
}

export function moduleVersionRows(
  modules: V2ModuleRecord[],
  updates: ModuleUpdateInfo[] | null,
): { rows: ModuleVersionRow[]; builtIn: number } {
  const byId = new Map((updates ?? []).map((u) => [u.id, u]));
  const rows = modules
    .filter((m) => m.tier !== "bundled")
    .map((m) => {
      const info = byId.get(m.id) ?? null;
      return {
        id: m.id,
        name: m.manifest.name || m.id,
        installed: m.manifest.version,
        latest: info?.available_version ?? null,
        hasUpdate: !!info?.has_update,
        movedTo: info?.moved_to ?? null,
        info,
      };
    })
    .sort((a, b) => Number(b.hasUpdate) - Number(a.hasUpdate) || a.name.localeCompare(b.name));
  return { rows, builtIn: modules.length - rows.length };
}

export function availableUpdates(
  studio: StudioVersionInfo,
  daemon: UpdatesStatus | null,
  modules: ModuleVersionRow[],
): AvailableUpdate[] {
  const out: AvailableUpdate[] = [];
  if (studio.available && studio.latest) {
    out.push({
      key: `studio@${studio.latest}`,
      kind: "studio",
      label: `Keyglass ${studio.latest}`,
      from: studio.installed,
      to: studio.latest,
    });
  }
  for (const c of daemon?.keyboard.components ?? []) {
    if (c.state === "updateAvailable" && c.latest) {
      out.push({
        key: `keyboard:${c.component}@${c.latest}`,
        kind: "keyboard",
        label: `${COMPONENT_LABELS[c.component as KeyboardComponent] ?? c.component} ${c.latest}`,
        from: c.installed,
        to: c.latest,
      });
    }
  }
  for (const m of modules) {
    if (m.hasUpdate && m.latest && !m.movedTo) {
      out.push({
        key: `module:${m.id}@${m.latest}`,
        kind: "module",
        label: `${m.name} ${m.latest}`,
        from: m.installed,
        to: m.latest,
      });
    }
  }
  return out;
}

/** Remembers which updates the person was told about, so each version is announced once. */
export interface NoticeMemory {
  told(): Set<string>;
  remember(keys: string[]): void;
}

const NOTICE_KEY = "keyglass.updates.announced";

export function localNoticeMemory(): NoticeMemory {
  return {
    told: () => {
      try {
        const raw = window.localStorage.getItem(NOTICE_KEY);
        const arr = raw ? (JSON.parse(raw) as unknown) : [];
        return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : []);
      } catch {
        return new Set();
      }
    },
    remember: (keys) => {
      try {
        window.localStorage.setItem(NOTICE_KEY, JSON.stringify(keys));
      } catch {
        // Without storage, updates are announced once per session.
      }
    },
  };
}
