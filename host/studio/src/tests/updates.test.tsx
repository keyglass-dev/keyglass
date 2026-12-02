import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import type { NoticeMemory } from "../api/updateCenter";
import type { KeyboardSetupOrigin } from "../api/v2Client";
import { MockDaemon, type MockDaemon as MockDaemonType, mockHostUpdater, mockServices } from "./mockDaemon";
import { installedModule, memory, moduleUpdate, upToDateKeyboard, V2Fake } from "./v2Fake";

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

/** Opens Settings from the sidebar's gear, then one of its sections. */
async function openSettings(section: string) {
  fireEvent.click(await sidebar().findByRole("button", { name: /^Settings/ }));
  const tabs = within(screen.getByRole("navigation", { name: "Settings sections" }));
  fireEvent.click(tabs.getByRole("button", { name: new RegExp(`^${section}`) }));
}

it("shows what's installed and what's newest for Keyglass, the keyboard and modules, even when all is current", async () => {
  v2.modules = [installedModule("weather", "Weather")];
  v2.moduleUpdates = [{ ...moduleUpdate("weather", "Weather", "1.0.0"), has_update: false }];
  renderApp(upToDateKeyboard());

  await openSettings("Updates");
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
  expect(screen.queryByRole("region", { name: "Updates available" })).toBeNull();
});

it("announces new updates once, counts them on the Settings gear and links to Settings › Updates", async () => {
  v2.modules = [installedModule("weather", "Weather")];
  v2.moduleUpdates = [moduleUpdate("weather", "Weather", "1.2.0")];
  const mem = memory();
  renderApp(new MockDaemon(), { memory: mem, hostCheck: async () => newRelease });

  const notice = await screen.findByRole("region", { name: "Updates available" });
  expect(notice.textContent).toContain("4 updates are available");
  expect(notice.textContent).toContain("Keyglass 1.1.0");
  expect(notice.textContent).toContain("Keyboard bridge 1.0.1");
  expect(notice.textContent).toContain("Weather 1.2.0");
  expect(sidebar().getByRole("button", { name: "Settings (4 updates available)" })).toBeTruthy();

  fireEvent.click(within(notice).getByRole("button", { name: "View updates" }));
  expect(screen.getByRole("heading", { name: "Updates" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Updates (4 available)", current: "page" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Updates available" })).toBeNull();

  // Opening Studio again with the same versions available: the badge stays, no second notice.
  cleanup();
  renderApp(new MockDaemon(), { memory: mem, hostCheck: async () => newRelease });
  await sidebar().findByRole("button", { name: "Settings (4 updates available)" });
  expect(screen.queryByRole("region", { name: "Updates available" })).toBeNull();

  // A newer Keyglass is announced, on its own.
  cleanup();
  renderApp(new MockDaemon(), { memory: mem, hostCheck: async () => ({ ...newRelease, version: "1.2.0" }) });
  const again = await screen.findByRole("region", { name: "Updates available" });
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
  const notice = await screen.findByRole("region", { name: "Updates available" }, { timeout: 2000 });
  expect(notice.textContent).toContain("Keyglass 1.1.0");
});

