/**
 * One place for versions and updates: Keyglass on this computer, the keyboard's software and every
 * installed module, each with what's installed, what's newest and how to update.
 */
import type React from "react";
import { useState } from "react";
import type { HostUpdateState } from "../api/hostUpdateFlow";
import type { ModuleVersionRow } from "../api/updateCenter";
import { COMPONENT_LABELS, type ComponentStatus } from "../api/updates";
import { type InstallPreview, v2Client } from "../api/v2Client";
import type { UpdateCenter } from "../hooks/useUpdateCenter";
import { ModuleDisclosureReview } from "./ModuleDisclosureReview";
import { SettingsSectionHeader } from "./SettingsView";

interface Props {
  center: UpdateCenter;
  /** Re-reads the module list after modules were updated. */
  onModulesChanged: () => Promise<void>;
  /** Opens Settings › Keyboard, where a factory keyboard is converted. */
  onOpenKeyboardSettings: () => void;
  onOpenStore: () => void;
  openUrl: (url: string) => Promise<void>;
}

const v = (s: string | null | undefined) => (s ? (/^\d/.test(s) ? `v${s}` : s) : "—");

function ago(ms: number | null): string {
  if (!ms) return "Not checked yet";
  const mins = Math.round((Date.now() - ms) / 60000);
  if (mins < 1) return "Checked just now";
  if (mins < 60) return `Checked ${mins} min ago`;
  const h = Math.round(mins / 60);
  return `Checked ${h} h ago`;
}

const Badge: React.FC<{ ok: boolean; okText?: string; warnText?: string }> = ({
  ok,
  okText = "Up to date",
  warnText = "Update available",
}) => <span className={`kg-status-badge ${ok ? "is-ok" : "is-warn"}`}>{ok ? okText : warnText}</span>;

const Progress: React.FC<{ value: number | null; label: string }> = ({ value, label }) => (
  <div role="progressbar" aria-label={label} aria-valuenow={value == null ? undefined : Math.round(value * 100)}>
    <div
      style={{ height: 6, borderRadius: 99, background: "rgba(255,255,255,0.08)", overflow: "hidden", marginTop: 6 }}
    >
      <div
        style={{
          height: "100%",
          width: value == null ? "35%" : `${Math.max(2, Math.min(100, value * 100))}%`,
          background: "rgba(139, 92, 246, 0.8)",
        }}
      />
    </div>
  </div>
);

/** What the Keyglass update is doing, in plain words. */
function studioProgress(s: HostUpdateState, exitsApp: boolean): { text: string; value: number | null } | null {
  switch (s.phase) {
    case "downloading":
      return {
        text: s.total ? `Downloading… ${Math.round((s.downloaded / s.total) * 100)}%` : "Downloading…",
        value: s.total ? s.downloaded / s.total : null,
      };
    case "stoppingDaemon":
      return { text: "Stopping the background service…", value: null };
    case "waitingForKeyboard":
      return {
        text: s.cancelling
          ? `Cancelling — waiting for ${s.busy.join(", ")} to finish first…`
          : `Waiting for ${s.job?.step?.label ?? s.busy.join(", ")} to finish…`,
        value: s.job?.progress ?? null,
      };
    case "installing":
      return {
        text: exitsApp
          ? "Installing… Keyglass closes to finish and opens again."
          : "Installing… Keyglass restarts when it's done.",
        value: null,
      };
    case "relaunching":
      return { text: "Restarting Keyglass…", value: 1 };
    default:
      return null;
  }
}

