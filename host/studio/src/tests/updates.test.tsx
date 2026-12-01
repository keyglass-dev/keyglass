import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import type { NoticeMemory } from "../api/updateCenter";
import type { KeyboardSetupOrigin, ModuleUpdateInfo, V2ModuleRecord } from "../api/v2Client";
import { MockDaemon, type MockDaemon as MockDaemonType, mockHostUpdater, mockServices } from "./mockDaemon";

/** The daemon's v2 routes Studio uses here, answered from plain state the test changes. */
class V2Fake {
  usb = "ofv2";
  modules: V2ModuleRecord[] = [];
  moduleUpdates: ModuleUpdateInfo[] = [];
  origin: KeyboardSetupOrigin = { conflict: false, from_other_computer: false, local_host_id: "windows-pc" };
  /** What `POST /v2/modules/inspect` reports per source. */
  previews: Record<string, { executable_or_host_changed: boolean; channels_added: string[] } | null> = {};
  calls: string[] = [];
  syncBodies: unknown[] = [];

  install() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (method !== "GET") this.calls.push(`${method} ${url}`);
        switch (url) {
          case "/v2/status":
            return Response.json({ pid: 1, modules_rev: 1, usb_protocol: this.usb });
          case "/v2/modules":
            return Response.json({ modules: this.modules, modules_rev: 1 });
          case "/v2/modules/updates":
            return Response.json({ updates: this.moduleUpdates, available_count: 0 });
          case "/v2/keyboard/sync-check":
            return Response.json(this.origin);
          case "/v2/keyboard/keep-local":
            this.origin = { ...this.origin, conflict: false, from_other_computer: false };
            return Response.json(this.origin);
          case "/v2/keyboard/adopt":
            this.origin = { ...this.origin, conflict: false, from_other_computer: false };
            return Response.json({ ok: true, enabled_modules: 3, downloaded_media: [], warnings: [] });
          case "/v2/keyboard/sync":
            this.syncBodies.push(body);
            return Response.json({
              ok: true,
              uploaded_files: ["/home/root/keyglass/v2/modules_state.json"],
              uploaded_bytes: 10,
              skipped_unchanged: 0,
              persisted_verified: true,
              runtime_applied: true,
            });
          case "/v2/modules/inspect": {
            const diff = this.previews[body.source];
            return Response.json({
              inspect_token: `token-${body.source}`,
              preview: {
                disclosure: disclosure(body.source),
                update_diff: diff
                  ? {
                      module_id: body.source,
                      old_version: "1.0.0",
                      new_version: "1.1.0",
                      added_files: [],
                      removed_files: [],
                      modified_files: [],
                      channels_removed: [],
                      summary_lines: diff.executable_or_host_changed ? ["Now runs a program on this computer"] : [],
                      ...diff,
                    }
                  : null,
              },
            });
          }
          case "/v2/modules/install":
            return Response.json({ installed: true, preview: { disclosure: disclosure(body.source) } });
        }
        return Response.json({ error: "Not available in this test" }, { status: 404 });
      }),
    );
  }
}

function disclosure(source: string) {
  return {
    module_id: source,
    name: source,
    version: "1.1.0",
    host_requirement: "none",
    runs_host_process: source.includes("host"),
    host_entrypoint: source.includes("host") ? "host/run" : null,
    has_native_binaries: false,
    has_lua_script: true,
    has_shaders: false,
    subscribes: [],
    publishes: [],
    total_bytes: 10,
    files: [],
    warnings: [],
    summary_lines: [],
  };
}

function installedModule(id: string, name: string, version = "1.0.0"): V2ModuleRecord {
  return {
    id,
    manifest: {
      id,
      name,
      version,
      description: "",
      author: "Test",
      category: "widget",
      stages: [],
      host_requirement: "none",
      slot_capable: false,
      stackable: true,
      entrypoints: {},
      channels: { subscribes: [], publishes: [] },
      settings: [],
    },
    tier: "installed",
    path: `/modules/${id}`,
    healthy: true,
    state: { enabled: false, config: {} },
  };
}

function moduleUpdate(id: string, name: string, to: string): ModuleUpdateInfo {
  return {
    id,
    name,
    current_version: "1.0.0",
    available_version: to,
    has_update: true,
    source: id,
    list_name: "Official",
  };
}

function memory(): NoticeMemory & { keys: string[] } {
  const m = {
    keys: [] as string[],
    told: () => new Set(m.keys),
    remember: (keys: string[]) => {
      m.keys = keys;
    },
  };
  return m;
}

const upToDateKeyboard = () => {
  const d = new MockDaemon();
  for (const c of d.status.keyboard.components) {
    c.installed = "1.0.1";
    c.latest = "1.0.1";
    c.state = "upToDate";
  }
  d.status.keyboard.plan = null;
  d.status.host = { installed: "1.0.0", latest: "1.0.0", state: "upToDate", reason: null, notesUrl: null };
  return d;
};

