import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import type { NavigationSource } from "../api/navigation";
import type { KeyboardSetupOrigin } from "../api/v2Client";
import { MockDaemon, type MockDaemon as MockDaemonType, mockHostUpdater, mockServices } from "./mockDaemon";
import { memory, upToDateKeyboard, V2Fake } from "./v2Fake";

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

/** Page requests as the tray, a second launch or the macOS app menu send them. */
function launcher(initial: string | null = null) {
  let listener: ((page: string) => void) | null = null;
  const source: NavigationSource = {
    initialPage: async () => initial,
    subscribe: (onPage) => {
      listener = onPage;
      return () => {
        listener = null;
      };
    },
  };
  return {
    source,
    open: (page: string) =>
      act(() => {
        listener?.(page);
      }),
  };
}

function renderApp(daemon: MockDaemonType = upToDateKeyboard(), navigation?: NavigationSource) {
  const hostUpdater = mockHostUpdater(daemon, {
    check: vi.fn(async () => ({ available: false, currentVersion: "1.0.0" })),
  });
  const services = mockServices(daemon, { hostUpdater, ...(navigation ? { navigation } : {}) });
  render(<App services={services} updateOptions={{ pollMs: 5, memory: memory() }} />);
  return { services, hostUpdater };
}

const sidebar = () => within(screen.getByRole("complementary", { name: "Keyglass Modules" }));
const syncControl = () => within(sidebar().getByRole("region", { name: "Keyboard sync" }));
const settingsTabs = () => within(screen.getByRole("navigation", { name: "Settings sections" }));
const currentSection = () => settingsTabs().getByRole("button", { current: "page" }).textContent;

const macSetup: KeyboardSetupOrigin = {
  conflict: true,
  from_other_computer: true,
  local_host_id: "windows-pc",
  remote: {
    host_id: "macos-studio",
    host_name: "Scott's Mac",
    synced_at_ms: Date.now() - 5 * 60_000,
    state_sha256: "s1",
    setup_sha256: "a",
    enabled_modules: ["bg-media", "clock"],
    bg_media: "rain.mp4",
  },
};

