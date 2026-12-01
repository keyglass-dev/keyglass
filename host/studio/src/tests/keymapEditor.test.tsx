import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyFromKeyboardDialog } from "../components/CopyFromKeyboardDialog";
import { QmkKeymapView } from "../components/QmkKeymapView";
import { FakeVialKeyboard, GRID_KEYS, stubDaemonWithKeyboard } from "./fakeVialKeyboard";
import { renderWithNotifications as render } from "./renderWithNotifications";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const MT_CTRL_A = 0x2104;
const KC_F1 = 0x3a;
const SCENE_ACTION = 0x7e14;
const ACTIONS = {
  slots: { "20": { action_id: "mqtt.scene_a", module_id: "mqtt-scenes", label: "Scene A", keycode: SCENE_ACTION } },
};
const LAYER_NAMES = { "0": "macOS", "1": "Windows", "4": "Gaming" };

function keyButton(index: number) {
  return screen.getByTitle(new RegExp(`^Key ${index} \\(`));
}

async function openEditor(keyboard: FakeVialKeyboard, retained: Record<string, unknown> = {}) {
  stubDaemonWithKeyboard(keyboard, { retained: { "system/actions": ACTIONS, ...retained }, layerNames: LAYER_NAMES });
  render(<QmkKeymapView keys={GRID_KEYS} initialKey={0} />);
  await screen.findByRole("tab", { name: /L15/ });
}

async function selectKey(index: number) {
  fireEvent.click(keyButton(index));
  await screen.findByText(`Key ${index}`);
}

describe("layers", () => {
  it("opens on the layer the keyboard is actually using and reaches all 16 layers", async () => {
    const kb = new FakeVialKeyboard({ layers: 16 });
    await openEditor(kb, {
      "keyboard/state": { default_layer_bitfield: 1 << 1, active_layer_bitfield: 0, qmk_state_valid: true },
      "keyboard/layer_override": { layer: null },
    });
    const l1 = screen.getByRole("tab", { name: /L1 · Windows/ });
    await waitFor(() => expect(l1.getAttribute("aria-selected")).toBe("true"));
    expect(within(l1).getByText("in use")).toBeTruthy();
    expect(screen.getAllByRole("tab", { name: /^L\d+ · / })).toHaveLength(16);

    // Looking at another layer says which one the keyboard is using.
    fireEvent.click(screen.getByRole("tab", { name: /L0 · macOS/ }));
    expect(await screen.findByText(/the keyboard is using L1 \(Windows\) right now/)).toBeTruthy();
  });

  it("makes a key transparent and shows what it falls through to", async () => {
    const kb = new FakeVialKeyboard();
    kb.keymap[0][0][1] = KC_F1;
    kb.keymap[1][0][1] = SCENE_ACTION;
    await openEditor(kb, { "keyboard/state": { default_layer_bitfield: 1 << 1, qmk_state_valid: true } });
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /L1 · Windows/ }).getAttribute("aria-selected")).toBe("true"),
    );
    await selectKey(1);
    fireEvent.click(screen.getByRole("button", { name: /Make transparent/ }));
    await waitFor(() => expect(kb.keymap[1][0][1]).toBe(0x0001));
    expect(keyButton(1).getAttribute("title")).toMatch(/Transparent — falls through to L0: F1/);
    expect(screen.getByText(/falls through to L0/)).toBeTruthy();
  });
});

describe("key labels", () => {
  it("names one-shot modifiers, layer switches and lock shortcuts for what they do", async () => {
    const kb = new FakeVialKeyboard();
    kb.keymap[0][0][8] = 0x52a2; // OSM(MOD_LSFT)
    kb.keymap[0][0][9] = 0x52e1; // PDF(1)
    kb.keymap[0][0][10] = 0x5202; // TO(2)
    kb.keymap[0][0][11] = 0x080f; // Win+L
    await openEditor(kb);
    expect(keyButton(8).getAttribute("title")).toMatch(/One-shot Shift/);
    expect(keyButton(9).getAttribute("title")).toMatch(/Make layer 1 the saved base layer/);
    expect(keyButton(10).getAttribute("title")).toMatch(/Switch to layer 2/);
    expect(within(keyButton(11)).getByText("🔒 Lock")).toBeTruthy();
    expect(keyButton(11).getAttribute("title")).toMatch(/locks the screen on Windows/);
  });
});

