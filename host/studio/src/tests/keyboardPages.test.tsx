// The keyboard's own pages (Keymap, Key Faces) and notices about what Studio needs from the person.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, moduleView } from "../App";
import type { NavigationSource } from "../api/navigation";
import type { ModuleNeed, V2ModuleRecord } from "../api/v2Client";
import { FakeVialKeyboard, GRID_KEYS, stubDaemonWithKeyboard } from "./fakeVialKeyboard";
import { mockServices } from "./mockDaemon";
import { installedModule, memory, upToDateKeyboard, V2Fake } from "./v2Fake";

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const sidebar = () => within(screen.getByRole("navigation"));
const notices = () => within(screen.getByRole("region", { name: "Notifications" }));

function mod(id: string, name: string, enabled: boolean): V2ModuleRecord {
  const m = installedModule(id, name);
  return { ...m, tier: "bundled", state: { enabled, config: {} } };
}

/** Page requests as the tray, a second launch or the macOS app menu send them. */
function launcher() {
  let listener: ((page: string) => void) | null = null;
  const source: NavigationSource = {
    initialPage: async () => null,
    subscribe: (onPage) => {
      listener = onPage;
      return () => {
        listener = null;
      };
    },
  };
  return { source, open: (page: string) => act(() => listener?.(page)) };
}

