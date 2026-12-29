/** Settings › Apps: which apps on this computer may use the third-party app API, and for what. */
import type React from "react";
import { useEffect, useState } from "react";
import { toDaemonError } from "../api/daemonError";
import type { Registrations, ThirdPartyClient, ThirdPartySettings } from "../api/thirdParty";
import { useNotify } from "./Notifications";
import { SettingsSectionHeader } from "./SettingsView";

const PERMISSIONS = [
  { key: "saveToKeyboard", label: "Save to the keyboard", hint: "Write the current settings to the keyboard" },
  { key: "import", label: "Import settings", hint: "Import setting files into Keyglass" },
  { key: "profileChange", label: "Switch profiles", hint: "Change the active profile" },
  { key: "shortcutChange", label: "Switch shortcut sets", hint: "Show the shortcuts for the app in use" },
  { key: "mosaicChange", label: "Add and update tiles", hint: "Create and update tiles in the top bar" },
] as const satisfies ReadonlyArray<{ key: keyof ThirdPartySettings; label: string; hint: string }>;

const AppList: React.FC<{
  title: string;
  empty: string;
  apps: ReadonlyArray<{ id: string; name: string; actions: React.ReactNode }>;
}> = ({ title, empty, apps }) => (
  <section className="kg-calm-card" aria-label={title}>
    <div className="kg-row-title">{title}</div>
    {apps.length === 0 ? (
      <p className="kg-muted kg-app-list">{empty}</p>
    ) : (
      <ul className="kg-app-list">
        {apps.map((a) => (
          <li key={a.id} className="kg-calm-row" aria-label={a.name}>
            <span className="kg-setting-label">{a.name}</span>
            <span className="kg-app-actions">{a.actions}</span>
          </li>
        ))}
      </ul>
    )}
  </section>
);

interface Props {
  client: ThirdPartyClient;
  apps: Registrations | null;
  onChanged: () => Promise<void>;
}

export const AppsSettings: React.FC<Props> = ({ client, apps, onChanged }) => {
  const notify = useNotify();
  const [settings, setSettings] = useState<ThirdPartySettings | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void client
      .getSettings()
      .then((s) => {
        if (alive) setSettings(s);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [client]);

  const run = async (failure: string, fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify({ kind: "error", title: failure, detail: toDaemonError(e).message });
    }
    await onChanged();
    setBusy(false);
  };

  const decide = (id: string, app: string, decision: "approve" | "deny") =>
    run(`Couldn’t answer ${app}.`, async () => {
      await client.decide(id, decision);
      notify({
        kind: "success",
        title: decision === "approve" ? `${app} can use your keyboard` : `${app} was denied`,
      });
    });

  const remove = (app: string) =>
    run(`Couldn’t remove access for ${app}.`, async () => {
      await client.revoke(app, false);
      notify({ kind: "success", title: `${app} no longer has access`, detail: "It can ask again." });
    });

  const change = (patch: Partial<ThirdPartySettings>) =>
    run("Couldn’t change what apps may do.", async () => {
      const reply = await client.putSettings(patch);
      setSettings(reply.settings);
      if (reply.discoveryWriteFailures.length > 0) {
        notify({
          kind: "warning",
          title: "Apps may not see this change",
          detail: `Keyglass couldn’t update: ${reply.discoveryWriteFailures.join("; ")}`,
        });
      }
    });

  return (
    <>
      <SettingsSectionHeader title="Apps" subtitle="Apps on this computer that use your keyboard" />
      {apps ? (
        <>
          <AppList
            title="Waiting for your answer"
            empty="No app is asking for access."
            apps={apps.pending.map((p) => ({
              id: p.id,
              name: p.app,
              actions: (
                <>
                  <button
                    type="button"
                    className="kg-btn-ghost"
                    disabled={busy}
                    onClick={() => void decide(p.id, p.app, "deny")}
                  >
                    Deny
                  </button>
                  <button
                    type="button"
                    className="kg-btn-primary"
                    disabled={busy}
                    onClick={() => void decide(p.id, p.app, "approve")}
                  >
                    Allow
                  </button>
                </>
              ),
            }))}
          />
          <AppList
            title="Allowed"
            empty="No app has access."
            apps={apps.approved.map((a) => ({
              id: a.app,
              name: a.app,
              actions: (
                <button type="button" className="kg-btn-ghost" disabled={busy} onClick={() => void remove(a.app)}>
                  Remove access
                </button>
              ),
            }))}
          />
          <AppList
            title="Denied"
            empty="No app is denied."
            apps={apps.denied.map((d) => ({
              id: d.app,
              name: d.app,
              actions: (
                <button
                  type="button"
                  className="kg-btn-ghost"
                  disabled={busy}
                  onClick={() =>
                    void run(`Couldn’t change ${d.app}.`, async () => {
                      await client.forgetDenied(d.app);
                    })
                  }
                >
                  Let it ask again
                </button>
              ),
            }))}
          />
        </>
      ) : (
        <p className="kg-muted">Couldn’t read which apps have access.</p>
      )}
      {settings && (
        <section className="kg-calm-card" aria-label="Permissions">
          <div className="kg-row-title">Permissions</div>
          <label className="kg-app-permission">
            <input
              type="checkbox"
              checked={settings.apiActive}
              disabled={busy}
              onChange={(e) => void change({ apiActive: e.target.checked })}
            />
            <span className="kg-setting-label">Let apps use your keyboard</span>
            <span className="kg-muted">When this is off, no app can connect, including allowed ones</span>
          </label>
          <fieldset className="kg-app-permissions" disabled={!settings.apiActive || busy}>
            <legend className="kg-muted">Allowed apps may:</legend>
            {PERMISSIONS.map((p) => (
              <label key={p.key} className="kg-app-permission">
                <input
                  type="checkbox"
                  checked={settings[p.key]}
                  onChange={(e) => void change({ [p.key]: e.target.checked })}
                />
                <span className="kg-setting-label">{p.label}</span>
                <span className="kg-muted">{p.hint}</span>
              </label>
            ))}
          </fieldset>
        </section>
      )}
    </>
  );
};
