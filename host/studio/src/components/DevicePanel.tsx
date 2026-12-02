import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { DaemonClient, SocStatsSample } from "../api/daemonClient";
import { toDaemonError } from "../api/daemonError";
import { createUpdatesClient, type Job, type UpdatesClient } from "../api/updates";
import { type PerfReport, v2Client } from "../api/v2Client";
import type { DeviceStatus, SettingsConfig } from "../types/keyglass";
import { useNotify } from "./Notifications";
import { ParallaxDiagram } from "./ParallaxDiagram";
import { PressRefinementRow } from "./PressRefinementRow";

interface DevicePanelProps {
  client: DaemonClient;
  status: DeviceStatus | null;
  settings?: SettingsConfig;
  onChangeSettings?: (next: SettingsConfig) => void;
  onRestoreDefaults: () => void;
  /** `macos`, `windows`, `linux`. Following the computer's display sleep works on macOS. */
  platform?: string;
  /** The daemon's conversion and job routes. */
  updatesClient?: UpdatesClient;
  /** Called after a conversion or restore changed what the keyboard runs. */
  onKeyboardSoftwareChanged?: () => void;
}

const Sparkline: React.FC<{ values: number[]; maxVal: number; color: string }> = ({ values, maxVal, color }) => {
  const pts =
    values.length >= 2
      ? values
          .map((v, i) => {
            const x = (i / Math.max(1, values.length - 1)) * 120;
            const y = 26 - (Math.min(maxVal, Math.max(0, v)) / Math.max(1, maxVal)) * 24;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(" ")
      : "0,25 120,25";
  return (
    <svg width="100%" height="28" viewBox="0 0 120 28" preserveAspectRatio="none" aria-hidden="true">
      <polyline fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" points={pts} />
    </svg>
  );
};

export const DevicePanel: React.FC<DevicePanelProps> = ({
  client,
  status,
  settings,
  onChangeSettings,
  onRestoreDefaults,
  platform,
  updatesClient: injectedUpdatesClient,
  onKeyboardSoftwareChanged,
}) => {
  const followsDisplaySleep = platform === "macos";
  const notify = useNotify();
  const [socHistory, setSocHistory] = useState<SocStatsSample[]>([]);
  const [socFreshness, setSocFreshness] = useState<"waiting" | "live" | "stale" | "offline">("waiting");
  const lastSampleKeyRef = React.useRef<string>("");
  const lastFreshAtRef = React.useRef<number>(0);
  const [brightness, setBrightness] = useState<number>(80);
  const [v2Timeout, setV2Timeout] = useState<number>(settings?.timeout ?? 300);
  const [followHostDisplay, setFollowHostDisplay] = useState<boolean>(true);
  const [swMode, setSwMode] = useState<"offline" | "stock" | "keyglass">("offline");
  const [switchingSw, setSwitchingSw] = useState(false);
  const [perfData, setPerfData] = useState<PerfReport | null>(null);
  const [copiedPerfMsg, setCopiedPerfMsg] = useState<string | null>(null);
  const updatesClient = useMemo(() => injectedUpdatesClient ?? createUpdatesClient(), [injectedUpdatesClient]);
  const [activeJob, setActiveJob] = useState<Job | null>(null);
  const refreshUpdates = () => onKeyboardSoftwareChanged?.();

  const pollJobUntilDone = useCallback(
    async (jobId: string): Promise<Job> => {
      for (let i = 0; i < 600; i++) {
        const j = await updatesClient.getJob(jobId);
        setActiveJob(j);
        if (j.state === "succeeded" || j.state === "failed") {
          return j;
        }
        await new Promise((r) => window.setTimeout(r, 1000));
      }
      throw new Error("Timed out waiting for keyboard update job to finish.");
    },
    [updatesClient],
  );

  const handleRunStockToKeyglassConversion = async () => {
    const ok = window.confirm(
      "Convert this Stock Flux keyboard to Keyglass?\n\n" +
        "Keyglass will back up your stock calibration & keymap, then install signed Keyglass firmware, bridge, and display packages.\n" +
        "Factory Hall-effect calibration is preserved and you can return to Stock at any time.",
    );
    if (!ok) return;
    setSwitchingSw(true);
    notify({
      kind: "info",
      title: "Starting Stock → Keyglass conversion (backing up keyboard & installing signed packages)...",
    });
    try {
      const started = await updatesClient.startConversion("convert");
      const done = await pollJobUntilDone(started.jobId);
      if (done.state !== "succeeded") {
        notify({ kind: "error", title: `Conversion failed: ${done.error?.message ?? done.step?.label ?? done.state}` });
        return;
      }
      notify({ kind: "success", title: "Conversion complete! Your keyboard is now running Keyglass." });
      refreshUpdates();
    } catch (err) {
      notify({ kind: "error", title: "Couldn’t finish the keyboard conversion.", detail: toDaemonError(err).message });
    } finally {
      setSwitchingSw(false);
    }
  };

  useEffect(() => {
    let active = true;
    void v2Client
      .getDisplayPrefs()
      .then((prefs) => {
        if (!active) return;
        if (typeof prefs?.power?.brightness === "number") setBrightness(prefs.power.brightness);
        if (typeof prefs?.power?.timeoutSec === "number") setV2Timeout(prefs.power.timeoutSec);
        if (typeof prefs?.power?.followHostDisplay === "boolean") {
          setFollowHostDisplay(prefs.power.followHostDisplay);
        }
      })
      .catch(() => {});
    void v2Client
      .getKeyboardSoftwareStatus()
      .then((st) => {
        if (active) setSwMode(st.mode);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  /** Says so when a display setting didn't reach the daemon, instead of failing silently. */
  const saved = (write: Promise<unknown>) =>
    write.catch((err) =>
      notify({ kind: "error", title: "Couldn’t save the display setting.", detail: toDaemonError(err).message }),
    );

  const patchSettings = (partial: Partial<SettingsConfig>) => {
    if (settings && onChangeSettings) {
      const next = { ...settings, ...partial };
      onChangeSettings(next);
      void saved(
        v2Client.putDisplayParallax({
          parallaxActive: next.parallaxActive,
          eyeHeight: next.eyeHeight,
          eyeDistanceFromFront: next.eyeDistanceFromFront,
          footStandMode: next.footStandMode,
          displayOffsetX: next.displayOffsetX,
          displayOffsetY: next.displayOffsetY,
          showAlignmentGrid: next.showAlignmentGrid,
        }),
      );
      if (typeof partial.timeout === "number") {
        setV2Timeout(partial.timeout);
        void saved(v2Client.putDisplayPower({ brightness, timeoutSec: partial.timeout, followHostDisplay }));
      }
    }
  };

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const s = await client.getSocStats();
        if (cancelled) return;
        if (!s || s.offline || typeof s.cpuPct !== "number") {
          setSocFreshness("offline");
          return;
        }
        const key = `${s.sampleMs ?? ""}:${s.tsSec ?? ""}`;
        const now = Date.now();
        if (key !== lastSampleKeyRef.current) {
          lastSampleKeyRef.current = key;
          lastFreshAtRef.current = now;
          setSocFreshness("live");
          setSocHistory((prev) => [...prev.slice(-59), s]);
        } else if (lastFreshAtRef.current > 0 && now - lastFreshAtRef.current > 8000) {
          setSocFreshness("stale");
        }
      } catch {
        if (!cancelled) setSocFreshness("offline");
      }
      if (!cancelled) {
        const p = await v2Client.getPerf().catch(() => null);
        if (!cancelled && p) setPerfData(p);
      }
    };
    void poll();
    const id = window.setInterval(poll, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [client]);

  // The last sample is shown while it is live or recently stale; offline shows no readings.
  const latestSoc = socFreshness === "live" || socFreshness === "stale" ? socHistory.at(-1) : undefined;
  const staleNote = socFreshness === "stale" ? " (stale)" : "";
  const gpuSamples = socHistory.map((s) => s.gpuPct).filter((v): v is number => typeof v === "number");
  const latestGpu = latestSoc?.gpuPct;

  const formatComponentVersion = (raw: string | null | undefined, label: string, fallback: string) => {
    if (!raw) return fallback;
    const trimmed = raw.trim();
    if (/^keyglass-(bridge|firmware|display)\b/i.test(trimmed)) {
      const ver = trimmed.replace(/^keyglass-(bridge|firmware|display)\s*/i, "").trim();
      return ver ? `${label} v${ver}` : label;
    }
    return trimmed;
  };
  const formatOsVersion = (raw: string | null | undefined) => {
    if (!raw) return "Offline";
    const cleaned = raw
      .trim()
      .replace(/^NAME=/i, "")
      .replace(/^"(.*)"$/, "$1")
      .trim();
    if (cleaned.toLowerCase() === "buildroot") return "Buildroot Linux (RK3566)";
    return cleaned || "Linux";
  };

  return (
    <div className="panel-grid device-grid">
      <div className="card">
        <h3>Keyboard Hardware &amp; Display Power</h3>
        <div className="kv-list">
          <div>
            <span>Keyboard USB Bridge</span>
            <strong>
              {formatComponentVersion(
                status?.versions.bridge,
                "Keyglass Bridge",
                status?.connected.bridge ? "Connected" : "Offline",
              )}
            </strong>
          </div>
          <div>
            <span>Key Scanner MCU (RP2040)</span>
            <strong>
              {formatComponentVersion(
                status?.versions.firmware,
                "Keyglass Scanner",
                status?.connected.firmware ? "Connected" : "Offline",
              )}
            </strong>
          </div>
          <div>
            <span>Display software</span>
            <strong>{formatComponentVersion(status?.versions.display, "Keyglass Display", "Offline")}</strong>
          </div>
          <div>
            <span>Keyboard Linux OS</span>
            <strong>{formatOsVersion(status?.versions.os)}</strong>
          </div>
        </div>
        <PressRefinementRow client={client} firmwareConnected={!!status?.connected.firmware} />

        <div className="rail-divider" style={{ margin: "14px 0" }} />
        <div className="toolbar-between" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Keyboard SoC Performance</h3>
          <span className="pill">
            {socFreshness === "live" && latestSoc
              ? `${latestSoc.renderMs ?? 0}ms frame${latestSoc.rkmpp ? " · HW Video" : ""}`
              : socFreshness === "stale"
                ? "Not updating"
                : socFreshness === "offline"
                  ? "Offline"
                  : "Waiting for the keyboard"}
          </span>
        </div>
        <div className="row-3" style={{ gap: 8 }}>
          <div className="kv-card" style={{ padding: "8px 10px", background: "var(--bg-input)", borderRadius: 8 }}>
            <small className="muted">SoC CPU</small>
            <strong style={{ display: "block", fontSize: 15 }}>
              {latestSoc ? `${latestSoc.cpuPct?.toFixed(0) ?? 0}%${staleNote}` : "--"}
            </strong>
            <Sparkline values={socHistory.map((s) => s.cpuPct ?? 0)} maxVal={100} color="#2dd4bf" />
          </div>
          <div className="kv-card" style={{ padding: "8px 10px", background: "var(--bg-input)", borderRadius: 8 }}>
            <small className="muted">GPU</small>
            <strong style={{ display: "block", fontSize: 15 }}>
              {latestSoc && typeof latestGpu === "number"
                ? `${latestGpu.toFixed(0)}%${staleNote}`
                : latestSoc
                  ? "Unavailable"
                  : "--"}
            </strong>
            <Sparkline values={gpuSamples} maxVal={100} color="#60a5fa" />
          </div>
          <div className="kv-card" style={{ padding: "8px 10px", background: "var(--bg-input)", borderRadius: 8 }}>
            <small className="muted">SoC RAM</small>
            <strong style={{ display: "block", fontSize: 15 }}>
              {latestSoc ? `${latestSoc.memUsedMb ?? 0}/${latestSoc.memTotalMb ?? 0}M${staleNote}` : "--"}
            </strong>
            <Sparkline
              values={socHistory.map((s) => s.memUsedMb ?? 0)}
              maxVal={socHistory.at(-1)?.memTotalMb || 2048}
              color="#c084fc"
            />
          </div>
        </div>

        {/* Live Frame Pacing & Module Developer Profiler */}
        {perfData?.keyboard_perf && (
          <div
            style={{
              marginTop: 12,
              padding: "10px 12px",
              background: "var(--bg-input)",
              borderRadius: 8,
              border: "1px solid var(--border-subtle)",
              fontSize: 12,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <strong>Frame Pacing &amp; Module Profiler</strong>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="btn-secondary"
                  style={{ fontSize: 11, padding: "2px 8px" }}
                  onClick={() => {
                    const cfg = JSON.stringify(
                      { mcpServers: { keyglass: { command: "fluxctl", args: ["mcp"] } } },
                      null,
                      2,
                    );
                    void navigator.clipboard?.writeText(cfg);
                    setCopiedPerfMsg("Copied MCP config!");
                    window.setTimeout(() => setCopiedPerfMsg(null), 2000);
                  }}
                >
                  Copy MCP Config
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  style={{ fontSize: 11, padding: "2px 8px" }}
                  onClick={() => {
                    void navigator.clipboard?.writeText(JSON.stringify(perfData, null, 2));
                    setCopiedPerfMsg("Copied Perf JSON!");
                    window.setTimeout(() => setCopiedPerfMsg(null), 2000);
                  }}
                >
                  Copy Perf JSON
                </button>
              </div>
            </div>
            {copiedPerfMsg && (
              <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                {copiedPerfMsg}
              </div>
            )}
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px", marginTop: 6 }}>
              <span>
                FPS: <strong>{Number(perfData.keyboard_perf.fps ?? 0).toFixed(1)}</strong>
              </span>
              <span>
                Interval p50/p95/p99:{" "}
                <strong>
                  {perfData.keyboard_perf.interval_ms?.p50}/{perfData.keyboard_perf.interval_ms?.p95}/
                  {perfData.keyboard_perf.interval_ms?.p99} ms
                </strong>
              </span>
              <span>
                Jank (&gt;22ms):{" "}
                <strong>
                  {perfData.keyboard_perf.jank_frames_1s ?? 0}/s ({perfData.keyboard_perf.jank_frames_total ?? 0} total)
                </strong>
              </span>
              <span>
                RKMPP Q: <strong>{perfData.keyboard_perf.video?.rkmpp_queue ?? 0}</strong> (underruns:{" "}
                {perfData.keyboard_perf.video?.rkmpp_underruns ?? 0})
              </span>
            </div>
            {Array.isArray(perfData.keyboard_perf.modules) && perfData.keyboard_perf.modules.length > 0 && (
              <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>
                Top Lua modules:{" "}
                {perfData.keyboard_perf.modules
                  .slice(0, 4)
                  .map((m) => `${m.id} (${m.avg_us}µs avg / ${m.max_us}µs max)`)
                  .join(" · ")}
              </div>
            )}
          </div>
        )}

        {settings && onChangeSettings && (
          <>
            <label className="field" style={{ marginTop: 12 }}>
              <span>Display Backlight Brightness ({brightness}%)</span>
              <input
                type="range"
                min={5}
                max={100}
                step={5}
                value={brightness}
                onChange={(e) => {
                  const b = Number(e.target.value);
                  setBrightness(b);
                  void saved(v2Client.putDisplayPower({ brightness: b, timeoutSec: v2Timeout, followHostDisplay }));
                }}
              />
            </label>
            <label className="checkbox-field" style={{ marginTop: 10 }}>
              <input
                type="checkbox"
                checked={followHostDisplay}
                onChange={(e) => {
                  const next = e.target.checked;
                  setFollowHostDisplay(next);
                  void saved(
                    v2Client.putDisplayPower({
                      brightness,
                      timeoutSec: v2Timeout,
                      followHostDisplay: next,
                    }),
                  );
                }}
              />
              <span>
                Sleep when the computer’s display sleeps, and wake with it
                {followsDisplaySleep ? "" : " (when this computer reports it)"}
              </span>
            </label>
            <label className="field" style={{ marginTop: 10 }}>
              <span>{followHostDisplay ? "Also sleep after no typing for" : "Sleep after no typing for"}</span>
              <select value={v2Timeout} onChange={(e) => patchSettings({ timeout: Number(e.target.value) })}>
                <option value={0}>
                  {followHostDisplay ? "Never (only when the computer’s display sleeps)" : "Never"}
                </option>
                <option value={60}>1 minute</option>
                <option value={120}>2 minutes</option>
                <option value={300}>5 minutes (default)</option>
                <option value={600}>10 minutes</option>
                <option value={900}>15 minutes</option>
                <option value={1800}>30 minutes</option>
                <option value={3600}>60 minutes</option>
              </select>
            </label>
            {followHostDisplay && v2Timeout === 0 && (
              <p className="kg-muted" style={{ margin: "4px 0 0", fontSize: 12 }}>
                With no computer connected (on battery), the display stays on.
              </p>
            )}

            <div className="rail-divider" style={{ margin: "14px 0" }} />
            <h3>Parallax &amp; Optical Alignment</h3>
            <ParallaxDiagram settings={settings} />
            <div className="checkbox-row" style={{ marginTop: 10, marginBottom: 10 }}>
              <label>
                <input
                  type="checkbox"
                  checked={settings.parallaxActive}
                  onChange={(e) => patchSettings({ parallaxActive: e.target.checked })}
                />
                3D Optical Parallax Active
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={settings.showAlignmentGrid}
                  onChange={(e) => patchSettings({ showAlignmentGrid: e.target.checked })}
                />
                Alignment Grid
              </label>
            </div>
            <div className="row-2">
              <label className="field">
                <span>Eye Height ({settings.eyeHeight} mm)</span>
                <input
                  type="number"
                  value={settings.eyeHeight}
                  onChange={(e) => patchSettings({ eyeHeight: Number(e.target.value) })}
                />
              </label>
              <label className="field">
                <span>Front Distance ({settings.eyeDistanceFromFront} mm)</span>
                <input
                  type="number"
                  value={settings.eyeDistanceFromFront}
                  onChange={(e) => patchSettings({ eyeDistanceFromFront: Number(e.target.value) })}
                />
              </label>
            </div>
            <div className="row-3">
              <label className="field">
                <span>Foot Stand</span>
                <select
                  value={settings.footStandMode}
                  onChange={(e) => patchSettings({ footStandMode: e.target.value as SettingsConfig["footStandMode"] })}
                >
                  <option value="none">None (0°)</option>
                  <option value="low">Low (4°)</option>
                  <option value="high">High (8°)</option>
                </select>
              </label>
              <label className="field">
                <span>Offset X (px)</span>
                <input
                  type="number"
                  value={settings.displayOffsetX}
                  onChange={(e) => patchSettings({ displayOffsetX: Number(e.target.value) })}
                />
              </label>
              <label className="field">
                <span>Offset Y (px)</span>
                <input
                  type="number"
                  value={settings.displayOffsetY}
                  onChange={(e) => patchSettings({ displayOffsetY: Number(e.target.value) })}
                />
              </label>
            </div>
          </>
        )}
      </div>

      <div className="card">
        <h3>Backup &amp; Recovery</h3>
        <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
          Export a complete backup of keyboard configs, themes, and the RP2040 key calibration.
        </p>
        <button
          type="button"
          className="btn-secondary"
          onClick={async () => {
            const folder = await client.pickFolder("Select Backup Destination Folder");
            if (!folder?.trim()) return;
            try {
              const res = await client.backupDevice(folder.trim());
              notify({ kind: "info", title: res.message });
            } catch (err) {
              notify({ kind: "error", title: "Couldn’t back up the keyboard.", detail: toDaemonError(err).message });
            }
          }}
        >
          Choose Folder &amp; Run Device Backup...
        </button>

        <div className="danger-zone">
          <span className="danger-label">Advanced Firmware, Recovery &amp; Reset (Caution)</span>
          <p className="muted" style={{ fontSize: 12, margin: "6px 0 0" }}>
            Regular updates for Keyglass, the keyboard and modules are in Settings › Updates.
          </p>
          <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 10 }}>
            <button
              type="button"
              className="btn-danger"
              onClick={() => {
                if (window.confirm("Restore all keyboard theme, font, and layout settings to the Keyglass defaults?")) {
                  onRestoreDefaults();
                }
              }}
            >
              Restore Default Settings
            </button>

            <button
              type="button"
              className="btn-danger"
              onClick={async () => {
                const uf2 = await client.pickFile("Select Key Scanner Firmware (.uf2)", ["uf2"]);
                if (!uf2?.trim()) return;
                if (
                  !window.confirm(
                    `Install the key scanner firmware ${uf2}? Keep the keyboard connected until it finishes.`,
                  )
                )
                  return;
                try {
                  const res = await client.flashFirmwareUf2(uf2.trim());
                  notify({ kind: "info", title: res.message });
                } catch (err) {
                  notify({
                    kind: "error",
                    title: "Couldn’t install the key scanner software.",
                    detail: toDaemonError(err).message,
                  });
                }
              }}
            >
              Install Key Scanner Firmware from File…
            </button>

            {activeJob && (
              <div className="muted" style={{ fontSize: 11 }}>
                Job ({activeJob.state}):{" "}
                {activeJob.step
                  ? `${activeJob.step.label} (${activeJob.step.index}/${activeJob.step.count})`
                  : activeJob.kind}
              </div>
            )}

            <button
              type="button"
              className="btn-secondary"
              disabled={switchingSw}
              onClick={() => void handleRunStockToKeyglassConversion()}
            >
              Convert Stock Keyboard → Keyglass… (Current:{" "}
              {swMode === "keyglass" ? "Keyglass" : swMode === "stock" ? "Stock" : "Offline"})
            </button>

            <button
              type="button"
              className="btn-danger"
              disabled={switchingSw}
              onClick={async () => {
                const ok = window.confirm(
                  "Return this keyboard to Stock Factory software?\n\nRestores signed factory bridge, display, and firmware (preserving calibration; Keyglass modules & settings will not carry over).",
                );
                if (!ok) return;
                setSwitchingSw(true);
                notify({ kind: "info", title: "Starting Return to Stock (restoring signed factory packages)..." });
                try {
                  const started = await updatesClient.startConversion("restore");
                  const done = await pollJobUntilDone(started.jobId);
                  if (done.state === "succeeded") {
                    notify({ kind: "success", title: "Keyboard returned to Stock Factory software." });
                  } else {
                    notify({
                      kind: "error",
                      title: `Return to Stock failed: ${done.error?.message ?? done.step?.label ?? done.state}`,
                    });
                  }
                  refreshUpdates();
                } catch (err) {
                  notify({
                    kind: "error",
                    title: "Couldn’t restore the factory software.",
                    detail: toDaemonError(err).message,
                  });
                } finally {
                  setSwitchingSw(false);
                }
              }}
            >
              Return Keyboard → Stock Factory Software…
            </button>

            <button
              type="button"
              className="btn-danger"
              onClick={async () => {
                const ipk = await client.pickFile("Select a Keyboard Package (.ipk)", ["ipk"]);
                if (!ipk?.trim()) return;
                if (!window.confirm(`Install the keyboard package ${ipk}?`)) return;
                try {
                  const res = await client.sideloadIpk(ipk.trim());
                  notify({ kind: "info", title: res.message });
                } catch (err) {
                  notify({
                    kind: "error",
                    title: "Couldn’t install the keyboard package.",
                    detail: toDaemonError(err).message,
                  });
                }
              }}
            >
              Install Keyboard Package from File…
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
