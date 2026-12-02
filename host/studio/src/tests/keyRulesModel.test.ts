import { expect, it } from "vitest";
import { applyRule, resolveFaces } from "../components/keyRules/faces";
import { describeFold, explainSteps } from "../components/keyRules/inspect";
import { buildKeyResolver, formatKeySpec, parseKeySpec } from "../components/keyRules/keyNames";
import {
  customProviderRules,
  describeRule,
  parseMods,
  partState,
  rowToParts,
  setPartState,
} from "../components/keyRules/rules";

// The physical ANSI layout (85 keys), as layer 0 of `keyboard/keymap`.
const ANSI = [
  "ESCAPE F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12 F13 F14 DELETE",
  "GRAVE 1 2 3 4 5 6 7 8 9 0 MINUS EQUAL BACKSPACE HOME",
  "TAB Q W E R T Y U I O P LEFT_BRACKET RIGHT_BRACKET BACKSLASH END",
  "CAPS_LOCK A S D F G H J K L SEMICOLON QUOTE ENTER PAGE_UP",
  "LEFT_SHIFT Z X C V B N M COMMA DOT SLASH RIGHT_SHIFT UP PAGE_DOWN",
  "LEFT_CTRL LEFT_ALT LEFT_GUI SPACE RIGHT_GUI FN RIGHT_ALT RIGHT_CTRL LEFT DOWN RIGHT",
]
  .join(" ")
  .split(" ");
const keymap = { layers: [{ keyActions: ANSI.map((c) => ({ keyCode: `KC_${c}` })) }] };
const keys = ANSI.map((_, i) => ({
  index: i,
  row: i < 16 ? 0 : i < 31 ? 1 : i < 46 ? 2 : i < 60 ? 3 : i < 74 ? 4 : 5,
}));

const live = buildKeyResolver({ keys, keymap });
const noKeymap = buildKeyResolver({ keys });

it("writes names that resolve back to the picked physical keys", () => {
  for (const r of [live, noKeymap]) {
    for (const k of keys) {
      const spec = formatKeySpec([k.index], r);
      expect(parseKeySpec(spec, r).indices).toEqual([k.index]);
    }
  }
  // Readable where the name is trustworthy...
  expect(formatKeySpec([1, 2, 3, 4], live)).toBe("F1-F4");
  expect(formatKeySpec([0, 47, 48], live)).toBe("Esc, A, S");
  // ...and not misleading where the static short name doesn't match the key's binding:
  // physical 13 is F13 on this layout, though the static table calls it PRT.
  expect(formatKeySpec([13], live)).toBe("KC_F13");
  expect(formatKeySpec([13], noKeymap)).toBe("Prt");
  // Digits are digit keys, the comma key is "comma", and an index is "#N".
  expect(formatKeySpec([17, 68], live)).toBe("1, comma");
  expect(formatKeySpec([77], noKeymap)).toBe("#77");
  // A whole group is written by name.
  expect(formatKeySpec(live.group("home_row"), live, "home_row")).toBe("home_row");
});

it("reads keys specs the way keys-custom splits them", () => {
  const p = parseKeySpec("F1-F3, esc, home_row, row:5, nope", live);
  expect(p.groups).toEqual(["home_row", "row:5"]);
  expect(p.unknown).toEqual(["nope"]);
  expect(p.indices.slice(0, 4)).toEqual([1, 2, 3, 0]);
  expect(p.indices).toContain(47);
  expect(p.indices).toContain(84);
  expect(parseKeySpec("1, #1, comma, 47", live).indices).toEqual([17, 1, 68, 47]);
});

it("switches a part between inherit, set and clear", () => {
  let row: Record<string, unknown> = { keys: "F2", glow: "none" };
  expect(partState(row, "glow")).toBe("inherit");
  row = setPartState(row, "glow", "set");
  expect(row.glow).toBe("soft");
  expect(partState(row, "glow")).toBe("set");
  row = setPartState(row, "glow", "clear");
  expect(row).toMatchObject({ glow: "none", clear: "glow" });
  expect(partState(row, "glow")).toBe("clear");
  row = setPartState(row, "symbol", "clear");
  expect(row.clear).toBe("glow,icon,image");
  row = setPartState(row, "glow", "inherit");
  expect(row.clear).toBe("icon,image");
  row = setPartState(row, "corner_tr", "clear");
  expect(row.corner_tr).toBe("none");
});

it("describes a row in a sentence", () => {
  const ctx = { resolver: live, keyName: (i: number) => (i === 2 ? "F2" : `#${i}`) };
  expect(
    describeRule(
      {
        keys: "F2",
        condition_topic: "home/bedroom",
        condition_path: "scene",
        condition_op: "eq",
        condition_value: "Dim",
        glow: "pulse",
        glow_color: "#ffd166",
      },
      ctx,
    ),
  ).toBe('On F2, when home/bedroom → scene is "Dim": pulse a glow in #ffd166.');
  expect(describeRule({ keys: "letters", layer: "0", hide: "legend", corner_tr: "none" }, ctx)).toBe(
    "On letters, on layer 0: hide the legend (markers stay) and remove the top-right corner.",
  );
});