let v2: V2Fake;

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  v2 = new V2Fake();
  v2.install();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderApp(daemon: MockDaemonType, opts: { memory?: NoticeMemory; hostCheck?: () => Promise<unknown> } = {}) {
  const hostUpdater = mockHostUpdater(
    daemon,
    opts.hostCheck ? { check: vi.fn(opts.hostCheck) as never } : { check: vi.fn(async () => noUpdate) },
  );
  const services = mockServices(daemon, { hostUpdater });
  render(<App services={services} updateOptions={{ pollMs: 5, memory: opts.memory ?? memory() }} />);
  return { services, hostUpdater };
}

const noUpdate = { available: false, currentVersion: "1.0.0" };
const newRelease = { available: true, currentVersion: "1.0.0", version: "1.1.0", notes: "Faster sync" };

const sidebar = () => within(screen.getByRole("complementary", { name: "Keyglass Modules" }));

it("shows what's installed and what's newest for Keyglass, the keyboard and modules, even when all is current", async () => {
  v2.modules = [installedModule("weather", "Weather")];
  v2.moduleUpdates = [{ ...moduleUpdate("weather", "Weather", "1.0.0"), has_update: false }];
  renderApp(upToDateKeyboard());

  fireEvent.click(await sidebar().findByRole("button", { name: "Updates" }));
  await screen.findByText("Everything is up to date");

  const studio = screen.getByRole("region", { name: "Keyglass on this computer" });
  expect(studio.textContent).toContain("Installed v1.0.0 · Latest v1.0.0");
  expect(within(studio).queryByRole("button", { name: "Update Keyglass" })).toBeNull();

  const keyboard = screen.getByRole("region", { name: "Keyboard software" });
  expect(within(keyboard).getByRole("row", { name: "Display" }).textContent).toContain("v1.0.1");
  expect(within(keyboard).queryByRole("button", { name: "Update keyboard" })).toBeNull();

  const modules = screen.getByRole("region", { name: "Modules" });
  const weather = within(modules).getByRole("row", { name: "Weather" });
  expect(weather.textContent).toContain("v1.0.0");
  expect(within(weather).getByText("Up to date")).toBeTruthy();
  // Nothing to announce.
  expect(screen.queryByRole("status", { name: "Updates available" })).toBeNull();
});

it("announces new updates once, counts them in the sidebar and links to the Updates page", async () => {
  v2.modules = [installedModule("weather", "Weather")];
  v2.moduleUpdates = [moduleUpdate("weather", "Weather", "1.2.0")];
  const mem = memory();
  renderApp(new MockDaemon(), { memory: mem, hostCheck: async () => newRelease });

  const notice = await screen.findByRole("status", { name: "Updates available" });
  expect(notice.textContent).toContain("4 updates are available");
  expect(notice.textContent).toContain("Keyglass 1.1.0");
  expect(notice.textContent).toContain("Keyboard bridge 1.0.1");
  expect(notice.textContent).toContain("Weather 1.2.0");
  expect(sidebar().getByRole("button", { name: "Updates (4 available)" })).toBeTruthy();

  fireEvent.click(within(notice).getByRole("button", { name: "View updates" }));
  expect(screen.getByRole("heading", { name: "Updates" })).toBeTruthy();
  expect(screen.queryByRole("status", { name: "Updates available" })).toBeNull();

  // Opening Studio again with the same versions available: the badge stays, no second notice.
  cleanup();
  renderApp(new MockDaemon(), { memory: mem, hostCheck: async () => newRelease });
  await sidebar().findByRole("button", { name: "Updates (4 available)" });
  expect(screen.queryByRole("status", { name: "Updates available" })).toBeNull();

  // A newer Keyglass is announced, on its own.
  cleanup();
  renderApp(new MockDaemon(), { memory: mem, hostCheck: async () => ({ ...newRelease, version: "1.2.0" }) });
  const again = await screen.findByRole("status", { name: "Updates available" });
  expect(again.textContent).toContain("An update is available");
  expect(again.textContent).toContain("Keyglass 1.2.0");
});

it("checks again every few hours while Studio is open", async () => {
  const daemon = upToDateKeyboard();
  let release: unknown = noUpdate;
  const hostUpdater = mockHostUpdater(daemon, { check: vi.fn(async () => release) as never });
  render(
    <App
      services={mockServices(daemon, { hostUpdater })}
      updateOptions={{ pollMs: 5, intervalMs: 60, memory: memory() }}
    />,
  );
  await waitFor(() => expect(hostUpdater.check).toHaveBeenCalled());
  release = newRelease;
  const notice = await screen.findByRole("status", { name: "Updates available" }, { timeout: 2000 });
  expect(notice.textContent).toContain("Keyglass 1.1.0");
});