it("updates Keyglass with the desktop updater: download, stop the service, install, restart", async () => {
  const daemon = upToDateKeyboard();
  renderApp(daemon, { hostCheck: async () => newRelease });
  await openSettings("Updates");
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
  await openSettings("Updates");
  const studio = screen.getByRole("region", { name: "Keyglass on this computer" });
  fireEvent.click(await within(studio).findByRole("button", { name: "Update Keyglass" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("The update couldn't be downloaded.");
  expect(alert.textContent).toContain("The signature didn't verify");
  expect(daemon.events).not.toContain("lifecycle:stop");
});

it("updates the keyboard through the signed update job and shows its progress", async () => {
  const daemon = new MockDaemon();
  renderApp(daemon);
  await openSettings("Updates");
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
  await screen.findByText("Keyboard software updated and verified.");
});

it("explains a failed keyboard update", async () => {
  const daemon = new MockDaemon();
  renderApp(daemon);
  await openSettings("Updates");
  const keyboard = screen.getByRole("region", { name: "Keyboard software" });
  fireEvent.click(within(keyboard).getByRole("button", { name: "Update keyboard" }));
  await within(keyboard).findByText(/step 1 of 2/);
  const jobId = [...daemon.jobs.keys()][0];
  act(() => daemon.finish(jobId, "failed", { code: "keyboardDisconnected", message: "USB went away", recovery: null }));
  const alert = await screen.findByRole("alert");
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
  await openSettings("Updates");
  const modules = screen.getByRole("region", { name: "Modules" });
  fireEvent.click(await within(modules).findByRole("button", { name: "Update all (2)" }));

  const review = await within(modules).findByRole("region", { name: "Review Update" });
  expect(review.textContent).toContain("Now runs a program on this computer");
  expect(v2.calls).toContain("POST /v2/modules/install");
  expect(v2.calls.filter((c) => c === "POST /v2/modules/install")).toHaveLength(1);
  expect(screen.getByText("Updated Clock to v1.1.0")).toBeTruthy();
  expect(within(modules).getByRole("row", { name: "Host Meter" }).textContent).toContain("Waiting for your review");

  fireEvent.click(within(review).getByRole("button", { name: "Approve & Update" }));
  await waitFor(() => expect(within(modules).queryByRole("region", { name: "Review Update" })).toBeNull());
  expect(v2.calls.filter((c) => c === "POST /v2/modules/install")).toHaveLength(2);
  expect(screen.getByText("Updated Host Meter to v1.1.0")).toBeTruthy();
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

it("shows the Sync control as soon as the daemon reports changed setup, and hides it after sync", async () => {
  v2.origin = {
    ...macSetup,
    conflict: false,
    from_other_computer: false,
    local_host_id: macSetup.remote?.host_id ?? "test-mac",
    in_sync: true,
  };
  renderApp(upToDateKeyboard());
  const sync = await screen.findByRole("region", { name: "Keyboard sync" });
  await within(sync).findByText("Up to date on keyboard");
  expect(within(sync).queryByRole("button", { name: "Sync to keyboard" })).toBeNull();

  act(() => {
    v2.origin = { ...v2.origin, in_sync: false };
    v2.publishSetup();
  });
  await within(sync).findByText("Changes not on keyboard");
  expect(v2.syncCheckReads).toBe(0);
  fireEvent.click(within(sync).getByRole("button", { name: "Sync to keyboard" }));
  await within(sync).findByText("Up to date on keyboard");
  expect(within(sync).queryByRole("button", { name: "Sync to keyboard" })).toBeNull();
});

it("recovers the retained status if the connection dropped while a change was made", async () => {
  v2.origin = {
    ...macSetup,
    conflict: false,
    from_other_computer: false,
    local_host_id: macSetup.remote?.host_id ?? "test-mac",
    in_sync: true,
  };
  renderApp(upToDateKeyboard());
  const sync = await screen.findByRole("region", { name: "Keyboard sync" });
  await within(sync).findByText("Up to date on keyboard");
  act(() => {
    v2.setupStreamAvailable = false;
    v2.origin = { ...v2.origin, in_sync: false };
    v2.publishSetup();
  });
  await within(sync).findByText("Last sync not known");
  v2.setupStreamAvailable = true;
  await within(sync).findByText("Changes not on keyboard");
  expect(v2.syncCheckReads).toBe(0);
});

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

it("reviews the selected full package before copying; unavailable and deselected modules are explicitly skipped", async () => {
  v2.origin = macSetup;
  const need = (id: string, name: string) => ({
    id,
    name,
    source: id,
    required_version: "1.0.0",
    installed_version: null,
    note: null,
  });
  v2.keyboardNeeds = [
    need("printer-host-network", "Prusa Connect"),
    need("buttons", "MQTT Buttons"),
    { ...need("local-clock", "Local Clock"), source: null, note: "Get the full package from the other computer." },
  ];
  renderApp(upToDateKeyboard());
  fireEvent.click(await screen.findByRole("button", { name: "Copy setup from keyboard" }));
  const dialog = within(await screen.findByRole("dialog", { name: /Modules for the keyboard/ }));
  expect(dialog.getByText(/Get the full package/)).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Install all available" })).toBeTruthy();
  fireEvent.click(dialog.getByRole("checkbox", { name: "MQTT Buttons" }));
  fireEvent.click(dialog.getByRole("button", { name: "Install selected" }));
  expect(await dialog.findByText(/outbound host network/)).toBeTruthy();
  expect(dialog.getByText(/runs on your computer with your user permissions/)).toBeTruthy();
  expect(v2.installBodies).toEqual([]);
  expect(v2.origin.from_other_computer).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Approve and install Prusa Connect" }));
  await screen.findByText(/Copied keyboard setup/);
  expect(v2.installBodies).toEqual([
    { source: "printer-host-network", inspect_token: "token-printer-host-network", accept_disclosure: true },
  ]);
  expect(v2.adoptBodies).toEqual([{}, { setup_id: "from-mac", skip_modules: ["buttons", "local-clock"] }]);
});

it("offers to restore a missing enabled local module without copying the keyboard", async () => {
  v2.localNeeds = [
    { id: "clock", name: "Desk Clock", required_version: null, installed_version: null, source: "clock", note: null },
  ];
  renderApp(upToDateKeyboard());
  const dialog = within(await screen.findByRole("dialog", { name: /missing from this computer/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Install all available" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Approve and install Desk Clock" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(v2.installBodies).toHaveLength(1);
  expect(v2.adoptBodies).toEqual([]);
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

  fireEvent.click(sidebar().getByRole("button", { name: "Sync to keyboard" }));
  await screen.findByText("Synced to keyboard");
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

it("Settings › About shows every version and no update channel", async () => {
  renderApp(new MockDaemon());
  await openSettings("About");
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

it("an update applied somewhere else (fluxctl, another window) stops being offered as soon as the module changes", async () => {
  v2.modules = [installedModule("game-doom", "DOOM")];
  v2.moduleUpdates = [moduleUpdate("game-doom", "DOOM", "1.1.0")];
  renderApp(upToDateKeyboard());
  expect(await sidebar().findByRole("button", { name: "Settings (1 update available)" })).toBeTruthy();

  // Updated from the command line: the daemon's module list and its update check both change.
  v2.modules = [installedModule("game-doom", "DOOM", "1.1.0")];
  v2.moduleUpdates = [{ ...moduleUpdate("game-doom", "DOOM", "1.1.0"), current_version: "1.1.0", has_update: false }];
  v2.modulesRev++;

  expect(await sidebar().findByRole("button", { name: "Settings" }, { timeout: 8000 })).toBeTruthy();
}, 15000);
