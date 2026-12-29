/**
 * Settings: everything about the app and the keyboard itself rather than the person's modules,
 * in a few sections picked from a row of tabs (like a desktop app's Settings window).
 */
import type React from "react";

export type SettingsSection = "keyboard" | "actuation" | "apps" | "updates" | "about";

export const SETTINGS_SECTIONS: Array<{ id: SettingsSection; label: string }> = [
  { id: "keyboard", label: "Keyboard" },
  { id: "actuation", label: "Hall Actuation" },
  { id: "apps", label: "Apps" },
  { id: "updates", label: "Updates" },
  { id: "about", label: "About" },
];

interface Props {
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  /** Updates available, shown on the Updates tab. */
  updateCount: number;
  /** Apps waiting for an answer, shown on the Apps tab. */
  waitingAppCount: number;
  children: React.ReactNode;
}

export const SettingsView: React.FC<Props> = ({ section, onSection, updateCount, waitingAppCount, children }) => (
  <div className="kg-module-page kg-settings">
    <div className="kg-page-header">
      <div className="kg-page-title-row">
        <h1>Settings</h1>
      </div>
    </div>
    <nav className="kg-settings-tabs" aria-label="Settings sections">
      {SETTINGS_SECTIONS.map((s) => {
        const count = s.id === "updates" ? updateCount : s.id === "apps" ? waitingAppCount : 0;
        return (
          <button
            key={s.id}
            type="button"
            className={`kg-settings-tab ${section === s.id ? "is-active" : ""}`}
            aria-current={section === s.id ? "page" : undefined}
            aria-label={count > 0 ? `${s.label} (${count} ${s.id === "apps" ? "waiting" : "available"})` : undefined}
            onClick={() => onSection(s.id)}
          >
            {s.label}
            {count > 0 && (
              <span className="kg-nav-badge" aria-hidden="true">
                {count}
              </span>
            )}
          </button>
        );
      })}
    </nav>
    {children}
  </div>
);

/** A section's heading row: its name, a short description and any actions. */
export const SettingsSectionHeader: React.FC<{
  title: string;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
}> = ({ title, subtitle, actions }) => (
  <div className="kg-page-header">
    <div className="kg-page-title-row">
      <h2 className="kg-settings-heading">{title}</h2>
      {subtitle && <span className="kg-pill-subtle">{subtitle}</span>}
    </div>
    {actions && <div className="kg-header-actions">{actions}</div>}
  </div>
);
