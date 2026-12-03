/**
 * Keeps track of updates for Keyglass on this computer, the keyboard and the installed modules:
 * checks when Studio opens and every few hours, announces each newly available version once, and
 * runs the Keyglass and keyboard updates.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type DaemonError, explainError, toDaemonError } from "../api/daemonError";
import type { HostUpdateSupport } from "../api/hostUpdate";
import { HostUpdateFlow, type HostUpdateState } from "../api/hostUpdateFlow";
import type { StudioServices } from "../api/services";
import {
  type AvailableUpdate,
  availableUpdates,
  localNoticeMemory,
  type ModuleVersionRow,
  moduleVersionRows,
  type NoticeMemory,
  type StudioVersionInfo,
  studioVersionInfo,
} from "../api/updateCenter";
import type { Job, UpdatesStatus } from "../api/updates";
import { type ModuleUpdateInfo, type V2ModuleRecord, v2Client } from "../api/v2Client";

import { useNotify } from "../components/Notifications";

export const DEFAULT_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

export interface UpdateCenterOptions {
  /** How often to check again while Studio is open. */
  intervalMs?: number;
  /** How often to poll a running check or keyboard job. */
  pollMs?: number;
  memory?: NoticeMemory;
}

export interface KeyboardUpdateRun {
  job: Job | null;
  /** Set when the update failed or couldn't start. */
  error: { message: string; recovery: string } | null;
  done: boolean;
}

export interface UpdateCenter {
  checking: boolean;
  checkedAt: number | null;
  studio: StudioVersionInfo;
  studioFlow: HostUpdateState;
  studioSupport: HostUpdateSupport | null;
  daemon: UpdatesStatus | null;
  daemonError: DaemonError | null;
  modules: { rows: ModuleVersionRow[]; builtIn: number };
  moduleError: string | null;
  available: AvailableUpdate[];
  /** Newly available updates the person hasn't been told about yet. */
  notice: AvailableUpdate[] | null;
  dismissNotice(): void;
  keyboardRun: KeyboardUpdateRun | null;
  checkNow(): Promise<void>;
  /** Re-reads what the daemon knows about Keyglass and the keyboard, without going online. */
  refresh(): Promise<void>;
  installStudio(): Promise<void>;
  cancelStudio(): void;
  updateKeyboard(): Promise<void>;
  refreshModules(): Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const MEMORY_LIMIT = 200;

export function useUpdateCenter(
  services: StudioServices,
  installedModules: V2ModuleRecord[],
  options: UpdateCenterOptions = {},
): UpdateCenter {
  const notify = useNotify();
  const intervalMs = options.intervalMs ?? DEFAULT_CHECK_INTERVAL_MS;
  const pollMs = options.pollMs ?? 1500;
  const [memory] = useState<NoticeMemory>(() => options.memory ?? localNoticeMemory());
  const [flow] = useState(
    () =>
      new HostUpdateFlow({
        updater: services.hostUpdater,
        lifecycle: (action) => services.updates.lifecycle(action),
        currentJob: async () => (await services.updates.getUpdates()).job,
        startDaemon: (mode) => services.daemonService.start(mode),
      }),
  );
  const [studioFlow, setStudioFlow] = useState<HostUpdateState>(flow.state);
  const [studioSupport, setStudioSupport] = useState<HostUpdateSupport | null>(null);
  const [studioVersion, setStudioVersion] = useState<string | null>(null);
  const [daemon, setDaemon] = useState<UpdatesStatus | null>(null);
  const [daemonError, setDaemonError] = useState<DaemonError | null>(null);
  const [moduleUpdates, setModuleUpdates] = useState<ModuleUpdateInfo[] | null>(null);
  const [moduleError, setModuleError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [notice, setNotice] = useState<AvailableUpdate[] | null>(null);
  const dismissNotice = useCallback(() => setNotice(null), []);
  const [keyboardRun, setKeyboardRun] = useState<KeyboardUpdateRun | null>(null);
  const alive = useRef(true);
  const checkingRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    alive.current = true;
    const off = flow.subscribe((s) => {
      if (alive.current) setStudioFlow(s);
    });
    return () => {
      alive.current = false;
      off();
    };
  }, [flow]);