const StudioCard: React.FC<{ center: UpdateCenter; openUrl: Props["openUrl"] }> = ({ center, openUrl }) => {
  const { studio, studioFlow: flow, daemon } = center;
  const exitsApp = !!center.studioSupport?.installerExitsApp;
  const progress = studioProgress(flow, exitsApp);
  const busy = progress !== null;
  const daemonVersion = daemon?.host.installed ?? null;
  const notes = "update" in flow && flow.update?.notes ? flow.update.notes : null;
  return (
    <section className="kg-calm-card" aria-labelledby="kg-upd-studio">
      <div className="kg-calm-row">
        <div>
          <div className="kg-row-title" id="kg-upd-studio">
            Keyglass on this computer
          </div>
          <div className="kg-muted" style={{ marginTop: 4 }}>
            Installed <strong>{v(studio.installed)}</strong> · Latest <strong>{v(studio.latest)}</strong>
            {daemonVersion && studio.installed && daemonVersion !== studio.installed
              ? ` · Background service ${v(daemonVersion)}`
              : ""}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {studio.latest && <Badge ok={!studio.available} />}
          {studio.available && studio.mode === "inApp" && !busy && (
            <button type="button" className="kg-btn-primary" onClick={() => void center.installStudio()}>
              Update Keyglass
            </button>
          )}
          {studio.available && studio.mode !== "inApp" && studio.notesUrl && (
            <button type="button" className="kg-btn-primary" onClick={() => void openUrl(studio.notesUrl as string)}>
              Open release page
            </button>
          )}
          {busy && (flow.phase === "downloading" || flow.phase === "waitingForKeyboard") && (
            <button type="button" className="kg-btn-ghost" onClick={center.cancelStudio}>
              Cancel
            </button>
          )}
        </div>
      </div>
      {studio.available && studio.mode === "notify" && center.studioSupport?.reason && (
        <p className="kg-muted" style={{ margin: "8px 0 0" }}>
          {center.studioSupport.reason}
        </p>
      )}
      {studio.available && studio.mode === "inApp" && !busy && (
        <p className="kg-muted" style={{ margin: "8px 0 0" }}>
          Downloads and verifies the update, waits for any keyboard work to finish, installs it and{" "}
          {exitsApp ? "reopens Keyglass." : "restarts Keyglass."} Your setup stays as it is.
        </p>
      )}
      {notes && studio.available && (
        <details style={{ marginTop: 8 }}>
          <summary className="kg-muted" style={{ cursor: "pointer" }}>
            What’s new in {v(studio.latest)}
          </summary>
          <div className="kg-muted" style={{ whiteSpace: "pre-wrap", marginTop: 6 }}>
            {notes}
          </div>
        </details>
      )}
      {progress && (
        <div style={{ marginTop: 10 }} role="status">
          <div style={{ fontSize: 13 }}>{progress.text}</div>
          <Progress value={progress.value} label="Keyglass update progress" />
        </div>
      )}
      {flow.phase === "failed" && (
        <div className="kg-error-banner" role="alert" style={{ marginTop: 10 }}>
          <strong>
            {flow.stage === "check"
              ? "Couldn't check for a Keyglass update."
              : flow.stage === "download"
                ? "The update couldn't be downloaded."
                : flow.stage === "stop"
                  ? "The background service couldn't be stopped for the update."
                  : "The update couldn't be installed."}
          </strong>{" "}
          {flow.error.message}
          {flow.error.recovery ? ` ${flow.error.recovery}` : ""}
          {flow.daemonRestarted === false &&
            " The background service didn't start again; quit and reopen Keyglass to start it."}
        </div>
      )}
      {flow.phase === "cancelled" && (
        <p className="kg-muted" role="status" style={{ margin: "8px 0 0" }}>
          Update cancelled; nothing was installed.
          {flow.daemonRestarted === false ? " The background service didn't start again; reopen Keyglass." : ""}
        </p>
      )}
    </section>
  );
};

const componentNote = (c: ComponentStatus): string | null => {
  if (c.state === "updateAvailable" && c.required) return "Required by this version of Keyglass";
  if (c.state === "needsNewerHost") return c.reason ?? "Update Keyglass on this computer first";
  if (c.state === "upToDate" || c.state === "updateAvailable") return c.reason;
  return c.reason;
};

