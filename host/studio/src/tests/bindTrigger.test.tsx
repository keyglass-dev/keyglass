/**
 * Binding an action asks how the selected key should trigger it: instead of what it does, when
 * held, when double-tapped, or pressed together with other keys. Each is one undoable step.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import type { V2ModuleRecord } from "../api/v2Client";
import { QmkKeymapView } from "../components/QmkKeymapView";
import { FakeVialKeyboard, GRID_KEYS, stubDaemonWithKeyboard } from "./fakeVialKeyboard";
import { renderWithNotifications as render } from "./renderWithNotifications";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const KC_ESC = 0x29;
const KC_ENTER = 0x28;
const KC_A = 0x04;
const MT_CTRL_ESC = 0x2129;
const LT1_ESC = 0x4129;
const TD = (n: number) => 0x5700 + n;
const DOOM = 0x7e20;
const ESC_KEY = 0; // R0 C0
const ENTER_KEY = 1; // R0 C1
const ACTIONS = {
  slots: { "32": { action_id: "doom.toggle", module_id: "doom", label: "Play / Exit DOOM", keycode: DOOM } },
};
const EMPTY_TD = { on_tap: 0, on_hold: 0, on_double_tap: 0, on_tap_hold: 0, tapping_term_ms: 0 };

function keyButton(index: number) {
  return screen.getByTitle(new RegExp(`^Key ${index} \\(`));
}

function toast(name: string | RegExp) {
  return within(screen.getByRole("region", { name: "Notifications" })).findByRole("region", { name });
}

async function openEditor(setup: (kb: FakeVialKeyboard) => void = () => {}, kb = new FakeVialKeyboard()) {
  kb.keymap[0][0][0] = KC_ESC;
  kb.keymap[0][0][1] = KC_ENTER;
  setup(kb);
  stubDaemonWithKeyboard(kb, {
    retained: { "system/actions": ACTIONS },
    layerNames: { "0": "macOS", "1": "Nav" },
  });
  render(<QmkKeymapView keys={GRID_KEYS} initialKey={ESC_KEY} />);
  await screen.findByRole("tab", { name: /L15/ });
  await waitFor(() => expect(keyButton(ENTER_KEY).getAttribute("title")).toMatch(/Enter/));
  return kb;
}

/** Right-clicks Play / Exit DOOM in Module Action and returns the "how is it triggered" question. */
async function chooseDoom() {
  fireEvent.click(screen.getByRole("tab", { name: "Module Action" }));
  fireEvent.contextMenu(await screen.findByRole("button", { name: /Play \/ Exit DOOM/ }));
  return screen.findByRole("region", { name: "Bind Play / Exit DOOM" });
}

