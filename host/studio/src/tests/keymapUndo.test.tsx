import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QmkKeymapView } from "../components/QmkKeymapView";
import { FakeVialKeyboard, GRID_KEYS, stubDaemonWithKeyboard } from "./fakeVialKeyboard";
import { renderWithNotifications as render } from "./renderWithNotifications";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const MT_CTRL_W = 0x211a;
const KC_E = 0x08;
const DOOM = 0x7e20;
const W_KEY = 34; // R2 C2
const E_KEY = 35; // R2 C3
const ACTIONS = {
  slots: { "32": { action_id: "doom.toggle", module_id: "doom", label: "Play / Exit DOOM", keycode: DOOM } },
};

function keyButton(index: number) {
  return screen.getByTitle(new RegExp(`^Key ${index} \\(`));
}

function toast(name: string | RegExp) {
  return within(screen.getByRole("region", { name: "Notifications" })).findByRole("region", { name });
}

async function openEditor() {
  const kb = new FakeVialKeyboard();
  kb.keymap[0][2][2] = MT_CTRL_W;
  kb.keymap[0][2][3] = KC_E;
  const daemon = stubDaemonWithKeyboard(kb, {
    retained: { "system/actions": ACTIONS },
    layerNames: { "0": "macOS" },
  });
  render(<QmkKeymapView keys={GRID_KEYS} initialKey={0} />);
  await screen.findByRole("tab", { name: /L15/ });
  await waitFor(() => expect(within(keyButton(W_KEY)).getByText("W")).toBeTruthy());
  return { kb, daemon };
}

async function bindToDoom(keyIndex: number) {
  fireEvent.click(keyButton(keyIndex));
  await screen.findByText(`Key ${keyIndex}`);
  fireEvent.click(screen.getByRole("tab", { name: "Module Action" }));
  fireEvent.click(await screen.findByRole("button", { name: /Play \/ Exit DOOM/ }));
  // Binding an action asks how the key triggers it; "instead" is what the key does now.
  const ask = await screen.findByRole("region", { name: "Bind Play / Exit DOOM" });
  fireEvent.click(within(ask).getByRole("button", { name: /^Bind to / }));
}

describe("undo", () => {
  it("says what a change did and puts the key back from the toast", async () => {
    const { kb } = await openEditor();
    await bindToDoom(W_KEY);
    await waitFor(() => expect(kb.keymap[0][2][2]).toBe(DOOM));

    const done = await toast("W on macOS → Play / Exit DOOM");
    // Keymap changes live on the keyboard, so the person is told there's nothing to sync.
    expect(done.textContent).toContain("Saved on the keyboard · nothing to sync");
    fireEvent.click(within(done).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(kb.keymap[0][2][2]).toBe(MT_CTRL_W));
    expect(await toast("Undid: W on macOS → Play / Exit DOOM")).toBeTruthy();
    // The key face shows what the keyboard read back.
    await waitFor(() => expect(within(keyButton(W_KEY)).getByText("W")).toBeTruthy());
  });

  it("undoes with Cmd+Z and redoes with Cmd+Shift+Z, and the buttons say what they'd do", async () => {
    const { kb } = await openEditor();
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
    await bindToDoom(W_KEY);
    await waitFor(() => expect(kb.keymap[0][2][2]).toBe(DOOM));
    const undo = screen.getAllByRole("button", { name: "Undo" }).find((b) => !b.closest(".kg-toast"));
    await waitFor(() => expect(undo?.getAttribute("title")).toBe("Undo W on macOS → Play / Exit DOOM (⌘Z)"));

    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() => expect(kb.keymap[0][2][2]).toBe(MT_CTRL_W));
    fireEvent.keyDown(window, { key: "z", metaKey: true, shiftKey: true });
    await waitFor(() => expect(kb.keymap[0][2][2]).toBe(DOOM));
    fireEvent.keyDown(window, { key: "z", ctrlKey: true }); // Windows and Linux
    await waitFor(() => expect(kb.keymap[0][2][2]).toBe(MT_CTRL_W));
  });

  it("leaves Cmd+Z to a text field being typed in", async () => {
    const { kb } = await openEditor();
    await bindToDoom(W_KEY);
    await waitFor(() => expect(kb.keymap[0][2][2]).toBe(DOOM));
    const name = screen.getByPlaceholderText("Base");
    fireEvent.keyDown(name, { key: "z", metaKey: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(kb.keymap[0][2][2]).toBe(DOOM);
  });

  it("an import or layer fill is one step to undo", async () => {
    const { kb, daemon } = await openEditor();
    daemon.edit({
      changes: [0, 1, 2].map((col) => ({ kind: "key", layer: 1, row: 0, col, keycode: 0x04 })),
      label: "Import backup.json",
      source: "fluxctl",
    });
    expect(await toast("Import backup.json")).toBeTruthy();
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() => expect(kb.keymap[1][0].slice(0, 3)).toEqual([1, 1, 1]));
  });
});