it("previews hidden legends, keeping binding markers", () => {
  const providers = [
    {
      topic: "keys/providers/keymap",
      payload: {
        priority: 10,
        mode: "replace",
        rules: [
          { key: 46, label: "Caps" },
          { key: 47, label: "a" },
        ],
      },
    },
    {
      topic: "keys/providers/keymap-bindings",
      payload: { priority: 90, mode: "patch", rules: [{ key: 46, corners: { tr: { text: "L2" } } }] },
    },
  ];
  const custom = customProviderRules(
    { rules: [{ keys: "Caps, A", hide: "legend", glow: "soft", layer: "0" }] },
    noKeymap,
  );
  const faces = resolveFaces(providers, {
    resolver: noKeymap,
    activeLayer: 0,
    overrideTopic: { topic: "keys/providers/custom", priority: 100, mode: "patch", rules: custom },
  });
  expect(faces.get(46)).toMatchObject({ corners: { tr: { text: "L2" } }, glow: { strength: 1 } });
  expect(faces.get(46)?.label).toBeUndefined();
  // On another layer the rule doesn't hold, unless it's the rule being previewed.
  const other = resolveFaces(providers, {
    resolver: noKeymap,
    activeLayer: 1,
    overrideTopic: { topic: "keys/providers/custom", priority: 100, mode: "patch", rules: custom },
  });
  expect(other.get(46)?.label).toBe("Caps");
  const previewed = resolveFaces(providers, {
    resolver: noKeymap,
    activeLayer: 1,
    overrideTopic: { topic: "keys/providers/custom", priority: 100, mode: "patch", rules: custom },
    previewSource: "rules:1",
  });
  expect(previewed.get(46)?.label).toBeUndefined();
  // A patch's false clears; a replace resets.
  expect(applyRule({ label: "x", glow: {} }, { glow: false }, "patch")).toEqual({ label: "x" });
  expect(applyRule({ label: "x" }, { icon: "star" }, "replace")).toEqual({ icon: "star" });
});

it("explains renderer steps in words, newest word first", () => {
  const steps = explainSteps(
    {
      key: 47,
      layer: 0,
      steps: [
        { provider: "keys/providers/keymap", rule: 1, priority: 10, mode: "replace", matched: true },
        {
          provider: "keys/providers/shortcuts",
          rule: 1,
          priority: 30,
          mode: "replace",
          matched: false,
          skipped: "modifiers",
        },
        {
          provider: "keys/providers/custom",
          rule: 1,
          priority: 111,
          mode: "patch",
          matched: true,
          source: "rules:1",
          name: "Clean",
        },
        {
          provider: "keys/providers/custom",
          rule: 2,
          priority: 112,
          mode: "patch",
          matched: false,
          skipped: "layer",
          source: "rules:2",
        },
      ],
    },
    {
      providers: {
        "keys/providers/keymap": { rules: [{ key: 47, label: "a" }] },
        "keys/providers/shortcuts": { rules: [{ key: 47, label: "All", mods: 8 }] },
        "keys/providers/custom": {
          rules: [
            { keys: [47], hide: "legend" },
            { keys: [47], glow: {}, when: { layer: 1 } },
          ],
        },
      },
      rows: [{ name: "Clean" }, {}],
      activeLayer: 0,
    },
  );
  expect(steps.map((s) => [s.who, s.what, s.skipped])).toEqual([
    ["Your rule 2", "glows", "it's for layer 1, and layer 0 is active"],
    ["Your rule 1 “Clean”", "hides the legend", undefined],
    ["Shortcut hint", "sets the face: shows “All”", "it only applies while Cmd is held"],
    ["Keymap legends", "sets the face: shows “a”", undefined],
  ]);
  expect(steps[0].rowIndex).toBe(1);
});

// The renderer's answer for C on Scott's keyboard while Cmd is held (keys-renderer 3.0).
const scottsC = {
  key: 63,
  layer: 0,
  mods: 8,
  fold: "specificity",
  face: { label: "Copy", icon: "copy", corners: { br: { text: "Combo" } } },
  steps: [
    {
      provider: "keys/providers/keymap",
      rule: 22,
      priority: 10,
      mode: "replace",
      matched: true,
      base: true,
      specificity: 0,
      label: "c",
      sets: ["label", "shift_case"],
    },
    {
      provider: "keys/providers/keymap-bindings",
      rule: 2,
      priority: 90,
      mode: "patch",
      matched: true,
      order: "auto" as const,
      specificity: 0,
      sets: ["corner_br"],
    },
    {
      provider: "keys/providers/custom",
      rule: 1,
      priority: 111,
      mode: "patch",
      matched: true,
      by_user: true,
      order: "auto" as const,
      specificity: 0,
      source: "rules:1",
      name: "hide letters on layer 0",
      when: { layer: 0 },
      removes: ["label", "shift_case"],
    },
    {
      provider: "keys/providers/shortcuts",
      rule: 1,
      priority: 30,
      mode: "patch",
      matched: true,
      order: "auto" as const,
      specificity: 1,
      conditions: ["mods"],
      mods: 8,
      label: "Copy",
      icon: "copy",
      sets: ["color", "icon", "label"],
    },
  ],
};

