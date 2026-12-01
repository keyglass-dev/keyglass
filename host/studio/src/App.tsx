import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DaemonClient } from "./api/daemonClient";
import { createDaemonClient } from "./api/daemonClient";
import { toDaemonError } from "./api/daemonError";
import { keyboardSyncState } from "./api/keyboardSync";
import { createStudioServices, type StudioServices } from "./api/services";
import {
  type ActiveProfileState,
  type CopyChoices,
  type KeyboardSetupOrigin,
  type SetupModuleNeed,
  type V2ModuleRecord,
  v2Client,
} from "./api/v2Client";
import { AboutSettings } from "./components/AboutSettings";
import { ActuationPanel } from "./components/ActuationPanel";
import { CopyFromKeyboardDialog } from "./components/CopyFromKeyboardDialog";
import { DevicePanel } from "./components/DevicePanel";
import { HomeView } from "./components/HomeView";
import { KeyboardSetupBanner } from "./components/KeyboardSetupBanner";
import type { SurfaceKeyGeom } from "./components/KeyboardSurface";
import { KeyboardSyncCard, KeyboardSyncControl } from "./components/KeyboardSyncControl";
import { KeycapsTab } from "./components/KeycapsTab";
import { ModuleStoreView } from "./components/ModuleStoreView";
import { ModuleView } from "./components/ModuleView";
import { hasStudioPage, ModuleIcon, moduleLabel, sidebarModules } from "./components/moduleNav";
import { ProfilesView } from "./components/ProfilesView";
import { QmkKeymapView } from "./components/QmkKeymapView";
import { type SettingsSection, SettingsSectionHeader, SettingsView } from "./components/SettingsView";
import { SetupModulesDialog } from "./components/SetupModulesDialog";
import { ShortcutsProfilesPanel } from "./components/ShortcutsProfilesPanel";
import { StreamDeckView } from "./components/StreamDeckView";
import { TopBarDockTab } from "./components/TopBarDockTab";
import { UpdatesView } from "./components/UpdatesView";
import { type UpdateCenterOptions, useUpdateCenter } from "./hooks/useUpdateCenter";
import type { AssetCatalog, DeviceStatus, KeyglassConfig, PreviewKeyRect } from "./types/keyglass";
import { isKeyboardConnected, PLACEHOLDER_CONFIG } from "./types/keyglass";

export type StudioView =
  | { kind: "home" }
  | { kind: "module"; moduleId: string; focusKey?: number | null; focusProfileId?: string | null }
  /** Manage Modules: install, update, turn on and remove modules. */
  | { kind: "store" }
  | { kind: "settings"; section: SettingsSection };

/**
 * What a launcher's `--page` or an app-menu item asks for (see `src-tauri/src/navigation.rs`).
 * `settings` is Settings at the section last shown; `check-updates` also checks right away.
 */
interface PageRequest {
  /** `"settings"`: Settings at the section shown last. */
  view: StudioView | "settings";
  checkUpdates?: boolean;
}

function pageRequest(page: string): PageRequest | null {
  const settings = (section: SettingsSection): PageRequest => ({ view: { kind: "settings", section } });
  switch (page) {
    case "settings":
      return { view: "settings" };
    case "updates":
      return settings("updates");
    case "check-updates":
      return { ...settings("updates"), checkUpdates: true };
    case "about":
      return settings("about");
    case "keyboard":
    case "firmware":
      return settings("keyboard");
    case "actuation":
      return settings("actuation");
    case "keymap":
      return { view: { kind: "module", moduleId: "keys-keymap" } };
    case "profiles":
    case "named_profiles":
      return { view: { kind: "module", moduleId: "profiles" } };
    default:
      return null;
  }
}

/** Identifies one sync's setup on the keyboard, so "Not now" applies to that setup only. */
function setupSignature(o: KeyboardSetupOrigin): string {
  const r = o.remote;
  return r ? `${r.host_id}:${r.setup_sha256 || r.state_sha256}:${r.synced_at_ms}` : "";
}

interface AppProps {
  client?: DaemonClient;
  initialConfig?: KeyglassConfig;
  platform?: string;
  services?: StudioServices;
  updateOptions?: UpdateCenterOptions;
}