const KeyboardCard: React.FC<{ center: UpdateCenter; onOpenKeyboardSettings: () => void }> = ({
  center,
  onOpenKeyboardSettings,
}) => {
  const kb = center.daemon?.keyboard ?? null;
  const run = center.keyboardRun;
  const running = !!run && !run.done;
  const plan = kb?.plan;
  const canUpdate = !!plan && plan.steps.length > 0;
  return (
    <section className="kg-calm-card" aria-labelledby="kg-upd-keyboard">
      <div className="kg-calm-row">
        <div className="kg-row-title" id="kg-upd-keyboard">
          Keyboard software
        </div>
        {canUpdate && !running && (
          <button type="button" className="kg-btn-primary" onClick={() => void center.updateKeyboard()}>
            Update keyboard
          </button>
        )}
      </div>
      {center.daemon?.error && (
        <p className="kg-muted" style={{ margin: "8px 0 0" }}>
          Couldn't get the latest release list ({center.daemon.error.message}).{" "}
          {center.daemon.indexSource === "bundled" ? "Showing what the release list included with Keyglass knows." : ""}
        </p>
      )}
      {!kb || kb.mode === "disconnected" ? (
        <p className="kg-muted" style={{ margin: "8px 0 0" }}>
          {center.daemonError
            ? "Keyglass's background service isn't answering, so the keyboard's versions aren't known."
            : "Connect the keyboard to see its versions."}
        </p>
      ) : (
        <>
          <table style={{ width: "100%", marginTop: 10, fontSize: 13, borderCollapse: "collapse" }}>
            <thead>
              <tr className="kg-muted" style={{ textAlign: "left" }}>
                <th style={{ fontWeight: 500, paddingBottom: 4 }}>Component</th>
                <th style={{ fontWeight: 500 }}>Installed</th>
                <th style={{ fontWeight: 500 }}>Latest</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {kb.components.map((c) => {
                const note = componentNote(c);
                return (
                  <tr key={c.component} aria-label={COMPONENT_LABELS[c.component]}>
                    <td style={{ padding: "5px 0" }}>
                      {COMPONENT_LABELS[c.component]}
                      {note && (
                        <div className="kg-muted" style={{ fontSize: 11 }}>
                          {note}
                        </div>
                      )}
                    </td>
                    <td>{v(c.installed)}</td>
                    <td>{v(c.latest)}</td>
                    <td style={{ textAlign: "right" }}>
                      {(c.state === "upToDate" || c.state === "updateAvailable") && (
                        <Badge ok={c.state === "upToDate"} />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {kb.mode === "needsConversion" && (
            <div className="kg-calm-row" style={{ marginTop: 10 }}>
              <span className="kg-muted">
                This keyboard runs its factory software. Converting it to Keyglass is in Settings › Keyboard.
              </span>
              <button type="button" className="kg-btn-ghost" onClick={onOpenKeyboardSettings}>
                Open Keyboard settings
              </button>
            </div>
          )}
          {canUpdate && !running && (
            <p className="kg-muted" style={{ margin: "8px 0 0" }}>
              Installs {plan.steps.map((s) => `${COMPONENT_LABELS[s.component]} ${v(s.to)}`).join(", ")}. Keep the
              keyboard connected until it finishes.
            </p>
          )}
          {plan?.reason && !canUpdate && (
            <p className="kg-muted" style={{ margin: "8px 0 0" }}>
              {plan.reason}
            </p>
          )}
        </>
      )}
      {run && (running || run.job) && !run.error && (
        <div style={{ marginTop: 10 }} role="status">
          <div style={{ fontSize: 13 }}>
            {run.done
              ? "Keyboard software updated and verified."
              : run.job?.step
                ? `${run.job.step.label} (step ${run.job.step.index} of ${run.job.step.count})`
                : "Starting the keyboard update…"}
          </div>
          {!run.done && <Progress value={run.job?.progress ?? null} label="Keyboard update progress" />}
        </div>
      )}
      {run?.error && (
        <div className="kg-error-banner" role="alert" style={{ marginTop: 10 }}>
          <strong>The keyboard update didn't finish.</strong> {run.error.message}
          {run.error.recovery ? ` ${run.error.recovery}` : ""}
        </div>
      )}
    </section>
  );
};

interface Review {
  row: ModuleVersionRow;
  preview: InstallPreview;
  token: string;
}

/** Whether an update changes what the module may do, so the person reviews it first. */
function needsReview(row: ModuleVersionRow, preview: InstallPreview): boolean {
  const diff = preview.update_diff;
  if (!diff) return true;
  return diff.executable_or_host_changed || diff.channels_added.length > 0 || !!row.info?.host_changed;
}

const ModulesCard: React.FC<{
  center: UpdateCenter;
  onModulesChanged: () => Promise<void>;
  onOpenStore: () => void;
}> = ({ center, onModulesChanged, onOpenStore }) => {
  const { rows, builtIn } = center.modules;
  const [busy, setBusy] = useState<string | null>(null);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [results, setResults] = useState<Record<string, string>>({});
  const updatable = rows.filter((r) => r.hasUpdate && !r.movedTo && r.info);

  const note = (id: string, text: string) => setResults((prev) => ({ ...prev, [id]: text }));

  const install = async (row: ModuleVersionRow, token: string) => {
    const source = row.info?.source as string;
    const res = await v2Client.installModule(source, true, token);
    note(row.id, `Updated to ${v(res.preview.disclosure.version)}`);
  };

  /** Inspects the update; installs it when nothing it may do changes, otherwise queues a review. */
  const prepare = async (row: ModuleVersionRow): Promise<Review | null> => {
    const source = row.info?.source;
    if (!source) return null;
    const { preview, inspect_token } = await v2Client.inspectModule(source);
    if (needsReview(row, preview)) return { row, preview, token: inspect_token };
    await install(row, inspect_token);
    return null;
  };

  const run = async (targets: ModuleVersionRow[]) => {
    const queued: Review[] = [];
    for (const row of targets) {
      setBusy(row.id);
      try {
        const r = await prepare(row);
        if (r) {
          queued.push(r);
          note(row.id, "Waiting for your review");
        }
      } catch (e) {
        note(row.id, e instanceof Error ? e.message : String(e));
      }
    }
    setBusy(null);
    setReviews((prev) => [...prev, ...queued.filter((q) => !prev.some((p) => p.row.id === q.row.id))]);
    await onModulesChanged();
    await center.refreshModules();
  };

  const approve = async () => {
    const r = reviews[0];
    if (!r) return;
    setBusy(r.row.id);
    try {
      await install(r.row, r.token);
    } catch (e) {
      note(r.row.id, e instanceof Error ? e.message : String(e));
    }
    setBusy(null);
    setReviews((prev) => prev.slice(1));
    await onModulesChanged();
    await center.refreshModules();
  };

  const review = reviews[0];
  return (
    <section className="kg-calm-card" aria-labelledby="kg-upd-modules">
      <div className="kg-calm-row">
        <div className="kg-row-title" id="kg-upd-modules">
          Modules
        </div>
        {updatable.length > 1 && (
          <button type="button" className="kg-btn-primary" disabled={!!busy} onClick={() => void run(updatable)}>
            Update all ({updatable.length})
          </button>
        )}
      </div>
      {review && (
        <div style={{ marginTop: 10 }}>
          <ModuleDisclosureReview
            title="Review Update"
            disclosure={review.preview.disclosure}
            diff={review.preview.update_diff}
            changelog={review.row.info?.changelog}
            approveLabel="Approve & Update"
            busy={busy === review.row.id}
            onApprove={() => void approve()}
            onCancel={() => {
              note(review.row.id, "Not updated");
              setReviews((prev) => prev.slice(1));
            }}
          />
        </div>
      )}
      {center.moduleError && (
        <p className="kg-muted" style={{ margin: "8px 0 0" }}>
          Couldn't check the module lists: {center.moduleError}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="kg-muted" style={{ margin: "8px 0 0" }}>
          No modules installed besides the built-in ones.
        </p>
      ) : (
        <table style={{ width: "100%", marginTop: 10, fontSize: 13, borderCollapse: "collapse" }}>
          <thead>
            <tr className="kg-muted" style={{ textAlign: "left" }}>
              <th style={{ fontWeight: 500, paddingBottom: 4 }}>Module</th>
              <th style={{ fontWeight: 500 }}>Installed</th>
              <th style={{ fontWeight: 500 }}>Latest</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} aria-label={r.name}>
                <td style={{ padding: "5px 0" }}>
                  {r.name}
                  {(results[r.id] || r.movedTo || r.info?.list_name) && (
                    <div className="kg-muted" style={{ fontSize: 11 }}>
                      {results[r.id] ?? (r.movedTo ? `Moved to ${r.movedTo}` : `From ${r.info?.list_name}`)}
                    </div>
                  )}
                </td>
                <td>{v(r.installed)}</td>
                <td>{r.latest ? v(r.latest) : <span className="kg-muted">Not in a module list</span>}</td>
                <td style={{ textAlign: "right" }}>
                  {r.movedTo ? (
                    <button type="button" className="kg-btn-ghost" onClick={onOpenStore}>
                      Migrate…
                    </button>
                  ) : r.hasUpdate && r.info ? (
                    <button
                      type="button"
                      className="kg-btn-primary"
                      disabled={!!busy}
                      aria-label={`Update ${r.name}`}
                      onClick={() => void run([r])}
                    >
                      {busy === r.id ? "Updating…" : "Update"}
                    </button>
                  ) : r.latest ? (
                    <Badge ok />
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {builtIn > 0 && (
        <p className="kg-muted" style={{ margin: "10px 0 0" }}>
          {builtIn} built-in {builtIn === 1 ? "module comes" : "modules come"} with Keyglass and{" "}
          {builtIn === 1 ? "updates" : "update"} with it.
        </p>
      )}
    </section>
  );
};

function someCheckFailed(c: UpdateCenter): boolean {
  return (
    (c.studioFlow.phase === "failed" && c.studioFlow.stage === "check") ||
    !!c.daemonError ||
    !!c.daemon?.error ||
    !!c.moduleError
  );
}

export const UpdatesView: React.FC<Props> = ({
  center,
  onModulesChanged,
  onOpenKeyboardSettings,
  onOpenStore,
  openUrl,
}) => (
  <>
    <SettingsSectionHeader
      title="Updates"
      subtitle={
        center.checking
          ? "Checking…"
          : center.available.length > 0
            ? `${center.available.length} available`
            : someCheckFailed(center)
              ? "Some checks didn't finish"
              : center.checkedAt
                ? "Everything is up to date"
                : "Not checked yet"
      }
      actions={
        <>
          <span className="kg-muted">{ago(center.checkedAt)}</span>
          <button
            type="button"
            className="kg-btn-ghost"
            disabled={center.checking}
            onClick={() => void center.checkNow()}
          >
            {center.checking ? "Checking…" : "Check now"}
          </button>
        </>
      }
    />
    <StudioCard center={center} openUrl={openUrl} />
    <KeyboardCard center={center} onOpenKeyboardSettings={onOpenKeyboardSettings} />
    <ModulesCard center={center} onModulesChanged={onModulesChanged} onOpenStore={onOpenStore} />
  </>
);
