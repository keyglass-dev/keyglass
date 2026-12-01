/** Settings › About: what Keyglass is, every version, where to learn more, and the licenses. */
import type React from "react";
import type { UpdateCenter } from "../hooks/useUpdateCenter";
import { KeyglassLogo } from "./KeyglassLogo";
import { SettingsSectionHeader } from "./SettingsView";
import { VersionsSummary } from "./VersionsSummary";

const REPO = "https://github.com/keyglass-dev/keyglass";

export const ABOUT_LINKS: Array<{ label: string; url: string; detail: string }> = [
  { label: "Keyglass on GitHub", url: REPO, detail: "Source code, documentation and discussions" },
  { label: "Release notes", url: `${REPO}/releases`, detail: "What changed in each version" },
  { label: "Report a problem", url: `${REPO}/issues`, detail: "Bugs and requests" },
  {
    label: "Licenses & third-party notices",
    url: `${REPO}/blob/main/NOTICE`,
    detail: "Keyglass is MIT or Apache-2.0; the components it includes keep their own licenses",
  },
];

interface Props {
  center: UpdateCenter;
  onOpenUpdates: () => void;
  openUrl: (url: string) => Promise<void>;
}

export const AboutSettings: React.FC<Props> = ({ center, onOpenUpdates, openUrl }) => {
  const version = center.studio.installed;
  return (
    <>
      <SettingsSectionHeader title="About" />
      <section className="kg-calm-card kg-about-card" aria-label="Keyglass Studio">
        <KeyglassLogo size={40} className="kg-about-logo" />
        <div>
          <div className="kg-row-title" style={{ fontSize: 16 }}>
            Keyglass Studio
          </div>
          <div className="kg-muted" style={{ marginTop: 2 }}>
            {version ? `Version ${version}` : "Version not known"} · MIT or Apache-2.0
          </div>
          <p className="kg-muted" style={{ margin: "8px 0 0", lineHeight: 1.5 }}>
            Keyglass is an independent, community-driven open-source modular keyboard software project. It is not
            affiliated with, endorsed by, sponsored by, or an official product of Flux.
          </p>
        </div>
      </section>
      <VersionsSummary center={center} onOpenUpdates={onOpenUpdates} />
      <section className="kg-calm-card" aria-label="Links">
        <div className="kg-row-title">Links</div>
        <ul className="kg-about-links">
          {ABOUT_LINKS.map((l) => (
            <li key={l.url} className="kg-about-link">
              <button type="button" className="kg-link-btn" onClick={() => void openUrl(l.url)}>
                {l.label} <span aria-hidden="true">↗</span>
              </button>
              <span className="kg-muted">{l.detail}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
};