export const App: React.FC<AppProps> = ({
  client: injectedClient,
  initialConfig,
  platform,
  services: injectedServices,
  updateOptions,
}) => {
  const [client] = useState<DaemonClient>(() => injectedClient ?? createDaemonClient());
  const [services] = useState<StudioServices>(() => injectedServices ?? createStudioServices());
  const [view, setView] = useState<StudioView>({ kind: "home" });
  const [modules, setModules] = useState<V2ModuleRecord[]>([]);
  const [geomKeys, setGeomKeys] = useState<SurfaceKeyGeom[]>([]);
  const [v2UsbProtocol, setV2UsbProtocol] = useState<string>("offline");
  const [config, setConfig] = useState<KeyglassConfig>(initialConfig ?? PLACEHOLDER_CONFIG);
  const [status, setStatus] = useState<DeviceStatus | null>(null);
  const [catalog, setCatalog] = useState<AssetCatalog | null>(null);
  const [previewRects, setPreviewRects] = useState<PreviewKeyRect[]>([]);
  const [selectedKeyIndex, setSelectedKeyIndex] = useState<number | null>(0);
  const [syncing, setSyncing] = useState(false);
  const [syncConflict, setSyncConflict] = useState<{
    remoteHost: string;
    enabledCount: number;
    bgMedia?: string | null;
  } | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [moduleReview, setModuleReview] = useState<{
    modules: SetupModuleNeed[];
    generation: number;
    setupId?: string;
  } | null>(null);
  // A slow startup check must not interrupt a newer keyboard copy.
  const localCheckGeneration = useRef(0);
  const [confirmCopyFromKeyboard, setConfirmCopyFromKeyboard] = useState(false);
  const [previewTick, setPreviewTick] = useState(0);
  const [activeProfile, setActiveProfile] = useState<ActiveProfileState | null>(null);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [htmlSdPlugins, setHtmlSdPlugins] = useState<Array<{ id: string; url: string }>>([]);
  const configRef = useRef<KeyglassConfig>(config);
  const modulesRevRef = useRef<number | null>(null);
  configRef.current = config;

  const refreshActiveProfile = useCallback(async () => {
    try {
      const res = await v2Client.getProfiles();
      if (res?.active) setActiveProfile(res.active);
    } catch {
      // daemon may still be starting
    }
  }, []);

  useEffect(() => {
    void refreshActiveProfile();
    const id = window.setInterval(() => void refreshActiveProfile(), 3000);
    return () => window.clearInterval(id);
  }, [refreshActiveProfile]);

  // Keep any imported HTML/JS `.sdPlugin` runtimes (like Task Timer's `index.html`) alive inside
  // hidden WebView iframes so they register on `sd_host.py`'s WebSocket server & update keycaps live!
  useEffect(() => {
    let alive = true;
    const syncHtmlPlugins = async () => {
      try {
        const sd = await v2Client.getStreamDeckState();
        const wsPort = sd.ws_port ?? 0;
        if (!alive || wsPort <= 0) return;
        const needed = new Set(sd.buttons.map((b) => b.plugin_id));
        const htmlPlugs = sd.plugins.flatMap((p) =>
          needed.has(p.id) && typeof p.code_path === "string" && /\.(html?|HTML?)$/.test(p.code_path)
            ? [{ id: p.id, codePath: p.code_path }]
            : [],
        );
        const urls = await Promise.all(
          htmlPlugs.map(async (p) => ({
            id: `${p.id}:${wsPort}`,
            url: await v2Client.getStreamDeckPluginUrl(p.id, p.codePath, wsPort),
          })),
        );
        if (alive) {
          setHtmlSdPlugins((prev) => {
            const prevSig = prev.map((x) => x.id).join(",");
            const nextSig = urls.map((x) => x.id).join(",");
            return prevSig === nextSig ? prev : urls;
          });
        }
      } catch {
        // ignore when streamdeck-bridge is disabled
      }
    };
    void syncHtmlPlugins();
    const id = window.setInterval(() => void syncHtmlPlugins(), 4000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const refreshModules = useCallback(async () => {
    try {
      const res = await v2Client.listModules();
      modulesRevRef.current = res.modules_rev;
      setModules(res.modules);
      setPreviewTick((t) => t + 1);
    } catch {
      // daemon may still be starting
    }
  }, []);

  const loadGeometry = useCallback(async () => {
    try {
      const res = await v2Client.getBusRetained("keyboard/geometry");
      const g = res.messages[0]?.payload as
        | {
            keys?: Array<{
              key_index?: number;
              index?: number;
              row: number;
              col: number;
              center_x: number;
              center_y: number;
              rect: { x: number; y: number; w: number; h: number };
            }>;
          }
        | undefined;
      if (Array.isArray(g?.keys) && g.keys.length > 0) {
        // Normalize Rust `key_index` field -> `index` so clicking selects ONLY the single clicked key!
        setGeomKeys(
          g.keys.map((k, idx) => ({
            index: typeof k.key_index === "number" ? k.key_index : typeof k.index === "number" ? k.index : idx,
            row: k.row,
            col: k.col,
            center_x: k.center_x,
            center_y: k.center_y,
            rect: k.rect,
          })),
        );
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshModules();
    void loadGeometry();
    void client
      .getConfig()
      .then((c) => setConfig(c))
      .catch(() => {});
    void client
      .getAssetsCatalog()
      .then((c) => setCatalog(c))
      .catch(() => {});
    void client
      .getPreviewRects("ansi")
      .then((r) => setPreviewRects(r))
      .catch(() => {});
  }, [client, refreshModules, loadGeometry]);

  useEffect(() => {
    if (geomKeys.length > 0) return;
    let alive = true;
    const retry = () => {
      if (!alive) return;
      void loadGeometry();
    };
    const id = window.setInterval(retry, 1500);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [geomKeys.length, loadGeometry]);

  useEffect(() => {
    let alive = true;
    let daemonPid: number | undefined;
    const poll = () => {
      void v2Client
        .getStatus()
        .then((s) => {
          if (!alive) return;
          if (s.usb_protocol) setV2UsbProtocol(s.usb_protocol);
          // CLI/API edits change the same daemon state as Studio's own controls.
          // A restarted daemon can reuse a revision number, so check its PID too.
          const daemonChanged = daemonPid !== undefined && daemonPid !== s.pid;
          if (daemonPid !== s.pid) {
            const generation = ++localCheckGeneration.current;
            void v2Client
              .checkLocalSetupModules()
              .then(({ missing_modules }) => {
                if (alive && generation === localCheckGeneration.current && missing_modules.length) {
                  setModuleReview((current) => current ?? { modules: missing_modules, generation });
                }
              })
              .catch(() => {});
          }
          daemonPid = s.pid;
          if (daemonChanged) modulesRevRef.current = null;
          if (modulesRevRef.current !== s.modules_rev) void refreshModules();
        })
        .catch(() => {});
      void client
        .getStatus()
        .then((s) => {
          if (alive) setStatus(s);
        })
        .catch(() => {});
    };
    poll();
    const id = window.setInterval(poll, 3000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [client, refreshModules]);

  const keyboardConnected = v2UsbProtocol === "ofv2" || isKeyboardConnected(status);

  const updates = useUpdateCenter(services, modules, updateOptions);
  const refreshUpdates = updates.refresh;
  const dismissUpdateNotice = updates.dismissNotice;
  const checkUpdatesNow = updates.checkNow;
  const viewingUpdates = view.kind === "settings" && view.section === "updates";
  useEffect(() => {
    if (viewingUpdates) dismissUpdateNotice();
  }, [viewingUpdates, dismissUpdateNotice]);

  // Settings opens at the section shown last, like a desktop app's Settings window.
  const lastSettingsRef = useRef<SettingsSection>("keyboard");
  const shownSection = view.kind === "settings" ? view.section : null;
  useEffect(() => {
    if (shownSection) lastSettingsRef.current = shownSection;
  }, [shownSection]);
  const openSettings = useCallback((section?: SettingsSection) => {
    setView({ kind: "settings", section: section ?? lastSettingsRef.current });
  }, []);

  // The tray's `--page`, a second launch and the macOS app menu (About, Check for Updates…,
  // Settings…) all arrive here.
  const handlePage = useCallback(
    (page: string) => {
      const req = pageRequest(page);
      if (!req) return;
      if (req.view === "settings") openSettings();
      else setView(req.view);
      if (req.checkUpdates) void checkUpdatesNow();
    },
    [openSettings, checkUpdatesNow],
  );

  useEffect(() => {
    let alive = true;
    void services.navigation.initialPage().then((p) => {
      if (alive && p) handlePage(p);
    });
    const off = services.navigation.subscribe(handlePage);
    return () => {
      alive = false;
      off();
    };
  }, [services, handlePage]);

  // Cmd+, (Ctrl+, elsewhere) opens Settings, as in most desktop apps. On macOS the app menu's
  // Settings… item carries the same shortcut; opening Settings twice is harmless.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "," && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        openSettings();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSettings]);

  // When the keyboard connects (or Studio opens with it connected), find out whose setup it holds:
  // the sidebar's sync status shows it, and the banner offers a setup another computer synced that
  // this one hasn't caught up with (until "Not now" for that setup).
  const [syncOrigin, setSyncOrigin] = useState<KeyboardSetupOrigin | null>(null);
  const [dismissedSetup, setDismissedSetup] = useState<string | null>(null);
  const checkSetupOrigin = useCallback(async (): Promise<boolean> => {
    try {
      setSyncOrigin(await v2Client.checkKeyboardSync());
      return true;
    } catch {
      return false;
    }
  }, []);
  const setupOrigin =
    syncOrigin &&
    (syncOrigin.from_other_computer ?? syncOrigin.conflict) &&
    setupSignature(syncOrigin) !== dismissedSetup
      ? syncOrigin
      : null;

  useEffect(() => {
    if (!keyboardConnected) {
      setSyncOrigin(null);
      setDismissedSetup(null);
      return;
    }
    void refreshUpdates();
    let alive = true;
    let timer: number | undefined;
    // The keyboard's files may not be readable the moment it appears; try a few times.
    const attempt = (left: number) => {
      void checkSetupOrigin().then((ok) => {
        if (!ok && alive && left > 0) timer = window.setTimeout(() => attempt(left - 1), 4000);
      });
    };
    attempt(3);
    // Keep the sidebar's "up to date on keyboard / changes not on keyboard" current as settings
    // change here or another computer syncs.
    const poll = window.setInterval(() => void checkSetupOrigin(), 15000);
    return () => {
      alive = false;
      window.clearInterval(poll);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [keyboardConnected, checkSetupOrigin, refreshUpdates]);

  const handleKeepLocalSetup = async () => {
    try {
      setSyncOrigin(await v2Client.keepLocalSetup());
      setToastMsg("Keeping this computer's setup. The next sync replaces the one on the keyboard.");
    } catch (err) {
      setToastMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const pushConfigPatch = useCallback(
    async (patch: Partial<KeyglassConfig>) => {
      const next = { ...configRef.current, ...patch };
      setConfig(next);
      try {
        await client.updateConfig(patch);
      } catch (err) {
        setToastMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [client],
  );

  const runKeyboardPush = async (force: boolean) => {
    setSyncing(true);
    setToastMsg(null);
    try {
      const res = await v2Client.syncToKeyboard(force);
      if (!res.ok || res.persisted_verified === false) {
        setToastMsg(res.persisted_error ?? "Couldn't verify the settings on the keyboard.");
        return;
      }
      if (res.persisted_verified !== true) {
        setToastMsg(`Sent ${res.uploaded_files.length} files; not verified on the keyboard.`);
        return;
      }
      void checkSetupOrigin();
      const changed = `${res.uploaded_files.length} sent, ${res.skipped_unchanged ?? 0} unchanged`;
      if (res.runtime_applied === true) {
        setToastMsg(`Settings active on keyboard (${changed}).`);
      } else {
        setToastMsg(`Settings verified on keyboard; display activation not confirmed (${changed}).`);
      }
    } catch (err) {
      setToastMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleAdoptFromKeyboard = async (choices?: CopyChoices) => {
    const generation = ++localCheckGeneration.current;
    setSyncConflict(null);
    setConfirmCopyFromKeyboard(false);
    setSyncing(true);
    setToastMsg(choices ? "Applying keyboard settings…" : "Checking which modules this setup needs…");
    try {
      const adopted = await v2Client.adoptFromKeyboard(choices);
      if (!adopted.ok) {
        setModuleReview({ modules: adopted.missing_modules, generation, setupId: adopted.setup_id });
        setToastMsg(null);
        return;
      }
      setModuleReview(null);
      void checkSetupOrigin();
      await refreshModules();
      await refreshActiveProfile();
      const media = adopted.downloaded_media.length;
      const skipped = adopted.skipped_modules ?? [];
      const warnings = adopted.warnings ?? [];
      setToastMsg(
        `Copied keyboard setup onto this computer (${adopted.enabled_modules} active${media ? ` · downloaded ${media} media` : ""}).${
          skipped.length ? ` Left off: ${skipped.join(", ")}.` : ""
        }${warnings.length ? ` Not copied: ${warnings.join("; ")}` : ""}`,
      );
    } catch (err) {
      setModuleReview(null);
      setToastMsg(toDaemonError(err).message);
    } finally {
      setSyncing(false);
    }
  };

  const handleSyncToKeyboard = async () => {
    setSyncing(true);
    setToastMsg(null);
    try {
      const chk = await v2Client.checkKeyboardSync().catch(() => null);
      if (chk?.conflict && chk.remote) {
        setSyncConflict({
          remoteHost: chk.remote.host_name || chk.remote.host_id,
          enabledCount: chk.remote.enabled_modules.length,
          bgMedia: chk.remote.bg_media,
        });
        setSyncing(false);
        return;
      }
    } catch {
      // fall through to normal sync
    }
    await runKeyboardPush(false);
  };

  const syncState = keyboardSyncState(keyboardConnected, syncOrigin);

  // The sidebar lists only the modules the person has turned on.
  const navModules = useMemo(() => sidebarModules(modules), [modules]);

  const activeMod = useMemo(() => {
    if (view.kind !== "module") return null;
    return modules.find((m) => m.id === view.moduleId) ?? null;
  }, [view, modules]);

  const openModule = (moduleId: string, focusKey?: number) => {
    setView({ kind: "module", moduleId, focusKey: focusKey ?? null });
  };

  return (
    <div className="kg-shell">
      {/* Ultra-Calm Narrow Thin-Shell Left Sidebar (5a / 5b) */}
      <aside className="kg-sidebar" aria-label="Keyglass Modules">
        <button
          type="button"
          className={`kg-brand-pill ${view.kind === "home" ? "is-active" : ""}`}
          onClick={() => setView({ kind: "home" })}
          title="Return to live keyboard overview"
        >
          <span className="kg-brand-icon">◇</span>
          <span className="kg-brand-name">Keyglass</span>
          <span className={`kg-conn-dot ${keyboardConnected ? "is-on" : ""}`} />
          <span className={`kg-conn-text ${keyboardConnected ? "is-on" : ""}`}>
            {keyboardConnected ? "Connected" : "Offline"}
          </span>
        </button>

        <div className="kg-sidebar-section-header">
          <span className="kg-sidebar-section-label">Modules</span>
          <button
            type="button"
            className={`kg-sidebar-manage-btn ${view.kind === "store" ? "is-active" : ""}`}
            onClick={() => setView({ kind: "store" })}
            title="Manage, install, update, or remove modules"
          >
            + Manage
          </button>
        </div>
        <nav className="kg-module-nav">
          {navModules.map((m) => {
            const isSel = view.kind === "module" && view.moduleId === m.id;
            return (
              <button
                key={m.id}
                type="button"
                className={`kg-nav-item ${isSel ? "is-active" : ""}`}
                onClick={() => openModule(m.id)}
              >
                <span className="kg-nav-glyph">
                  <ModuleIcon mod={m} />
                </span>
                <span className="kg-nav-label">{moduleLabel(m)}</span>
                {!m.healthy && <span className="kg-err-dot" title={m.last_error ?? "Module error"} />}
              </button>
            );
          })}
        </nav>

        <div className="kg-sidebar-footer" style={{ position: "relative" }}>
          {activeProfile &&
            (() => {
              const stack = activeProfile.stack ?? [];
              const osLayer = stack.find((s) => s.scope === "os");
              const appLayer = [...stack].reverse().find((s) => s.scope === "app");
              const hostLayer = stack.find((s) => s.scope === "host");
              const osLabel =
                osLayer?.name ??
                (activeProfile.host?.os === "windows"
                  ? "Windows"
                  : activeProfile.host?.os === "macos"
                    ? "macOS"
                    : activeProfile.host?.os || "Desktop");
              const layerSuffix = activeProfile.qmk_layer != null ? ` (L${activeProfile.qmk_layer})` : "";
              const chipText = activeProfile.manual_override
                ? `📌 ${activeProfile.profile_name}${layerSuffix}`
                : appLayer
                  ? `${appLayer.name} · ${osLabel}${layerSuffix}`
                  : hostLayer
                    ? `${hostLayer.name} · ${osLabel}${layerSuffix}`
                    : `${osLabel}${layerSuffix} · Shared`;
              return (
                <div style={{ marginBottom: 6 }}>
                  {profileMenuOpen && (
                    <div
                      className="kg-calm-card"
                      style={{
                        position: "absolute",
                        left: 8,
                        right: 8,
                        bottom: "calc(100% + 6px)",
                        zIndex: 40,
                        padding: 10,
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                        boxShadow: "0 12px 32px rgba(0, 0, 0, 0.55)",
                        borderColor: "rgba(92, 225, 255, 0.28)",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span
                          className="kg-muted"
                          style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em" }}
                        >
                          {activeProfile.manual_override ? "Pinned Overlay Stack" : "Live Overlay Stack"}
                        </span>
                        <button
                          type="button"
                          className="kg-btn-ghost"
                          style={{ padding: "1px 6px", fontSize: 10 }}
                          onClick={() => setProfileMenuOpen(false)}
                        >
                          ✕
                        </button>
                      </div>
                      {stack.map((layer, idx) => (
                        <button
                          key={`${layer.scope}-${layer.id}`}
                          type="button"
                          className="kg-nav-item"
                          style={{ padding: "5px 8px", textAlign: "left" }}
                          onClick={() => {
                            setProfileMenuOpen(false);
                            setView({ kind: "module", moduleId: "profiles", focusProfileId: layer.id });
                          }}
                        >
                          <span style={{ flex: 1 }}>
                            <div style={{ fontSize: 12, fontWeight: 600 }}>
                              {idx > 0 ? "↳ " : ""}
                              {layer.pinned ? "📌 " : ""}
                              {layer.name}
                            </div>
                            <div className="kg-muted" style={{ fontSize: 10 }}>
                              {layer.summary}
                            </div>
                          </span>
                        </button>
                      ))}
                      <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                        {activeProfile.manual_override && (
                          <button
                            type="button"
                            className="kg-btn-primary"
                            style={{ flex: 1, padding: "4px 8px", fontSize: 11 }}
                            onClick={async () => {
                              await v2Client.selectProfile(null);
                              await refreshActiveProfile();
                              setProfileMenuOpen(false);
                            }}
                          >
                            Return to Auto
                          </button>
                        )}
                        <button
                          type="button"
                          className="kg-btn-ghost"
                          style={{ flex: 1, padding: "4px 8px", fontSize: 11 }}
                          onClick={() => {
                            setProfileMenuOpen(false);
                            setView({ kind: "module", moduleId: "profiles" });
                          }}
                        >
                          Open Profiles →
                        </button>
                      </div>
                    </div>
                  )}
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <button
                      type="button"
                      className="kg-nav-item"
                      style={{
                        flex: 1,
                        padding: "6px 10px",
                        fontSize: 11,
                        background: activeProfile.manual_override
                          ? "rgba(92, 225, 255, 0.12)"
                          : "rgba(255, 255, 255, 0.04)",
                        border: activeProfile.manual_override
                          ? "1px solid rgba(92, 225, 255, 0.35)"
                          : "1px solid rgba(255, 255, 255, 0.08)",
                      }}
                      onClick={() => setProfileMenuOpen((v) => !v)}
                      title="Inspect active profile overlay stack"
                    >
                      <span className="kg-conn-dot is-on" />
                      <span className="kg-nav-label" style={{ fontSize: 11 }}>
                        {chipText}
                      </span>
                    </button>
                    {activeProfile.manual_override && (
                      <button
                        type="button"
                        className="kg-btn-ghost"
                        style={{ padding: "5px 7px", fontSize: 10 }}
                        title="Return to automatic profile matching"
                        onClick={async () => {
                          await v2Client.selectProfile(null);
                          await refreshActiveProfile();
                        }}
                      >
                        Auto
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}
          <KeyboardSyncControl
            state={syncState}
            busy={syncing}
            onSync={() => void handleSyncToKeyboard()}
            onCopy={() => setConfirmCopyFromKeyboard(true)}
          />
          <button
            type="button"
            className={`kg-nav-item ${view.kind === "settings" ? "is-active" : ""}`}
            onClick={() => openSettings()}
            title={`Keyboard, Hall actuation, updates and about (${platform === "macos" ? "⌘," : "Ctrl+,"})`}
            aria-label={
              updates.available.length > 0
                ? `Settings (${updates.available.length} ${updates.available.length === 1 ? "update" : "updates"} available)`
                : "Settings"
            }
          >
            <span className="kg-nav-glyph" aria-hidden="true">
              ⚙
            </span>
            <span className="kg-nav-label">Settings</span>
            {updates.available.length > 0 && (
              <span className="kg-nav-badge" aria-hidden="true">
                {updates.available.length}
              </span>
            )}
          </button>
        </div>
      </aside>

      {/* Expansive, Calm Single-Focus Main Canvas */}
      <main className="kg-canvas">
        {toastMsg && (
          <div className="kg-toast-banner" role="status">
            {toastMsg}
          </div>
        )}

        {setupOrigin && (
          <KeyboardSetupBanner
            origin={setupOrigin}
            busy={syncing}
            onCopy={() => void handleAdoptFromKeyboard()}
            onKeep={() => void handleKeepLocalSetup()}
            onNotNow={() => setDismissedSetup(setupSignature(setupOrigin))}
          />
        )}

        {view.kind === "home" && (
          <HomeView
            keys={geomKeys}
            modules={modules}
            onOpenModule={openModule}
            onOpenStore={() => setView({ kind: "store" })}
            previewTick={previewTick}
          />
        )}

        {view.kind === "module" && view.moduleId === "keys-keymap" && (
          <QmkKeymapView
            keys={geomKeys}
            initialKey={view.focusKey}
            onSynced={() => setPreviewTick((t) => t + 1)}
            onOpenProfile={(pid) => setView({ kind: "module", moduleId: "profiles", focusProfileId: pid })}
          />
        )}

        {view.kind === "module" && view.moduleId === "keys-custom" && (
          <div className="kg-module-page">
            <div className="kg-page-header">
              <div className="kg-page-title-row">
                <h1>Custom Legends</h1>
                <span className="kg-pill-subtle">What each key shows, and when</span>
              </div>
            </div>
            <KeycapsTab pickFile={(title) => client.pickFile(title)} initialKey={view.focusKey} />
          </div>
        )}

        {view.kind === "module" && view.moduleId === "dock-top-bar" && (
          <div className="kg-module-page">
            <div className="kg-page-header">
              <div className="kg-page-title-row">
                <h1>Top Bar &amp; Attachments</h1>
                <span className="kg-pill-subtle">Module · Physical Bays &amp; Widgets</span>
              </div>
            </div>
            <TopBarDockTab keys={geomKeys} onModulesChanged={setModules} />
          </div>
        )}

        {view.kind === "module" && view.moduleId === "keys-shortcuts" && (
          <div className="kg-module-page">
            <div className="kg-page-header">
              <div className="kg-page-title-row">
                <h1>Shortcuts</h1>
                <span className="kg-pill-subtle">Module · App &amp; OS Overlays</span>
              </div>
            </div>
            <ShortcutsProfilesPanel
              client={client}
              catalog={catalog}
              platform={platform}
              config={config}
              activeLayer={0}
              selectedKeyIndex={selectedKeyIndex}
              keymapBlocked={false}
              rules={config.appRules}
              onChangeRules={(appRules) => void pushConfigPatch({ appRules })}
              onChangeKeymap={(keymap) => void pushConfigPatch({ keymap })}
              onChangeAppearance={(theme) =>
                void pushConfigPatch({
                  appearance: { ...configRef.current.appearance, defaultTheme: theme },
                })
              }
              onImportBundle={(filePath) => client.importBundle(filePath)}
              onExportBundle={(outPath) => client.exportBundle(outPath)}
            />
          </div>
        )}

        {view.kind === "module" && view.moduleId === "profiles" && (
          <ProfilesView
            modules={modules}
            initialSelectedId={view.focusProfileId}
            onActiveChanged={() => void refreshActiveProfile()}
          />
        )}

        {view.kind === "module" && view.moduleId === "streamdeck-bridge" && (
          <StreamDeckView
            pickFile={(title, exts) => client.pickFile(title, exts)}
            pickFolder={(title) => client.pickFolder(title)}
            onOpenKeymap={(k) => openModule("keys-keymap", k)}
          />
        )}

        {view.kind === "module" && activeMod && !hasStudioPage(view.moduleId) && (
          <ModuleView
            mod={activeMod}
            keys={geomKeys}
            activeProfile={activeProfile}
            pickFile={(title) => client.pickFile(title)}
            onUpdated={refreshModules}
            onOpenKeymap={(k) => openModule("keys-keymap", k)}
            onOpenProfile={(pid) => setView({ kind: "module", moduleId: "profiles", focusProfileId: pid })}
            onUninstalled={() => setView({ kind: "home" })}
          />
        )}

        {view.kind === "store" && (
          <ModuleStoreView modules={modules} onUpdated={refreshModules} onOpenModule={(id) => openModule(id)} />
        )}

        {view.kind === "settings" && (
          <SettingsView
            section={view.section}
            onSection={(section) => setView({ kind: "settings", section })}
            updateCount={updates.available.length}
          >
            {view.section === "keyboard" && (
              <>
                <SettingsSectionHeader title="Keyboard" subtitle="Hardware, display, backup & recovery" />
                <KeyboardSyncCard
                  state={syncState}
                  busy={syncing}
                  onSync={() => void handleSyncToKeyboard()}
                  onCopy={() => setConfirmCopyFromKeyboard(true)}
                />
                <DevicePanel
                  client={client}
                  updatesClient={services.updates}
                  onKeyboardSoftwareChanged={() => void updates.refresh()}
                  platform={platform}
                  status={status}
                  settings={config.settings}
                  onChangeSettings={(settings) => void pushConfigPatch({ settings })}
                  onRestoreDefaults={() => void client.getDefaultConfig().then((d) => setConfig(d))}
                />
              </>
            )}
            {view.section === "actuation" && (
              <>
                <SettingsSectionHeader title="Hall Actuation" subtitle="How far each key travels before it acts" />
                <ActuationPanel
                  config={config}
                  previewRects={previewRects}
                  selectedKeyIndex={selectedKeyIndex}
                  keymapBlocked={false}
                  onSelectKey={setSelectedKeyIndex}
                  onChangeActuation={(actuationModes) => void pushConfigPatch({ actuationModes })}
                  onApplyConfigEdit={(patch) => void pushConfigPatch(patch)}
                />
              </>
            )}
            {view.section === "updates" && (
              <UpdatesView
                center={updates}
                onModulesChanged={refreshModules}
                onOpenKeyboardSettings={() => openSettings("keyboard")}
                onOpenStore={() => setView({ kind: "store" })}
                openUrl={(url) => services.updates.openUrl(url)}
              />
            )}
            {view.section === "about" && (
              <AboutSettings
                center={updates}
                onOpenUpdates={() => openSettings("updates")}
                openUrl={(url) => services.updates.openUrl(url)}
              />
            )}
          </SettingsView>
        )}
      </main>

      {updates.notice && updates.notice.length > 0 && !viewingUpdates && (
        <div className="kg-update-notice" role="status" aria-label="Updates available">
          <div style={{ flex: 1 }}>
            <div className="kg-row-title">
              {updates.notice.length === 1
                ? "An update is available"
                : `${updates.notice.length} updates are available`}
            </div>
            <div className="kg-muted" style={{ marginTop: 3 }}>
              {updates.notice.map((n) => n.label).join(" · ")}
            </div>
          </div>
          <button
            type="button"
            className="kg-btn-primary"
            onClick={() => {
              updates.dismissNotice();
              openSettings("updates");
            }}
          >
            View updates
          </button>
          <button type="button" className="kg-btn-ghost" aria-label="Dismiss" onClick={updates.dismissNotice}>
            ✕
          </button>
        </div>
      )}

      {moduleReview && (
        <SetupModulesDialog
          key={moduleReview.generation}
          modules={moduleReview.modules}
          copying={!!moduleReview.setupId}
          onCancel={() => {
            setModuleReview(null);
            void refreshModules();
          }}
          onFinish={async (skipped) => {
            if (moduleReview.setupId)
              await handleAdoptFromKeyboard({ setup_id: moduleReview.setupId, skip_modules: skipped });
            else {
              setModuleReview(null);
              await refreshModules();
            }
          }}
        />
      )}
      <CopyFromKeyboardDialog
        open={confirmCopyFromKeyboard}
        busy={syncing}
        onConfirm={() => void handleAdoptFromKeyboard()}
        onCancel={() => setConfirmCopyFromKeyboard(false)}
      />

      {/* Multi-Computer Sync Conflict Modal (3 unmistakable explicit buttons — zero OK/Cancel guessing!) */}
      {syncConflict && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="kg-sync-conflict-title"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 100,
            background: "rgba(4, 7, 13, 0.72)",
            backdropFilter: "blur(6px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
          }}
          // Clicking the backdrop or pressing Escape dismisses it, like Cancel.
          onClick={(e) => {
            if (e.target === e.currentTarget) setSyncConflict(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setSyncConflict(null);
          }}
        >
          <div
            className="kg-calm-card"
            style={{
              width: "100%",
              maxWidth: 460,
              padding: 22,
              display: "flex",
              flexDirection: "column",
              gap: 14,
              borderColor: "rgba(92, 225, 255, 0.35)",
              boxShadow: "0 24px 64px rgba(0, 0, 0, 0.65)",
            }}
          >
            <div>
              <h2 id="kg-sync-conflict-title" style={{ margin: 0, fontSize: 17 }}>
                Keyboard Setup From Another Computer
              </h2>
              <p className="kg-muted" style={{ margin: "8px 0 0", fontSize: 13, lineHeight: 1.45 }}>
                This keyboard is currently running a setup from{" "}
                <strong style={{ color: "#eef4ff" }}>{syncConflict.remoteHost}</strong> ({syncConflict.enabledCount}{" "}
                active modules
                {syncConflict.bgMedia ? ` · background: ${syncConflict.bgMedia}` : ""}).
              </p>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <button
                type="button"
                className="kg-btn-primary"
                style={{ width: "100%", textAlign: "left", padding: "10px 14px" }}
                onClick={() => void handleAdoptFromKeyboard()}
              >
                <div style={{ fontWeight: 600 }}>Copy Setup from Keyboard to This Computer</div>
                <div style={{ fontSize: 11, opacity: 0.85, marginTop: 2 }}>
                  Recommended — keeps your keyboard’s video, modules, and settings.
                </div>
              </button>

              <button
                type="button"
                className="kg-btn-ghost kg-btn-danger-ghost"
                style={{ width: "100%", textAlign: "left", padding: "10px 14px" }}
                onClick={() => {
                  setSyncConflict(null);
                  void runKeyboardPush(true);
                }}
              >
                <div style={{ fontWeight: 600 }}>Overwrite Keyboard with This Computer</div>
                <div style={{ fontSize: 11, opacity: 0.8, marginTop: 2 }}>
                  Replaces what’s on the keyboard with this computer’s current setup.
                </div>
              </button>

              <button
                type="button"
                className="kg-btn-ghost"
                style={{ width: "100%", padding: "8px 14px" }}
                onClick={() => {
                  setSyncConflict(null);
                  setToastMsg("Sync canceled — keyboard setup untouched.");
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Hidden WebView host for HTML/JS `.sdPlugin` packages (e.g. Task Timer's index.html) */}
      {htmlSdPlugins.map((hp) => (
        <iframe
          key={hp.id}
          src={hp.url}
          title={`StreamDeck Plugin ${hp.id}`}
          style={{ position: "fixed", width: 1, height: 1, opacity: 0.001, pointerEvents: "none", border: "none" }}
        />
      ))}
    </div>
  );
};

export default App;