it("keeps the sidebar for modules, with module management on the Modules header and app things behind Settings", async () => {
  renderApp();
  await syncControl().findByRole("button", { name: "Sync to keyboard" });

  // One way to manage modules, on the Modules header; nothing app-level is a sidebar item.
  for (const gone of ["Manage Modules", "Hall Actuation", "Updates", "Device & About", "Copy from Keyboard"]) {
    expect(sidebar().queryByRole("button", { name: gone })).toBeNull();
  }
  fireEvent.click(sidebar().getByRole("button", { name: "+ Manage" }));
  expect(screen.getByRole("heading", { level: 1, name: "Manage Modules" })).toBeTruthy();

  // Settings opens at Keyboard, with the sections as tabs.
  fireEvent.click(sidebar().getByRole("button", { name: "Settings" }));
  expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();
  expect(
    settingsTabs()
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Keyboard", "Hall Actuation", "Apps", "Updates", "About"]);
  expect(currentSection()).toBe("Keyboard");
  expect(screen.getByRole("heading", { name: "Keyboard" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Backup & Recovery" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /Return Keyboard → Stock/ })).toBeTruthy();

  fireEvent.click(settingsTabs().getByRole("button", { name: "Hall Actuation" }));
  expect(screen.getByRole("heading", { name: "Hall Actuation" })).toBeTruthy();

  // Leaving and coming back returns to the section shown last.
  fireEvent.click(sidebar().getByRole("button", { name: /Keyglass/ }));
  expect(screen.queryByRole("navigation", { name: "Settings sections" })).toBeNull();
  fireEvent.click(sidebar().getByRole("button", { name: "Settings" }));
  expect(currentSection()).toBe("Hall Actuation");
});

it("counts available updates on the Settings gear and its Updates tab", async () => {
  renderApp(new MockDaemon());
  const gear = await sidebar().findByRole("button", { name: "Settings (2 updates available)" });
  expect(gear.textContent).toContain("2");
  fireEvent.click(gear);
  fireEvent.click(settingsTabs().getByRole("button", { name: "Updates (2 available)" }));
  expect(screen.getByRole("heading", { name: "Updates" })).toBeTruthy();
  cleanup();

  renderApp();
  await sidebar().findByRole("button", { name: "Settings" });
  await waitFor(() => expect(sidebar().queryByRole("button", { name: /updates available/ })).toBeNull());
});

it("shows the sync status in the sidebar and offers Sync, then says this computer synced", async () => {
  renderApp();
  const control = await waitFor(() => {
    const c = syncControl();
    expect(c.getByText("Not synced yet")).toBeTruthy();
    return c;
  });
  expect(control.queryByRole("button", { name: "Copy from keyboard" })).toBeNull();

  fireEvent.click(control.getByRole("button", { name: "Sync to keyboard" }));
  await screen.findByText("Synced to keyboard");
  expect(v2.syncBodies).toEqual([{ force: false }]);
  await syncControl().findByText("Up to date on keyboard");
  expect(syncControl().queryByRole("button", { name: "Sync to keyboard" })).toBeNull();
});

it("offers Copy when the keyboard holds another computer's setup, even after 'Not now', and asks first", async () => {
  v2.origin = macSetup;
  renderApp();
  const banner = await screen.findByRole("region", { name: "This keyboard has a setup from Scott's Mac" });
  expect(syncControl().getByText("Setup from another computer")).toBeTruthy();
  expect(syncControl().getByText("Scott's Mac · 5 min ago")).toBeTruthy();
  expect(syncControl().queryByRole("button", { name: "Sync to keyboard" })).toBeNull();

  fireEvent.click(within(banner).getByRole("button", { name: "Not now" }));
  expect(screen.queryByRole("region", { name: /has a setup from/ })).toBeNull();
  fireEvent.click(syncControl().getByRole("button", { name: "Copy from keyboard" }));

  const dialog = await screen.findByRole("dialog", { name: "Copy Setup from Keyboard to This Computer?" });
  expect(v2.calls).not.toContain("POST /v2/keyboard/adopt");
  fireEvent.click(within(dialog).getByRole("button", { name: "Copy to This Computer" }));
  await screen.findByText(/Copied keyboard setup onto this computer/);
  expect(v2.calls).toContain("POST /v2/keyboard/adopt");

  // Caught up: the keyboard still has the Mac's setup, which this computer now has too.
  await syncControl().findByText("By Scott's Mac");
  expect(syncControl().getByText("Synced 5 min ago")).toBeTruthy();
  expect(syncControl().getByRole("button", { name: "Sync to keyboard" })).toBeTruthy();
});

it("offers nothing to sync while the keyboard isn't connected", async () => {
  v2.usb = "offline";
  renderApp();
  await syncControl().findByText("Keyboard not connected");
  expect(syncControl().queryByRole("button")).toBeNull();
});

it("opens the Settings section the tray, a second launch or the macOS app menu asks for", async () => {
  const nav = launcher("updates");
  const { hostUpdater } = renderApp(upToDateKeyboard(), nav.source);
  // `--page updates` from the tray.
  await waitFor(() => expect(currentSection()).toBe("Updates"));

  // About Keyglass Studio.
  await nav.open("about");
  expect(currentSection()).toBe("About");
  expect(screen.getByRole("region", { name: "Versions" })).toBeTruthy();

  // Settings… opens the section shown last, from anywhere.
  fireEvent.click(sidebar().getByRole("button", { name: /Keyglass/ }));
  await nav.open("settings");
  expect(currentSection()).toBe("About");

  // Check for Updates… opens Updates and checks again.
  await waitFor(() => expect(hostUpdater.check).toHaveBeenCalledTimes(1));
  await nav.open("check-updates");
  expect(currentSection()).toBe("Updates");
  await waitFor(() => expect(hostUpdater.check).toHaveBeenCalledTimes(2));

  // Older launcher names land on their sections.
  await nav.open("firmware");
  expect(currentSection()).toBe("Keyboard");
  await nav.open("actuation");
  expect(currentSection()).toBe("Hall Actuation");
  // Pages Studio doesn't have change nothing.
  await nav.open("nowhere");
  expect(currentSection()).toBe("Hall Actuation");
});

it("opens Settings with Cmd+, or Ctrl+,", async () => {
  renderApp();
  await sidebar().findByRole("button", { name: "Settings" });
  fireEvent.keyDown(window, { key: ",", metaKey: true });
  expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();
  fireEvent.click(settingsTabs().getByRole("button", { name: "About" }));
  fireEvent.click(sidebar().getByRole("button", { name: /Keyglass/ }));
  fireEvent.keyDown(window, { key: ",", ctrlKey: true });
  expect(currentSection()).toBe("About");
});

it("the keyboard display can sleep only when the computer's display sleeps", async () => {
  renderApp();
  fireEvent.click(await sidebar().findByRole("button", { name: "Settings" }));
  const follow = await screen.findByRole("checkbox", { name: /Sleep when the computer’s display sleeps/ });
  await waitFor(() => expect((follow as HTMLInputElement).checked).toBe(true));

  const timer = screen.getByRole("combobox", { name: "Also sleep after no typing for" });
  fireEvent.change(timer, { target: { value: "0" } });
  await waitFor(() => expect(v2.displayPower).toMatchObject({ timeoutSec: 0, followHostDisplay: true }));
  expect(within(timer).getByRole("option", { name: "Never (only when the computer’s display sleeps)" })).toBeTruthy();
  expect(screen.getByText("With no computer connected (on battery), the display stays on.")).toBeTruthy();
});