describe("tap / hold", () => {
  it("edits a Mod-Tap key's tap and hold separately", async () => {
    const kb = new FakeVialKeyboard();
    kb.keymap[0][3][1] = MT_CTRL_A;
    await openEditor(kb);
    await selectKey(49);
    const held = screen.getByRole("region", { name: "When held" });
    expect(within(held).getByRole("button", { name: "Modifier" }).getAttribute("aria-pressed")).toBe("true");
    expect((within(held).getByRole("checkbox", { name: "Ctrl" }) as HTMLInputElement).checked).toBe(true);
    const tapped = screen.getByRole("region", { name: "When tapped" });
    expect(within(tapped).getByRole("button", { name: "A" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(within(held).getByRole("checkbox", { name: "Shift" }));
    fireEvent.click(screen.getByRole("button", { name: "Save Tap / Hold" }));
    await waitFor(() => expect(kb.keymap[0][3][1]).toBe(0x2304)); // MT(Ctrl+Shift, A)

    fireEvent.click(within(screen.getByRole("region", { name: "When tapped" })).getByRole("button", { name: "F" }));
    fireEvent.click(screen.getByRole("button", { name: "Save Tap / Hold" }));
    await waitFor(() => expect(kb.keymap[0][3][1]).toBe(0x2309)); // MT(Ctrl+Shift, F)
  });

  it("saves tap = lock screen, hold = toggle a layer as a tap dance", async () => {
    const kb = new FakeVialKeyboard();
    await openEditor(kb);
    await selectKey(15);
    fireEvent.click(screen.getByRole("tab", { name: "Tap / Hold" }));

    const tapped = screen.getByRole("region", { name: "When tapped" });
    fireEvent.change(within(tapped).getByRole("textbox"), { target: { value: "lock" } });
    fireEvent.click(within(tapped).getByRole("button", { name: /Lock \(macOS\)/ }));

    const held = screen.getByRole("region", { name: "When held" });
    fireEvent.click(within(held).getByRole("button", { name: "Layer" }));
    fireEvent.change(within(held).getByRole("combobox", { name: "Hold layer switch" }), {
      target: { value: String(0x5260) },
    });
    fireEvent.click(within(held).getByRole("button", { name: /L4 · Gaming/ }));

    expect(screen.getByRole("note", { name: "How this is saved" }).textContent).toMatch(/tap dance 0/);
    fireEvent.click(screen.getByRole("button", { name: "Save Tap / Hold" }));

    await waitFor(() => expect(kb.keymap[0][0][15]).toBe(0x5700));
    expect(kb.tapDances[0]).toEqual({
      on_tap: 0x0914, // Ctrl+Cmd+Q
      on_hold: 0x5264, // TG(4)
      on_double_tap: 0,
      on_tap_hold: 0,
      tapping_term_ms: 200, // the keyboard's tapping term
    });
    // The keycap reads as the lock it is, with the hold as its sub-label.
    await waitFor(() => expect(within(keyButton(15)).getByText("🔒 Lock")).toBeTruthy());
    expect(within(keyButton(15)).getByText("TG(4)")).toBeTruthy();
  });

  it("explains a tap/hold QMK can't store, and offers a tap dance when it can", async () => {
    const kb = new FakeVialKeyboard();
    await openEditor(kb);
    await selectKey(20);
    fireEvent.click(screen.getByRole("tab", { name: "Tap / Hold" }));

    const tapped = screen.getByRole("region", { name: "When tapped" });
    fireEvent.click(within(tapped).getByRole("button", { name: "Module Action" }));
    fireEvent.click(within(tapped).getByRole("button", { name: /Scene A/ }));
    const held = screen.getByRole("region", { name: "When held" });
    fireEvent.click(within(held).getByRole("button", { name: "Modifier" }));
    fireEvent.click(within(held).getByRole("checkbox", { name: "Shift" }));

    const save = screen.getByRole("button", { name: "Save Tap / Hold" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("note", { name: "How this is saved" }).textContent).toMatch(/Make the tap a plain key/);

    fireEvent.click(within(held).getByRole("checkbox", { name: "Shift" }));
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(kb.keymap[0][1][4]).toBe(0x5700));
    expect(kb.tapDances[0]).toMatchObject({ on_tap: SCENE_ACTION, on_hold: 0xe0 });
  });

  it("doesn't take over a tap dance another key uses", async () => {
    const kb = new FakeVialKeyboard();
    kb.tapDances[0] = { on_tap: 0x04, on_hold: 0xe1, on_double_tap: 0, on_tap_hold: 0, tapping_term_ms: 180 };
    kb.keymap[0][0][2] = 0x5700;
    kb.keymap[0][0][3] = 0x5700;
    await openEditor(kb);
    await selectKey(3);
    const held = screen.getByRole("region", { name: "When held" });
    fireEvent.click(within(held).getByRole("button", { name: "Layer" }));
    fireEvent.change(within(held).getByRole("combobox", { name: "Hold layer switch" }), {
      target: { value: String(0x5260) },
    });
    fireEvent.click(within(held).getByRole("button", { name: /L4 · Gaming/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save Tap / Hold" }));
    await waitFor(() => expect(kb.keymap[0][0][3]).toBe(0x5701));
    expect(kb.tapDances[0].on_hold).toBe(0xe1);
    expect(kb.tapDances[1]).toMatchObject({ on_tap: 0x04, on_hold: 0x5264 });
  });
});

describe("tap dances", () => {
  it("edits one action of a tap dance and keeps the rest", async () => {
    const kb = new FakeVialKeyboard();
    kb.tapDances[2] = { on_tap: 0x04, on_hold: 0xe0, on_double_tap: 0, on_tap_hold: 0, tapping_term_ms: 180 };
    kb.keymap[0][2][0] = 0x5702;
    await openEditor(kb);
    await selectKey(32);
    fireEvent.click(screen.getByRole("tab", { name: "Tap Dance" }));
    const td = await screen.findByRole("region", { name: "Tap dance 2" });
    fireEvent.click(within(td).getByRole("button", { name: "Change double tap" }));
    fireEvent.click(
      within(within(td).getByRole("group", { name: "Double tap action" })).getByRole("button", { name: "B" }),
    );
    fireEvent.click(within(td).getByRole("button", { name: "Save tap dance" }));
    await waitFor(() => expect(kb.tapDances[2].on_double_tap).toBe(0x05));
    expect(kb.tapDances[2]).toEqual({
      on_tap: 0x04,
      on_hold: 0xe0,
      on_double_tap: 0x05,
      on_tap_hold: 0,
      tapping_term_ms: 180,
    });
  });

  it("puts a new tap dance on the selected key", async () => {
    const kb = new FakeVialKeyboard();
    kb.tapDances[0] = { on_tap: 0x04, on_hold: 0, on_double_tap: 0, on_tap_hold: 0, tapping_term_ms: 200 };
    kb.keymap[0][5][0] = 0x5700;
    await openEditor(kb);
    await selectKey(7);
    fireEvent.click(screen.getByRole("tab", { name: "Tap Dance" }));
    fireEvent.click(await screen.findByRole("button", { name: "+ New tap dance" }));
    const td = await screen.findByRole("region", { name: "Tap dance 1" });
    fireEvent.click(within(td).getByRole("button", { name: "Change tap" }));
    fireEvent.click(within(within(td).getByRole("group", { name: "Tap action" })).getByRole("button", { name: "Esc" }));
    fireEvent.click(within(td).getByRole("button", { name: "Put on Key 7" }));
    await waitFor(() => expect(kb.keymap[0][0][7]).toBe(0x5701));
    expect(kb.tapDances[1]).toMatchObject({ on_tap: 0x29, tapping_term_ms: 200 });
  });
});

describe("tap & hold settings", () => {
  it("sets a per-type style and shows it on keys of that type", async () => {
    const kb = new FakeVialKeyboard();
    kb.keymap[0][3][1] = MT_CTRL_A;
    await openEditor(kb);
    fireEvent.click(screen.getByRole("button", { name: "Tap & Hold Settings" }));
    const panel = await screen.findByRole("region", { name: "Tap and hold settings" });
    fireEvent.change(within(panel).getByRole("combobox", { name: "Mod-Tap keys style" }), { target: { value: "2" } });
    await waitFor(() => expect(kb.settings.get(29)).toBe(2));
    fireEvent.click(within(panel).getByRole("checkbox", { name: "Permissive hold" }));
    await waitFor(() => expect(kb.settings.get(22)).toBe(0));

    await selectKey(49);
    expect(screen.getByText(/Mod-Tap key — Home-row style, tapping term 200 ms/)).toBeTruthy();
  });

  it("explains when the firmware has no per-type styles", async () => {
    const kb = new FakeVialKeyboard({ settings: { 7: 200, 22: 1, 23: 0, 24: 0, 25: 100, 26: 0, 27: 0 } });
    await openEditor(kb);
    fireEvent.click(screen.getByRole("button", { name: "Tap & Hold Settings" }));
    const panel = await screen.findByRole("region", { name: "Tap and hold settings" });
    expect(within(panel).queryByRole("combobox", { name: /style/ })).toBeNull();
    expect(within(panel).getByText(/uses one set of rules for every tap\/hold key/)).toBeTruthy();
  });
});

describe("copy from keyboard", () => {
  it("says what's on the keyboard and copies only after confirming", async () => {
    const kb = new FakeVialKeyboard();
    stubDaemonWithKeyboard(kb, {
      syncCheck: {
        conflict: false,
        local_host_id: "mac",
        remote: {
          host_id: "pc",
          host_name: "Gaming PC",
          synced_at_ms: 0,
          state_sha256: "x",
          enabled_modules: ["a", "b"],
        },
      },
    });
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<CopyFromKeyboardDialog open busy={false} onConfirm={onConfirm} onCancel={onCancel} />);
    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByText(/the setup from Gaming PC \(2 active modules/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy to This Computer" }));
    expect(onConfirm).toHaveBeenCalled();
  });
});
