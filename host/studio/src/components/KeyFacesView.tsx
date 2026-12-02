import type React from "react";
import { useState } from "react";
import { toDaemonError } from "../api/daemonError";
import { type V2ModuleRecord, v2Client } from "../api/v2Client";
import type { KeyFacesSection } from "./moduleNav";
import { useNotify } from "./Notifications";

// The Key Faces page: what keys show, and when. Two modules stay separate underneath (they're
// separate on the keyboard), one section each: your own rules (`keys-custom`) and the shortcut
// hints shown while a modifier is held (`keys-shortcuts`).

export const KEY_FACES_SECTIONS: ReadonlyArray<{ id: KeyFacesSection; label: string; moduleId: string }> = [
  { id: "looks", label: "Your key looks", moduleId: "keys-custom" },
  { id: "shortcuts", label: "Shortcut hints while holding modifiers", moduleId: "keys-shortcuts" },
];

interface KeyFacesViewProps {
  section: KeyFacesSection;
  onSection: (section: KeyFacesSection) => void;
  modules: readonly V2ModuleRecord[];
  onModulesChanged: () => Promise<void> | void;
  /** The section bodies. */
  looks: React.ReactNode;
  shortcuts: React.ReactNode;
}

export const KeyFacesView: React.FC<KeyFacesViewProps> = ({
  section,
  onSection,
  modules,
  onModulesChanged,
  looks,
  shortcuts,
}) => {
  const current = KEY_FACES_SECTIONS.find((s) => s.id === section) ?? KEY_FACES_SECTIONS[0];
  const tabId = (id: KeyFacesSection) => `kg-key-faces-tab-${id}`;
  return (
    <div className="kg-module-page">
      <div className="kg-page-header">
        <div className="kg-page-title-row">
          <h1>Key Faces</h1>
          <span className="kg-pill-subtle">What each key shows, and when</span>
        </div>
      </div>
      <div className="kg-segmented" role="tablist" aria-label="Key Faces sections">
        {KEY_FACES_SECTIONS.map((s) => (
          <button
            key={s.id}
            id={tabId(s.id)}
            type="button"
            role="tab"
            aria-selected={s.id === current.id}
            aria-controls="kg-key-faces-panel"
            className={`kg-seg-btn ${s.id === current.id ? "is-active" : ""}`}
            onClick={() => onSection(s.id)}
          >
            {s.label}
          </button>
        ))}
      </div>
      <section id="kg-key-faces-panel" role="tabpanel" aria-labelledby={tabId(current.id)}>
        {current.id === "shortcuts" && (
          <ModuleOffNotice
            mod={modules.find((m) => m.id === current.moduleId)}
            what="Shortcut hints are off on this computer, so holding a modifier doesn’t show them."
            onChanged={onModulesChanged}
          />
        )}
        {current.id === "looks" ? looks : shortcuts}
      </section>
    </div>
  );
};

/** Says a section's module is turned off, and turns it back on. */
const ModuleOffNotice: React.FC<{
  mod: V2ModuleRecord | undefined;
  what: string;
  onChanged: () => Promise<void> | void;
}> = ({ mod, what, onChanged }) => {
  const notify = useNotify();
  const [busy, setBusy] = useState(false);
  if (!mod || mod.state.enabled) return null;
  const turnOn = async () => {
    setBusy(true);
    try {
      await v2Client.updateModuleState(mod.id, { enabled: true });
      await onChanged();
    } catch (err) {
      notify({ kind: "error", title: `Couldn’t turn on ${mod.manifest.name}.`, detail: toDaemonError(err).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="notice notice-warn" role="status" style={{ display: "flex", alignItems: "center", gap: 10 }}>
      <span style={{ flex: 1 }}>{what}</span>
      <button type="button" className="kg-btn-primary" disabled={busy} onClick={() => void turnOn()}>
        Turn on
      </button>
    </div>
  );
};