describe("Keymap", () => {
  it("is in the sidebar and edits the keyboard even when this computer's setup has key faces turned off", async () => {
    const kb = new FakeVialKeyboard();
    kb.keymap[0][0][1] = 0x3a; // F1
    kb.keymap[1][0][1] = 0x3b; // F2
    stubDaemonWithKeyboard(kb, {
      retained: { "system/actions": { slots: {} }, "keyboard/geometry": { keys: GRID_KEYS } },
      layerNames: { "0": "macOS", "1": "Windows" },
      // A stale setup from another computer: the key-face modules are off.
      modules: [
        mod("keys-keymap", "Base Keymap Legends", false),
        mod("keys-renderer", "Key Legends & Icons Renderer", false),
      ],
    });
    await act(async () => {
      render(<App />);
    });

    fireEvent.click(await sidebar().findByRole("button", { name: "Keymap" }));
    expect(await screen.findByRole("heading", { name: "Keymap" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("tab", { name: /L1 · Windows/ }));
    fireEvent.click(await screen.findByTitle(/^Key 1 \(/));
    await screen.findByText("Key 1");
    fireEvent.click(screen.getByRole("button", { name: /Make transparent/ }));
    await waitFor(() => expect(kb.keymap[1][0][1]).toBe(0x0001));

    // Studio says what having them off does, and turns them back on.
    const off = within(await notices().findByRole("region", { name: "Key faces are turned off on this computer" }));
    expect(off.getByRole("alert").textContent).toContain(
      "Key Legends & Icons Renderer and Base Keymap Legends are off, so the keys show no legends or icons.",
    );
    fireEvent.click(off.getByRole("button", { name: "Turn back on" }));
    await waitFor(() =>
      expect(notices().queryByRole("region", { name: "Key faces are turned off on this computer" })).toBeNull(),
    );
    expect(sidebar().getByRole("button", { name: "Keymap" })).toBeTruthy();
  });
});

describe("Key Faces", () => {
  it("is one page with your key looks and shortcut hints, and old links land on the right section", async () => {
    const kb = new FakeVialKeyboard();
    stubDaemonWithKeyboard(kb, {
      modules: [
        mod("keys-renderer", "Key Legends & Icons Renderer", true),
        mod("keys-keymap", "Base Keymap Legends", true),
        mod("keys-custom", "Custom Key Faces", true),
        mod("keys-shortcuts", "App & OS Shortcuts", false),
      ],
    });
    const nav = launcher();
    await act(async () => {
      render(
        <App
          services={mockServices(upToDateKeyboard(), { navigation: nav.source })}
          updateOptions={{ pollMs: 60_000, memory: memory() }}
        />,
      );
    });

    // One entry, not one per module.
    await sidebar().findByRole("button", { name: "Key Faces" });
    for (const gone of ["Custom Legends", "Modifier Legends", "QMK Keymap", "Custom Key Faces", "App & OS Shortcuts"]) {
      expect(sidebar().queryByRole("button", { name: gone })).toBeNull();
    }
    fireEvent.click(sidebar().getByRole("button", { name: "Key Faces" }));
    const sections = within(screen.getByRole("tablist", { name: "Key Faces sections" }));
    const looks = sections.getByRole("tab", { name: "Your key looks" });
    const hints = sections.getByRole("tab", { name: "Shortcut hints while holding modifiers" });
    expect(looks.getAttribute("aria-selected")).toBe("true");
    expect(within(screen.getByRole("tabpanel")).getByRole("heading", { name: "Your rules" })).toBeTruthy();

    // Shortcut hints are off on this computer: the section says so and turns them on.
    fireEvent.click(hints);
    expect(hints.getAttribute("aria-selected")).toBe("true");
    const panel = within(screen.getByRole("tabpanel", { name: "Shortcut hints while holding modifiers" }));
    expect(panel.getByText(/Shortcut hints are off on this computer/)).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(panel.queryByText(/Shortcut hints are off/)).toBeNull());

    // The old App shortcuts page and a Key Faces page request land on their sections.
    fireEvent.click(screen.getByTitle("Return to live keyboard overview"));
    nav.open("apps");
    expect(
      within(screen.getByRole("tablist", { name: "Key Faces sections" }))
        .getByRole("tab", { name: "Shortcut hints while holding modifiers" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    nav.open("key-faces");
    expect(
      within(screen.getByRole("tablist", { name: "Key Faces sections" }))
        .getByRole("tab", { name: "Your key looks" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    nav.open("keymap");
    expect(await screen.findByRole("heading", { name: "Keymap" })).toBeTruthy();
  });

  it("sends links to the key-face modules (Home, Manage Modules, other pages) to their page and section", () => {
    expect(moduleView("keys-custom", 7)).toEqual({ kind: "key-faces", section: "looks", focusKey: 7 });
    expect(moduleView("keys-shortcuts")).toEqual({ kind: "key-faces", section: "shortcuts", focusKey: null });
    expect(moduleView("keys-keymap", 3)).toEqual({ kind: "keymap", focusKey: 3 });
    expect(moduleView("widget-clock")).toEqual({ kind: "module", moduleId: "widget-clock", focusKey: null });
  });
});

describe("what modules need from the person", () => {
  const blocked: ModuleNeed[] = [
    {
      module_id: "mqtt-bridge",
      module_name: "MQTT Bridge",
      permission: "local_network",
      detail: "No route to host (os error 65)",
    },
    {
      module_id: "widget-prusa-connect",
      module_name: "Prusa Connect",
      permission: "local_network",
      detail: "macOS blocked Local Network access (Errno 65)",
    },
  ];
  const title = "Keyglass Studio needs Local Network access";
  const tick = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it("asks for Local Network access, opens its settings, and goes away once the modules connect", async () => {
    vi.useFakeTimers();
    const v2 = new V2Fake();
    v2.install();
    v2.moduleNeeds = blocked;
    const services = mockServices(upToDateKeyboard());
    await act(async () => {
      render(<App services={services} updateOptions={{ pollMs: 60_000, memory: memory() }} />);
    });
    await tick(100);

    const notice = within(notices().getByRole("region", { name: title }));
    expect(notice.getByRole("alert").textContent).toContain(
      "MQTT Bridge and Prusa Connect can’t reach devices on your network. macOS blocks this until you allow it: open System Settings → Privacy & Security → Local Network and turn on Keyglass Studio.",
    );
    fireEvent.click(notice.getByRole("button", { name: "Open Local Network Settings" }));
    expect(services.systemSettings.openPermissionSettings).toHaveBeenCalledWith("local_network");
    // Still blocked until the person turns it on, so the notice stays.
    await tick(3500);
    expect(notices().getByRole("region", { name: title })).toBeTruthy();

    v2.moduleNeeds = [];
    await tick(3500);
    expect(notices().queryByRole("region", { name: title })).toBeNull();

    // If it comes back, so does the notice; a dismissal holds while nothing changes.
    v2.moduleNeeds = [blocked[0]];
    await tick(3500);
    const again = within(notices().getByRole("region", { name: title }));
    expect(again.getByRole("alert").textContent).toContain("MQTT Bridge can’t reach devices on your network.");
    fireEvent.click(again.getByRole("button", { name: `Dismiss: ${title}` }));
    await tick(7000);
    expect(notices().queryByRole("region", { name: title })).toBeNull();
  });
});