it("updates Keyglass with the desktop updater: download, stop the service, install, restart", async () => {
  const daemon = upToDateKeyboard();
  renderApp(daemon, { hostCheck: async () => newRelease });
  fireEvent.click(await sidebar().findByRole("button", { name: /^Updates/ }));
  const studio = screen.getByRole("region", { name: "Keyglass on this computer" });
  await within(studio).findByText(/Latest/);
  await waitFor(() => expect(studio.textContent).toContain("Latest v1.1.0"));

  fireEvent.click(within(studio).getByRole("button", { name: "Update Keyglass" }));
  await within(studio).findByText("Restarting Keyglass…");
  expect(daemon.events).toEqual(
    expect.arrayContaining(["lifecycle:stop", "exited", "install", "start:serviceOnly", "relaunch"]),
  );
  expect(daemon.events.indexOf("install")).toBeGreaterThan(daemon.events.indexOf("exited"));
  expect(daemon.events).not.toContain("install-while-daemon-running");
});

it("says plainly when the Keyglass update can't be downloaded, and nothing was stopped", async () => {
  const daemon = upToDateKeyboard();
  const hostUpdater = mockHostUpdater(daemon, {
    check: vi.fn(async () => newRelease),
    download: vi.fn(async () => {
      throw new Error("The signature didn't verify");
    }),
  });
  render(<App services={mockServices(daemon, { hostUpdater })} updateOptions={{ pollMs: 5, memory: memory() }} />);
  fireEvent.click(await sidebar().findByRole("button", { name: /^Updates/ }));
  const studio = screen.getByRole("region", { name: "Keyglass on this computer" });
  fireEvent.click(await within(studio).findByRole("button", { name: "Update Keyglass" }));
  const alert = await within(studio).findByRole("alert");
  expect(alert.textContent).toContain("The update couldn't be downloaded.");
  expect(alert.textContent).toContain("The signature didn't verify");
  expect(daemon.events).not.toContain("lifecycle:stop");
});

it("updates the keyboard through the signed update job and shows its progress", async () => {
  const daemon = new MockDaemon();
  renderApp(daemon);
  fireEvent.click(await sidebar().findByRole("button", { name: /^Updates/ }));
  const keyboard = screen.getByRole("region", { name: "Keyboard software" });
  expect(within(keyboard).getByRole("row", { name: "Keyboard bridge" }).textContent).toMatch(/v1\.0\.0.*v1\.0\.1/);
  expect(keyboard.textContent).toContain("Installs Keyboard bridge v1.0.1, Display v1.0.1");

  fireEvent.click(within(keyboard).getByRole("button", { name: "Update keyboard" }));
  await within(keyboard).findByText("Installing bridge 1.0.1 (step 1 of 2)");
  expect(daemon.events).toContain("apply:plan");
  expect(within(keyboard).getByRole("progressbar", { name: "Keyboard update progress" })).toBeTruthy();

  const jobId = [...daemon.jobs.keys()][0];
  daemon.progress(jobId, { step: { index: 2, count: 2, label: "Installing display 1.0.1" }, progress: 0.5 });
  await within(keyboard).findByText("Installing display 1.0.1 (step 2 of 2)");
  act(() => daemon.finish(jobId, "succeeded"));
  await within(keyboard).findByText("Keyboard software updated and verified.");
});

it("explains a failed keyboard update", async () => {
  const daemon = new MockDaemon();
  renderApp(daemon);
  fireEvent.click(await sidebar().findByRole("button", { name: /^Updates/ }));
  const keyboard = screen.getByRole("region", { name: "Keyboard software" });
  fireEvent.click(within(keyboard).getByRole("button", { name: "Update keyboard" }));
  await within(keyboard).findByText(/step 1 of 2/);
  const jobId = [...daemon.jobs.keys()][0];
  act(() => daemon.finish(jobId, "failed", { code: "keyboardDisconnected", message: "USB went away", recovery: null }));
  const alert = await within(keyboard).findByRole("alert");
  expect(alert.textContent).toContain("The keyboard was disconnected.");
  expect(alert.textContent).toContain("Reconnect the keyboard.");
});