describe("changes from elsewhere", () => {
  it("shows a change made with fluxctl, and it can be undone here", async () => {
    const { kb, daemon } = await openEditor();
    daemon.edit({ changes: [{ kind: "key", layer: 0, row: 2, col: 2, keycode: DOOM }], source: "fluxctl" });
    await waitFor(() => expect(within(keyButton(W_KEY)).getByText("Play / Exit DOOM")).toBeTruthy());
    const seen = await toast("W on macOS → Play / Exit DOOM");
    expect(within(seen).getByText("From fluxctl")).toBeTruthy();
    fireEvent.click(within(seen).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(kb.keymap[0][2][2]).toBe(MT_CTRL_W));
  });

  it("an old toast won't undo a newer change", async () => {
    const { kb, daemon } = await openEditor();
    await bindToDoom(W_KEY);
    const done = await toast("W on macOS → Play / Exit DOOM");
    daemon.edit({ changes: [{ kind: "key", layer: 0, row: 2, col: 3, keycode: 0x04 }], source: "fluxctl" });
    await waitFor(() => expect(within(keyButton(E_KEY)).getByText("A")).toBeTruthy());
    fireEvent.click(within(done).getByRole("button", { name: "Undo" }));
    const refused = await toast("Couldn’t undo; the keyboard wasn’t changed.");
    expect(within(refused).getByText(/no longer the latest/)).toBeTruthy();
    expect(kb.keymap[0][2][2]).toBe(DOOM);
  });
});

describe("failures", () => {
  it("says which part of a layer fill failed and shows what the keyboard holds", async () => {
    const { kb, daemon } = await openEditor();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByRole("tab", { name: /L1 · / }));
    daemon.writesBeforeFailure = 2;
    fireEvent.click(await screen.findByRole("button", { name: /Fill L1 Plain QWERTY/ }));
    const failed = await toast("Not saved: the keyboard wasn’t changed.");
    expect(within(failed).getByText(/Made 2 of 27 changes; Key L1 R2 C3: Vial HID write failed/)).toBeTruthy();
    expect(kb.keymap[1][2].slice(1, 4)).toEqual([0x14, 0x1a, 1]);
    // Reread from the keyboard: the two written keys show, the rest stay transparent.
    fireEvent.click(keyButton(33));
    await waitFor(() => expect(keyButton(33).getAttribute("title")).toMatch(/· Q \(0x0014\)/));
  });
});

describe("combos", () => {
  it("binds W + E pressed together to Play / Exit DOOM, and undo removes it", async () => {
    const { kb } = await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "Combos" }));
    const panel = await screen.findByRole("region", { name: "Combos" });
    fireEvent.click(within(panel).getByRole("button", { name: "+ New combo" }));
    const draft = within(panel).getByRole("region", { name: "Combo 0" });

    fireEvent.click(keyButton(W_KEY));
    fireEvent.click(await within(draft).findByRole("button", { name: "+ Add W" }));
    expect(within(draft).getByRole("note").textContent).toMatch(/at least 2 keys/);
    expect((within(draft).getByRole("button", { name: "Save combo" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(keyButton(E_KEY));
    fireEvent.click(await within(draft).findByRole("button", { name: "+ Add E" }));
    const picker = within(draft).getByRole("group", { name: "Combo action" });
    fireEvent.click(within(picker).getByRole("button", { name: "Module Action" }));
    fireEvent.click(within(picker).getByRole("button", { name: /Play \/ Exit DOOM/ }));
    fireEvent.click(within(draft).getByRole("button", { name: "Save combo" }));

    await waitFor(() => expect(kb.combos[0]).toEqual({ keys: [MT_CTRL_W, KC_E], output: DOOM }));
    expect(await toast("New combo W + E → Play / Exit DOOM")).toBeTruthy();
    const list = await within(panel).findByRole("list", { name: "Combos in use" });
    expect(within(list).getByText("W + E → Play / Exit DOOM")).toBeTruthy();
    expect(keyButton(W_KEY).getAttribute("title")).toMatch(/Combo: W \+ E → Play \/ Exit DOOM/);

    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() => expect(kb.combos[0]).toEqual({ keys: [], output: 0 }));
    await waitFor(() => expect(within(panel).queryByRole("list", { name: "Combos in use" })).toBeNull());
  });

  it("removes a combo", async () => {
    const { kb } = await openEditor();
    kb.combos[3] = { keys: [MT_CTRL_W, KC_E], output: DOOM };
    fireEvent.click(screen.getByRole("button", { name: "Reload from Keyboard" }));
    fireEvent.click(screen.getByRole("button", { name: "Combos" }));
    const panel = await screen.findByRole("region", { name: "Combos" });
    fireEvent.click(await within(panel).findByRole("button", { name: "Remove combo W + E → Play / Exit DOOM" }));
    await waitFor(() => expect(kb.combos[3]).toEqual({ keys: [], output: 0 }));
    expect(await toast("Removed combo W + E → Play / Exit DOOM")).toBeTruthy();
  });
});