it("tells the fold in the order it applies: base, your broad rule, then the more specific hint", () => {
  const ctx = {
    providers: {},
    rows: [{ name: "hide letters on layer 0", keys: "letters", hide: "legend", layer: "0" }],
    activeLayer: 0,
  };
  expect(describeFold(scottsC, ctx)).toBe(
    "Base: “c” · Binding markers (layer-tap, mod-tap) add the bottom-right corner · Your rule 1 “hide letters on layer 0” hid the label · Shortcut hint “Copy” (while Cmd is held, more specific) shows on top",
  );
  const steps = explainSteps(scottsC, ctx);
  expect(steps.map((s) => s.place)).toEqual([
    "while Cmd is held",
    "yours, for every moment",
    "for every moment",
    "base",
  ]);
  // An older renderer (priority order) gets no fold sentence.
  expect(describeFold({ ...scottsC, fold: undefined }, ctx)).toBeUndefined();
});

it("says when an order setting put a rule on top", () => {
  const fold = describeFold(
    {
      key: 65,
      layer: 0,
      mods: 8,
      fold: "specificity",
      steps: [
        { provider: "keys/providers/keymap", rule: 1, matched: true, base: true, label: "b", sets: ["label"] },
        {
          provider: "keys/providers/custom",
          rule: 2,
          matched: true,
          by_user: true,
          specificity: 1,
          conditions: ["mods"],
          mods: 8,
          source: "rules:2",
          label: "X",
          sets: ["label"],
        },
        {
          provider: "keys/providers/custom",
          rule: 1,
          matched: true,
          by_user: true,
          order: "top",
          specificity: 0,
          source: "rules:1",
          label: "Pinned",
          sets: ["label"],
        },
      ],
    },
    { providers: {}, rows: [{}, {}], activeLayer: 0 },
  );
  expect(fold).toBe(
    "Base: “b” · Your rule 2 (while Cmd is held) shows “X” · Your rule 1 (always on top) shows “Pinned” on top",
  );
});

it("turns a row's modifiers and order into the rule keys-custom publishes", () => {
  expect(parseMods("cmd")).toBe(8);
  expect(parseMods("Ctrl+Shift")).toBe(3);
  expect(parseMods("none")).toBe(0);
  expect(parseMods("")).toBeUndefined();
  expect(parseMods("hyper")).toBe(-1);
  expect(rowToParts({ keys: "c", mods: "cmd", label: "X", order: "top" }).set).toEqual({
    label: "X",
    mods: 8,
    order: "top",
  });
  expect(rowToParts({ keys: "c", label: "X", order: "auto" }).set).toEqual({ label: "X" });
  // A row that only says when and where, but not what to show, publishes nothing.
  expect(customProviderRules({ rules: [{ keys: "c", mods: "cmd", order: "top" }] }, noKeymap)).toEqual([]);
  const ctx = { resolver: live, keyName: (i: number) => (i === 63 ? "C" : `#${i}`) };
  expect(describeRule({ keys: "c", mods: "cmd", label: "X", order: "bottom" }, ctx)).toBe(
    'On C, while Cmd is held: show "X" (always underneath).',
  );
});

it("previews the fold the way the renderer orders it", () => {
  const providers = [
    {
      topic: "keys/providers/keymap",
      payload: { base: true, priority: 10, mode: "replace", rules: [{ key: 65, label: "b" }] },
    },
    // A module's broad face with a very high priority.
    { topic: "keys/providers/loud", payload: { priority: 500, mode: "patch", rules: [{ key: 65, glow: "#ff0000" }] } },
  ];
  const face = (rows: unknown[]) =>
    resolveFaces(providers, {
      resolver: noKeymap,
      activeLayer: 0,
      overrideTopic: {
        topic: "keys/providers/custom",
        priority: 100,
        mode: "patch",
        rules: customProviderRules({ rules: rows }, noKeymap),
      },
    }).get(65);
  // Yours apply over a module's of the same specificity, whatever its priority.
  expect(face([{ keys: "b", glow: "soft", glow_color: "#00ff00" }])?.glow?.color).toBe("#00ff00");
  // "Always underneath" is under other rules but over the keymap's legend.
  expect(face([{ keys: "b", label: "Mine", order: "bottom" }])?.label).toBe("Mine");
  expect(
    face([
      { keys: "b", label: "Under", order: "bottom" },
      { keys: "b", label: "Broad" },
    ])?.label,
  ).toBe("Broad");
  expect(
    face([
      { keys: "b", label: "Pinned", order: "top" },
      { keys: "b", label: "Later" },
    ])?.label,
  ).toBe("Pinned");
});