  const readDaemon = useCallback(async () => {
    try {
      const s = await services.updates.getUpdates();
      if (!alive.current) return s;
      setDaemon(s);
      setDaemonError(null);
      return s;
    } catch (e) {
      if (alive.current) setDaemonError(toDaemonError(e));
      return null;
    }
  }, [services]);

  const refreshModules = useCallback(async () => {
    try {
      const r = await v2Client.checkModuleUpdates();
      if (!alive.current) return;
      setModuleUpdates(r.updates ?? []);
      setModuleError(null);
    } catch (e) {
      if (alive.current) setModuleError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const checkDaemon = useCallback(async () => {
    try {
      let s = await services.updates.checkUpdates();
      for (let i = 0; s.checking && i < 40; i++) {
        await sleep(pollMs);
        if (!alive.current) return;
        s = await services.updates.getUpdates();
      }
      if (!alive.current) return;
      setDaemon(s);
      setDaemonError(null);
    } catch (e) {
      if (!alive.current) return;
      setDaemonError(toDaemonError(e));
      await readDaemon();
    }
  }, [services, pollMs, readDaemon]);

  const checkStudio = useCallback(async () => {
    try {
      const v = await services.hostUpdater.version();
      if (alive.current) setStudioVersion(v);
    } catch {
      // Older shells: the daemon's version stands in.
    }
    try {
      const sup = await flow.support();
      if (alive.current) setStudioSupport(sup);
    } catch {
      // Reported by the check below.
    }
    await flow.check();
  }, [flow, services]);

  const checkNow = useCallback(() => {
    if (checkingRef.current) return checkingRef.current;
    const run = (async () => {
      setChecking(true);
      try {
        await Promise.allSettled([checkStudio(), checkDaemon(), refreshModules()]);
        if (alive.current) setCheckedAt(Date.now());
      } finally {
        if (alive.current) setChecking(false);
        checkingRef.current = null;
      }
    })();
    checkingRef.current = run;
    return run;
  }, [checkStudio, checkDaemon, refreshModules]);

  const refresh = useCallback(async () => {
    await readDaemon();
  }, [readDaemon]);

  useEffect(() => {
    void checkNow();
    const id = window.setInterval(() => void checkNow(), intervalMs);
    return () => window.clearInterval(id);
  }, [checkNow, intervalMs]);

  // Whatever installs, updates or removes a module (Studio, fluxctl, a background job) changes the
  // installed list; what's available is re-checked then, so an update already applied elsewhere
  // doesn't stay offered until the next scheduled check.
  const installedSig = installedModules
    .map((m) => `${m.id}@${m.manifest.version}:${m.tier}:${m.origin?.source ?? ""}:${m.origin?.installed_at_ms ?? 0}`)
    .join("|");
  const firstInstalled = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on what's installed, not the array identity
  useEffect(() => {
    if (firstInstalled.current) {
      firstInstalled.current = false;
      return;
    }
    void refreshModules();
  }, [installedSig, refreshModules]);

  const studio = useMemo(
    () => studioVersionInfo(studioVersion, studioSupport, studioFlow, daemon),
    [studioVersion, studioSupport, studioFlow, daemon],
  );
  const modules = useMemo(() => moduleVersionRows(installedModules, moduleUpdates), [installedModules, moduleUpdates]);
  const available = useMemo(() => availableUpdates(studio, daemon, modules.rows), [studio, daemon, modules.rows]);
  const availableSig = available.map((a) => a.key).join("|");

  // Announce each version once: whatever wasn't announced before, on whichever check found it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the set of versions, not the array identity
  useEffect(() => {
    if (available.length === 0) return;
    const told = memory.told();
    const fresh = available.filter((a) => !told.has(a.key));
    if (fresh.length === 0) return;
    const keep = [...told, ...fresh.map((a) => a.key)].slice(-MEMORY_LIMIT);
    memory.remember(keep);
    setNotice((prev) => [...(prev ?? []).filter((p) => !fresh.some((f) => f.key === p.key)), ...fresh]);
  }, [availableSig, memory]);

  const installStudio = useCallback(async () => {
    const s = flow.state;
    if (s.phase !== "available" && !(s.phase === "failed" && s.update)) {
      await flow.check();
    }
    const result = await flow.install();
    if (!alive.current) return;
    const restartHint = "The background service didn’t start again. Quit and reopen Keyglass.";
    if (result.phase === "failed") {
      const title = {
        check: "Couldn’t check for a Keyglass update.",
        download: "The update couldn't be downloaded.",
        stop: "The background service couldn’t be stopped for the update.",
        install: "The update couldn’t be installed.",
      }[result.stage];
      notify({
        kind: "error",
        title,
        detail: [result.error.message, result.error.recovery, result.daemonRestarted === false && restartHint]
          .filter(Boolean)
          .join(" "),
      });
    } else if (result.phase === "cancelled") {
      notify({
        kind: result.daemonRestarted === false ? "warning" : "info",
        title: "Update canceled. Nothing was installed.",
        detail: result.daemonRestarted === false ? restartHint : undefined,
      });
    }
  }, [flow, notify]);

  const cancelStudio = useCallback(() => flow.cancel(), [flow]);

  const updateKeyboard = useCallback(async () => {
    const latest = (await readDaemon()) ?? daemon;
    const plan = latest?.keyboard.plan;
    if (!plan || plan.steps.length === 0) {
      notify({ kind: "info", title: plan?.reason || "There’s nothing to install on the keyboard right now." });
      setKeyboardRun(null);
      return;
    }
    setKeyboardRun({ job: null, error: null, done: false });
    try {
      const expected = plan.steps.map((s) => ({ component: s.component, to: s.to }));
      const { jobId } = await services.updates.applyUpdates(undefined, expected);
      let transientErrors = 0;
      for (;;) {
        let job: Awaited<ReturnType<typeof services.updates.getJob>>;
        try {
          job = await services.updates.getJob(jobId);
          transientErrors = 0;
        } catch (pollErr) {
          transientErrors += 1;
          if (!alive.current) return;
          if (transientErrors >= 3) throw pollErr;
          await sleep(pollMs);
          continue;
        }
        if (!alive.current) return;
        const finished = job.state !== "running";
        const err =
          job.state === "failed" ? explainError(job.error?.code, job.error?.message, job.error?.recovery) : null;
        setKeyboardRun({ job, done: finished, error: err });
        if (finished) {
          if (err)
            notify({
              kind: "error",
              title: "The keyboard update didn’t finish.",
              detail: `${err.message} ${err.recovery}`.trim(),
            });
          else notify({ kind: "success", title: "Keyboard software updated and verified." });
          break;
        }
        await sleep(pollMs);
      }
    } catch (e) {
      const err = toDaemonError(e);
      const ex = explainError(err.code, err.message, err.recovery);
      if (alive.current) {
        setKeyboardRun((r) => ({ job: r?.job ?? null, done: true, error: ex }));
        notify({
          kind: "error",
          title: "The keyboard update didn’t finish.",
          detail: `${ex.message} ${ex.recovery}`.trim(),
        });
      }
    }
    await readDaemon();
  }, [services, daemon, readDaemon, pollMs, notify]);

  return {
    checking,
    checkedAt,
    studio,
    studioFlow,
    studioSupport,
    daemon,
    daemonError,
    modules,
    moduleError,
    available,
    notice,
    dismissNotice,
    keyboardRun,
    checkNow,
    refresh,
    installStudio,
    cancelStudio,
    updateKeyboard,
    refreshModules,
  };
}