it("updates modules, asking first only about the update that changes what a module may do", async () => {
  v2.modules = [installedModule("clock", "Clock"), installedModule("host-meter", "Host Meter")];
  v2.moduleUpdates = [moduleUpdate("clock", "Clock", "1.1.0"), moduleUpdate("host-meter", "Host Meter", "1.1.0")];
  v2.previews = {
    clock: { executable_or_host_changed: false, channels_added: [] },
    "host-meter": { executable_or_host_changed: true, channels_added: [] },
  };
  renderApp(upToDateKeyboard());
  fireEvent.click(await sidebar().findByRole("button", { name: /^Updates/ }));
  const modules = screen.getByRole("region", { name: "Modules" });
  fireEvent.click(await within(modules).findByRole("button", { name: "Update all (2)" }));

  const review = await within(modules).findByRole("region", { name: "Review Update" });
  expect(review.textContent).toContain("Now runs a program on this computer");
  expect(v2.calls).toContain("POST /v2/modules/install");
  expect(v2.calls.filter((c) => c === "POST /v2/modules/install")).toHaveLength(1);
  expect(within(modules).getByRole("row", { name: "Clock" }).textContent).toContain("Updated to v1.1.0");
  expect(within(modules).getByRole("row", { name: "Host Meter" }).textContent).toContain("Waiting for your review");

  fireEvent.click(within(review).getByRole("button", { name: "Approve & Update" }));
  await waitFor(() => expect(within(modules).queryByRole("region", { name: "Review Update" })).toBeNull());
  expect(v2.calls.filter((c) => c === "POST /v2/modules/install")).toHaveLength(2);
  expect(within(modules).getByRole("row", { name: "Host Meter" }).textContent).toContain("Updated to v1.1.0");
});

const macSetup: KeyboardSetupOrigin = {
  conflict: true,
  from_other_computer: true,
  local_host_id: "windows-pc",
  remote: {
    host_id: "macos-studio",
    host_name: "Scott's Mac",
    synced_at_ms: Date.now() - 60_000,
    state_sha256: "s1",
    setup_sha256: "a",
    enabled_modules: ["bg-media", "clock"],
    bg_media: "rain.mp4",
  },
};

it("offers the keyboard's setup from another computer when the keyboard connects, and copies it in one click", async () => {
  v2.origin = macSetup;
  renderApp(upToDateKeyboard());
  const banner = await screen.findByRole("region", { name: "This keyboard has a setup from Scott's Mac" });
  expect(banner.textContent).toContain("2 active modules");
  expect(v2.calls).not.toContain("POST /v2/keyboard/adopt");

  fireEvent.click(within(banner).getByRole("button", { name: "Copy setup from keyboard" }));
  await screen.findByText(/Copied keyboard setup onto this computer/);
  expect(v2.calls).toContain("POST /v2/keyboard/adopt");
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "This keyboard has a setup from Scott's Mac" })).toBeNull(),
  );
});

it("keeps this computer's setup on request; the next sync replaces the keyboard's without asking again", async () => {
  v2.origin = macSetup;
  renderApp(upToDateKeyboard());
  const banner = await screen.findByRole("region", { name: "This keyboard has a setup from Scott's Mac" });
  fireEvent.click(within(banner).getByRole("button", { name: "Keep this computer's setup" }));
  await screen.findByText(/Keeping this computer's setup/);
  expect(v2.calls).toContain("POST /v2/keyboard/keep-local");
  expect(v2.calls).not.toContain("POST /v2/keyboard/adopt");
  expect(screen.queryByRole("region", { name: /has a setup from/ })).toBeNull();

  fireEvent.click(sidebar().getByRole("button", { name: "Sync to Keyboard" }));
  await screen.findByText(/Settings active on keyboard/);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(v2.syncBodies).toEqual([{ force: false }]);
});

it("'Not now' hides the offer until the keyboard is connected again, and changes nothing", async () => {
  v2.origin = macSetup;
  renderApp(upToDateKeyboard());
  const banner = await screen.findByRole("region", { name: "This keyboard has a setup from Scott's Mac" });
  fireEvent.click(within(banner).getByRole("button", { name: "Not now" }));
  expect(screen.queryByRole("region", { name: /has a setup from/ })).toBeNull();
  expect(v2.calls.filter((c) => c.includes("/v2/keyboard/"))).toEqual([]);

  v2.usb = "offline";
  await sidebar().findByText("Offline", {}, { timeout: 5000 });
  v2.usb = "ofv2";
  await screen.findByRole("region", { name: "This keyboard has a setup from Scott's Mac" }, { timeout: 5000 });
}, 15_000);

it("Device & About shows the versions up top and no update channel", async () => {
  renderApp(new MockDaemon());
  fireEvent.click(await sidebar().findByRole("button", { name: /Device & About/ }));
  const versions = screen.getByRole("region", { name: "Versions" });
  await waitFor(() => expect(versions.textContent).toContain("Background servicev1.0.0"));
  expect(versions.textContent).toContain("Keyglass on this computerv1.0.0");
  expect(versions.textContent).toContain("Keyboard bridgev1.0.0");
  expect(versions.textContent).toContain("2 updates available");
  expect(screen.queryByText("Channel:")).toBeNull();
  expect(screen.queryByRole("option", { name: "Beta" })).toBeNull();
  fireEvent.click(within(versions).getByRole("button", { name: "Updates →" }));
  expect(screen.getByRole("heading", { name: "Updates" })).toBeTruthy();
});