describe("bind an action when a key is held", () => {
  it("Esc still types Esc on tap, holding runs the action, and one Undo restores Esc exactly", async () => {
    const kb = await openEditor();
    const ask = await chooseDoom();
    // Nothing changes until the person says how.
    expect(kb.keymap[0][0][0]).toBe(KC_ESC);
    fireEvent.click(within(ask).getByRole("radio", { name: /When Esc is held/ }));
    expect(within(ask).getByText(/A tap now waits a moment \(up to 200 ms\)/)).toBeTruthy();
    expect(within(ask).getByRole("status", { name: "After binding" }).textContent).toMatch(
      /Tap: Esc · Hold: Play \/ Exit DOOM/,
    );
    fireEvent.click(within(ask).getByRole("button", { name: "Bind to holding Esc" }));

    await waitFor(() => expect(kb.keymap[0][0][0]).toBe(TD(0)));
    expect(kb.tapDances[0]).toEqual({ ...EMPTY_TD, on_tap: KC_ESC, on_hold: DOOM, tapping_term_ms: 200 });
    const done = await toast("Hold Esc on macOS → Play / Exit DOOM");
    // The key shows what it does, as the keyboard read it back.
    expect(keyButton(ESC_KEY).getAttribute("title")).toMatch(/Tap: Esc · Hold: Play \/ Exit DOOM/);
    expect(screen.getByText(/Tap: Esc · Hold: Play \/ Exit DOOM \(Tap Dance 0\)/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Bind Play / Exit DOOM" })).toBeNull();

    fireEvent.click(within(done).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(kb.keymap[0][0][0]).toBe(KC_ESC));
    expect(kb.tapDances[0]).toEqual(EMPTY_TD);
    expect(await toast("Undid: Hold Esc on macOS → Play / Exit DOOM")).toBeTruthy();
  });

  it("says what a Mod-Tap's hold used to do before binding, and keeps its tap", async () => {
    const kb = await openEditor((k) => {
      k.keymap[0][0][0] = MT_CTRL_ESC;
    });
    const ask = await chooseDoom();
    fireEvent.click(within(ask).getByRole("radio", { name: /When Esc is held/ }));
    const lost = within(ask).getByRole("list", { name: "What stops working" });
    expect(lost.textContent).toBe("Holding Esc no longer does Ctrl.");
    // A Mod-Tap already waits to tell a tap from a hold; no need to say it again.
    expect(within(ask).queryByText(/waits a moment/)).toBeNull();
    fireEvent.click(within(ask).getByRole("button", { name: "Bind to holding Esc" }));
    await waitFor(() => expect(kb.keymap[0][0][0]).toBe(TD(0)));
    expect(kb.tapDances[0]).toMatchObject({ on_tap: KC_ESC, on_hold: DOOM });
  });

  it("changes only the hold of a key that's already a tap dance", async () => {
    const kb = await openEditor((k) => {
      k.keymap[0][0][0] = TD(3);
      k.tapDances[3] = { ...EMPTY_TD, on_tap: KC_ESC, on_double_tap: KC_A, tapping_term_ms: 180 };
    });
    const ask = await chooseDoom();
    fireEvent.click(within(ask).getByRole("radio", { name: /When Esc is held/ }));
    fireEvent.click(within(ask).getByRole("button", { name: "Bind to holding Esc" }));
    await waitFor(() => expect(kb.tapDances[3].on_hold).toBe(DOOM));
    expect(kb.tapDances[3]).toEqual({
      on_tap: KC_ESC,
      on_hold: DOOM,
      on_double_tap: KC_A,
      on_tap_hold: 0,
      tapping_term_ms: 180,
    });
    expect(kb.keymap[0][0][0]).toBe(TD(3));
    const done = await toast("Hold Esc on macOS → Play / Exit DOOM");
    fireEvent.click(within(done).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(kb.tapDances[3].on_hold).toBe(0));
  });

  it("says so when every tap dance is in use, and binds nothing", async () => {
    const kb = new FakeVialKeyboard({ tapDances: 2 });
    await openEditor((k) => {
      k.tapDances[0] = { ...EMPTY_TD, on_tap: KC_A, on_hold: 0xe0 };
      k.tapDances[1] = { ...EMPTY_TD, on_tap: KC_A, on_hold: 0xe1 };
    }, kb);
    const ask = await chooseDoom();
    fireEvent.click(within(ask).getByRole("radio", { name: /When Esc is held/ }));
    expect(within(ask).getByRole("note").textContent).toMatch(/All 2 tap dances are in use/);
    expect((within(ask).getByRole("button", { name: "Bind to holding Esc" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("warns before taking away the only way to reach a layer", async () => {
    const kb = await openEditor((k) => {
      k.keymap[0][0][0] = LT1_ESC;
    });
    const ask = await chooseDoom();
    fireEvent.click(within(ask).getByRole("radio", { name: /When Esc is held/ }));
    expect(within(ask).getByRole("list", { name: "What stops working" }).textContent).toMatch(
      /Esc is the only key that turns on L1 · Nav\. Afterwards nothing on the keyboard can reach that layer\./,
    );
    fireEvent.click(within(ask).getByRole("button", { name: "Bind to holding Esc anyway" }));
    await waitFor(() => expect(kb.keymap[0][0][0]).toBe(TD(0)));
  });
});

describe("bind an action to a double tap", () => {
  it("keeps a Mod-Tap's tap and hold, and two quick taps run the action", async () => {
    const kb = await openEditor((k) => {
      k.keymap[0][0][0] = MT_CTRL_ESC;
    });
    const ask = await chooseDoom();
    fireEvent.click(within(ask).getByRole("radio", { name: /When Esc is double-tapped/ }));
    expect(within(ask).queryByRole("list", { name: "What stops working" })).toBeNull();
    fireEvent.click(within(ask).getByRole("button", { name: "Bind to double-tapping Esc" }));
    await waitFor(() => expect(kb.keymap[0][0][0]).toBe(TD(0)));
    expect(kb.tapDances[0]).toMatchObject({ on_tap: KC_ESC, on_hold: 0xe0, on_double_tap: DOOM });
    expect(await toast("Double-tap Esc on macOS → Play / Exit DOOM")).toBeTruthy();
    expect(keyButton(ESC_KEY).getAttribute("title")).toMatch(/Double tap: Play \/ Exit DOOM/);
  });
});

describe("bind an action to keys pressed together", () => {
  it("Esc + Enter runs the action, both keys are unchanged, and Undo removes the combo", async () => {
    const kb = await openEditor();
    const ask = await chooseDoom();
    fireEvent.click(within(ask).getByRole("radio", { name: /When Esc is pressed together/ }));
    expect(within(ask).getByRole("note").textContent).toMatch(/Click the other key/);
    // Clicking a key now picks it for the combo, rather than selecting it.
    fireEvent.click(keyButton(ENTER_KEY));
    expect(within(ask).getByText("+ Enter")).toBeTruthy();
    expect(within(ask).getByRole("status", { name: "After binding" }).textContent).toBe(
      "Combo: Esc + Enter → Play / Exit DOOM",
    );
    fireEvent.click(within(ask).getByRole("button", { name: "Bind combo" }));

    await waitFor(() => expect(kb.combos[0]).toEqual({ keys: [KC_ESC, KC_ENTER], output: DOOM }));
    expect(kb.keymap[0][0][0]).toBe(KC_ESC);
    expect(kb.keymap[0][0][1]).toBe(KC_ENTER);
    expect(await toast("New combo Esc + Enter → Play / Exit DOOM")).toBeTruthy();
    // The selected key says it's part of the combo.
    expect(await screen.findByText("Esc + Enter → Play / Exit DOOM")).toBeTruthy();

    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() => expect(kb.combos[0]).toEqual({ keys: [], output: 0 }));
    await waitFor(() => expect(screen.queryByText("Esc + Enter → Play / Exit DOOM")).toBeNull());
  });

  it("won't duplicate a combo those keys already make", async () => {
    const kb = await openEditor((k) => {
      k.combos[2] = { keys: [KC_ENTER, KC_ESC], output: KC_A };
    });
    const ask = await chooseDoom();
    fireEvent.click(within(ask).getByRole("radio", { name: /When Esc is pressed together/ }));
    fireEvent.click(keyButton(ENTER_KEY));
    expect(within(ask).getByRole("note").textContent).toBe(
      "Enter + Esc → A is already a combo. Change or remove it under Combos first.",
    );
    expect((within(ask).getByRole("button", { name: "Bind combo" }) as HTMLButtonElement).disabled).toBe(true);
    expect(kb.combos.filter((c) => c.keys.length > 0)).toHaveLength(1);
  });
});

describe("bind an action instead of what a key does", () => {
  it("a left click puts the action on the key straight away, with Undo", async () => {
    const kb = await openEditor();
    fireEvent.click(screen.getByRole("tab", { name: "Module Action" }));
    fireEvent.click(await screen.findByRole("button", { name: /Play \/ Exit DOOM/ }));
    await waitFor(() => expect(kb.keymap[0][0][0]).toBe(DOOM));
    expect(screen.queryByRole("region", { name: "Bind Play / Exit DOOM" })).toBeNull();
    const done = await toast("Esc on macOS → Play / Exit DOOM");
    fireEvent.click(within(done).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(kb.keymap[0][0][0]).toBe(KC_ESC));
  });

  it("a right click offers the other ways, still with 'instead' first, and Cancel changes nothing", async () => {
    const kb = await openEditor();
    let ask = await chooseDoom();
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("region", { name: "Bind Play / Exit DOOM" })).toBeNull();
    expect(kb.keymap[0][0][0]).toBe(KC_ESC);

    ask = await chooseDoom();
    expect((within(ask).getByRole("radio", { name: /Instead of what Esc does now/ }) as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(within(ask).getByRole("button", { name: "Bind to Esc" }));
    await waitFor(() => expect(kb.keymap[0][0][0]).toBe(DOOM));
    expect(await toast("Esc on macOS → Play / Exit DOOM")).toBeTruthy();
  });
});

describe("Bind → on a module page", () => {
  it("opens the keymap with the action chosen; the person clicks a key and picks how", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const doom: V2ModuleRecord = {
      id: "doom",
      manifest: {
        id: "doom",
        name: "DOOM",
        version: "1.0.0",
        description: "",
        author: "Test",
        category: "companion",
        stages: [],
        host_requirement: "none",
        slot_capable: false,
        stackable: true,
        entrypoints: {},
        channels: { subscribes: [], publishes: [] },
        settings: [],
        actions: [{ id: "toggle", label: "Play / Exit DOOM", topic: "doom/toggle" }],
      },
      tier: "installed",
      path: "/modules/doom",
      healthy: true,
      state: { enabled: true, config: {} },
    };
    const kb = new FakeVialKeyboard();
    kb.keymap[0][0][0] = KC_ESC;
    stubDaemonWithKeyboard(kb, {
      retained: { "system/actions": ACTIONS, "keyboard/geometry": { keys: GRID_KEYS } },
      layerNames: { "0": "macOS" },
      modules: [doom],
    });
    await act(async () => {
      render(<App />);
    });
    fireEvent.click(await within(screen.getByRole("navigation")).findByRole("button", { name: "DOOM" }));
    fireEvent.click(await screen.findByRole("button", { name: "Bind Play / Exit DOOM →" }));

    const ask = await screen.findByRole("region", { name: "Bind Play / Exit DOOM" });
    fireEvent.click(await screen.findByTitle(/^Key 0 \(/));
    await waitFor(() => expect(within(ask).getByRole("radio", { name: /When Esc is held/ })).toBeTruthy());
    fireEvent.click(within(ask).getByRole("radio", { name: /When Esc is held/ }));
    fireEvent.click(within(ask).getByRole("button", { name: "Bind to holding Esc" }));
    await waitFor(() => expect(kb.keymap[0][0][0]).toBe(TD(0)));
    expect(kb.tapDances[0]).toMatchObject({ on_tap: KC_ESC, on_hold: DOOM });

    // Back on the module page, the action reads as bound, and how.
    fireEvent.click(within(screen.getByRole("navigation")).getByRole("button", { name: "DOOM" }));
    expect(await screen.findByRole("button", { name: "Bound · Hold Key 0 (L0)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Bind Play / Exit DOOM →" })).toBeNull();
  });
});
