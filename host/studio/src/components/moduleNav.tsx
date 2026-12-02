import type React from "react";
import type { ModuleCategory, V2ModuleRecord } from "../api/v2Client";

// How Studio lists modules in its sidebar. Every module is described by its own manifest (name,
// category, `ui` fields), so a third-party module is listed exactly like a first-party one. The
// only exceptions are the modules Studio has a dedicated page for (below): Studio owns those pages,
// so it also names, orders, and draws them.

type IconKind = "keymap" | "legends" | "shortcuts" | "streamdeck" | "top-bar" | "profiles" | ModuleCategory | "module";

interface StudioPage {
  label: string;
  icon: IconKind;
}

/**
 * Studio's own pages about the keyboard itself, always at the top of the sidebar whether or not
 * any module is enabled on this computer: the keymap lives on the keyboard, and Key Faces is where
 * the key-face modules below are set up (or turned back on).
 */
export const CORE_PAGES = [
  { page: "keymap", label: "Keymap", icon: "keymap" },
  { page: "key-faces", label: "Key Faces", icon: "legends" },
] as const satisfies ReadonlyArray<{ page: string } & StudioPage>;

export type CorePage = (typeof CORE_PAGES)[number]["page"];

/** Where each key-face module is set up: a core page, and its section there. */
export const KEY_FACE_MODULES: Readonly<Record<string, { page: CorePage; section?: KeyFacesSection }>> = {
  "keys-keymap": { page: "keymap" },
  "keys-custom": { page: "key-faces", section: "looks" },
  "keys-shortcuts": { page: "key-faces", section: "shortcuts" },
};

/** The two sections of the Key Faces page, one per module underneath. */
export type KeyFacesSection = "looks" | "shortcuts";

/**
 * The modules that put any face on the keys at all: `keys-renderer` draws every key face (the
 * keymap's, custom rules', shortcut hints'), and `keys-keymap` provides the legends themselves.
 * Studio doesn't offer turning them off; if a setup has them off, Studio says so and offers to
 * turn them back on.
 */
export const KEY_FACE_FOUNDATION: readonly string[] = ["keys-renderer", "keys-keymap"];

export function isKeyFaceFoundation(moduleId: string): boolean {
  return KEY_FACE_FOUNDATION.includes(moduleId);
}

/** Modules with a page built into Studio, in the order they lead the module list. */
export const STUDIO_PAGES: Readonly<Record<string, StudioPage>> = {
  profiles: { label: "Profiles", icon: "profiles" },
  "streamdeck-bridge": { label: "Stream Deck", icon: "streamdeck" },
  "dock-top-bar": { label: "Top Bar & Attachments", icon: "top-bar" },
};

const STUDIO_PAGE_ORDER = Object.keys(STUDIO_PAGES);

/**
 * Modules that aren't listed on their own: the key-face modules (set up on the core pages above)
 * and `keys-renderer`, which only serves them and has nothing for a person to open.
 */
const NOT_LISTED = new Set(["keys-renderer", ...Object.keys(KEY_FACE_MODULES)]);

const CATEGORY_ORDER: Readonly<Record<ModuleCategory, number>> = {
  background: 0,
  effect: 1,
  widget: 2,
  host_service: 3,
  companion: 4,
};

export function hasStudioPage(moduleId: string): boolean {
  return Object.hasOwn(STUDIO_PAGES, moduleId) || Object.hasOwn(KEY_FACE_MODULES, moduleId);
}

/** The name a module goes by in Studio's navigation. */
export function moduleLabel(m: V2ModuleRecord): string {
  return STUDIO_PAGES[m.id]?.label ?? (m.manifest.ui?.top_tab_label || m.manifest.name);
}

/**
 * The enabled modules a person can open, in sidebar order (after the core pages): Studio's own
 * module pages first, then every other module grouped by manifest category, then by the manifest's `ui.top_tab_order` and label.
 */
export function sidebarModules(modules: readonly V2ModuleRecord[]): V2ModuleRecord[] {
  const rank = (m: V2ModuleRecord): [number, number, number] => {
    const page = STUDIO_PAGE_ORDER.indexOf(m.id);
    if (page >= 0) return [0, page, 0];
    return [
      1,
      CATEGORY_ORDER[m.manifest.category] ?? Object.keys(CATEGORY_ORDER).length,
      m.manifest.ui?.top_tab_order ?? 50,
    ];
  };
  return modules
    .filter((m) => m.state.enabled && !NOT_LISTED.has(m.id))
    .map((m) => ({ m, rank: rank(m), label: moduleLabel(m) }))
    .sort((a, b) => {
      for (let i = 0; i < a.rank.length; i++) {
        if (a.rank[i] !== b.rank[i]) return a.rank[i] - b.rank[i];
      }
      return a.label.localeCompare(b.label);
    })
    .map(({ m }) => m);
}

const ICON_PATHS: Readonly<Record<IconKind, React.ReactNode>> = {
  keymap: (
    <>
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 13h10" />
    </>
  ),
  legends: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m21 15-5-5L5 21" />
    </>
  ),
  shortcuts: (
    <path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z" />
  ),
  streamdeck: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 8h2v2H7zM11 8h2v2h-2zM15 8h2v2h-2zM7 14h2v2H7zM11 14h2v2h-2zM15 14h2v2h-2z" />
    </>
  ),
  "top-bar": (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 10h18M9 4v6M15 4v6" />
    </>
  ),
  profiles: (
    <>
      <path d="m12 3 9 5-9 5-9-5 9-5Z" />
      <path d="m3 13 9 5 9-5" />
    </>
  ),
  background: (
    <>
      <path d="M2 12c2-3 4-3 6 0s4 3 6 0 4-3 6 0" />
      <path d="M2 17c2-3 4-3 6 0s4 3 6 0 4-3 6 0" />
    </>
  ),
  effect: (
    <>
      <circle cx="12" cy="12" r="3" />
      <circle cx="12" cy="12" r="8" strokeDasharray="3 3" />
    </>
  ),
  widget: (
    <>
      <rect x="2" y="7" width="20" height="10" rx="2" />
      <path d="M8 7v10M16 7v10" />
    </>
  ),
  host_service: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
  companion: <path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12Z" />,
  module: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <circle cx="12" cy="12" r="2.5" />
    </>
  ),
};

/** A decorative glyph for a module; the label next to it carries the meaning. */
export const ModuleIcon: React.FC<{ mod: V2ModuleRecord }> = ({ mod }) => (
  <NavIcon kind={STUDIO_PAGES[mod.id]?.icon ?? mod.manifest.category ?? "module"} />
);

/** A decorative glyph for a sidebar entry. */
export const NavIcon: React.FC<{ kind: IconKind }> = ({ kind }) => {
  return (
    <svg
      aria-hidden="true"
      width={15}
      height={15}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ICON_PATHS[kind] ?? ICON_PATHS.module}
    </svg>
  );
};
