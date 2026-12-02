/**
 * One picker for "what should this do": a plain key, a shortcut (modifiers + key), a layer switch,
 * a module action or a gamepad input. The keymap editor uses it for a key's whole binding, and the
 * tap/hold and tap-dance editors use it for each part.
 */
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  type ActionSlotInfo,
  ANALOG_GAMEPAD_KEYS,
  decodeQmkKeycode,
  encodeLayerOp,
  encodeModifiedKey,
  KEY_PICKER_GROUPS,
  LAYER_OP_OPTIONS,
  layerOpOf,
  MOD_ALT,
  MOD_CTRL,
  MOD_GUI,
  MOD_RIGHT,
  MOD_SHIFT,
  modsGlyphs,
} from "../../api/vialProtocol";

export type PickerCategory = "key" | "shortcut" | "layer" | "action" | "gamepad";

export const PICKER_CATEGORY_LABELS: Record<PickerCategory, string> = {
  key: "Key",
  shortcut: "Shortcut",
  layer: "Layer",
  action: "Module Action",
  gamepad: "Gamepad",
};

const ALL_CATEGORIES: PickerCategory[] = ["key", "shortcut", "layer", "action", "gamepad"];

const PICKER_KEY_CODES = new Set(KEY_PICKER_GROUPS.flatMap((g) => g.keys.map((k) => k.code)));

/** Plain keys a shortcut can be built on. */
export const SHORTCUT_BASE_KEYS = KEY_PICKER_GROUPS.filter((g) => g.group !== "Special")
  .flatMap((g) => g.keys)
  .filter((k) => k.code <= 0xff && (k.code < 0xe0 || k.code > 0xe7));

/** The picker tab a keycode belongs to. */
export function categoryFor(kc: number): PickerCategory {
  if (PICKER_KEY_CODES.has(kc) || kc <= 0xff) return "key";
  if (kc <= 0x1fff) return "shortcut";
  if (layerOpOf(kc)) return "layer";
  if (ANALOG_GAMEPAD_KEYS.some((g) => g.code === kc)) return "gamepad";
  if (kc >= 0x7e00 && kc <= 0x7fff && kc !== 0x7e5f) return "action";
  return "key";
}

/** Who provides an action: its module's manifest name, or Keyglass itself. */
function actionSource(a: ActionSlotInfo): string {
  if (!a.module_id || a.module_id === "keyglass") return "Built-in";
  return a.module_name || a.module_id;
}

/** Bindable actions, in slot order (39..63 are the gamepad block, 95 is the Globe key). */
export function bindableActions(actionsBySlot: Record<number, ActionSlotInfo>): ActionSlotInfo[] {
  return Object.values(actionsBySlot)
    .filter((a) => a.slot < 39 || (a.slot >= 64 && a.slot <= 511 && a.slot !== 95))
    .sort((a, b) => a.slot - b.slot);
}

type ChipProps = Partial<React.ButtonHTMLAttributes<HTMLButtonElement>>;

export interface ActionPickerProps {
  /** Accessible name of the picker, e.g. "Tap action". */
  label: string;
  value: number;
  onPick: (kc: number, label: string) => void;
  /** Right-click on a choice: offer the other ways to bind it (when held, double-tapped, combo). */
  onPickWithOptions?: (kc: number, label: string) => void;
  actionsBySlot: Record<number, ActionSlotInfo>;
  layerCount: number;
  layerName: (layer: number) => string;
  categories?: PickerCategory[];
  /** Controlled tab; when set, the picker shows no tabs of its own. */
  category?: PickerCategory;
  /** Extra props per chip (e.g. drag-and-drop). */
  chipProps?: (kc: number, label: string) => ChipProps;
  /** Rendered next to the key search box. */
  toolbarExtra?: React.ReactNode;
}

export const ActionPicker: React.FC<ActionPickerProps> = ({
  label,
  value,
  onPick,
  onPickWithOptions,
  actionsBySlot,
  layerCount,
  layerName,
  categories = ALL_CATEGORIES,
  category: controlledCategory,
  chipProps,
  toolbarExtra,
}) => {
  const [ownCategory, setOwnCategory] = useState<PickerCategory>(() => {
    const c = categoryFor(value);
    return categories.includes(c) ? c : categories[0];
  });
  const category = controlledCategory ?? ownCategory;
  const [search, setSearch] = useState("");

  // Shortcut composer: modifiers + one plain key.
  const [mods, setMods] = useState<number>(MOD_GUI);
  const [baseKey, setBaseKey] = useState<number>(0x06);
  // Layer composer: which layer switch.
  const [layerOpBase, setLayerOpBase] = useState<number>(0x5220);

  useEffect(() => {
    if (value >= 0x0100 && value <= 0x1fff) {
      setMods((value >> 8) & 0x1f);
      setBaseKey(value & 0xff);
    }
    const op = layerOpOf(value);
    if (op) setLayerOpBase(op.base);
  }, [value]);

  const layers = Math.max(1, layerCount);
  const actions = useMemo(() => bindableActions(actionsBySlot), [actionsBySlot]);

  const withOptions = (kc: number, text: string) =>
    onPickWithOptions
      ? (e: React.MouseEvent) => {
          e.preventDefault();
          onPickWithOptions(kc, text);
        }
      : undefined;

  const chip = (kc: number, text: string, extra?: { wide?: boolean; sub?: string; color?: string; title?: string }) => (
    <button
      key={kc}
      type="button"
      className={`kg-kc-chip ${extra?.wide ? "kg-kc-wide" : ""} ${value === kc ? "is-selected" : ""}`}
      aria-pressed={value === kc}
      title={extra?.title}
      {...chipProps?.(kc, text)}
      onClick={() => onPick(kc, text)}
      onContextMenu={withOptions(kc, text)}
    >
      <span style={extra?.color ? { color: extra.color } : undefined}>{text}</span>
      {extra?.sub && <small className="kg-muted">{extra.sub}</small>}
    </button>
  );

  const keyGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return KEY_PICKER_GROUPS;
    const groups = KEY_PICKER_GROUPS.map((g) => ({
      ...g,
      keys: g.keys.filter((k) => k.label.toLowerCase().includes(q)),
    })).filter((g) => g.keys.length > 0);
    // Searching finds layers, module actions and gamepad inputs too.
    const layerHits = Array.from({ length: layers }, (_, i) => ({
      code: encodeLayerOp(0x5220, i),
      label: `Hold L${i} (${layerName(i)})`,
    })).filter((k) => k.label.toLowerCase().includes(q));
    if (layerHits.length > 0) groups.push({ group: "Layers (hold)", keys: layerHits });
    const actHits = actions
      .map((a) => ({ code: a.keycode, label: a.label || a.short_label || a.action_id }))
      .filter((k) => k.label.toLowerCase().includes(q));
    if (actHits.length > 0) groups.push({ group: "Module Actions", keys: actHits });
    const gpHits = ANALOG_GAMEPAD_KEYS.filter(
      (g) => g.name.toLowerCase().includes(q) || g.label.toLowerCase().includes(q),
    ).map((g) => ({ code: g.code, label: `${g.label} · ${g.name}` }));
    if (gpHits.length > 0) groups.push({ group: "Analog Gamepad", keys: gpHits });
    return groups;
  }, [search, layers, layerName, actions]);

  const shortcut = encodeModifiedKey(mods, baseKey);
  const shortcutLabel = decodeQmkKeycode(shortcut, actionsBySlot).label;

  return (
    <fieldset className="kg-action-picker" aria-label={label}>
      {controlledCategory == null && categories.length > 1 && (
        <div className="kg-segmented kg-segmented-sm">
          {categories.map((c) => (
            <button
              key={c}
              type="button"
              className={`kg-seg-btn ${category === c ? "is-active" : ""}`}
              aria-pressed={category === c}
              onClick={() => setOwnCategory(c)}
            >
              {PICKER_CATEGORY_LABELS[c]}
            </button>
          ))}
        </div>
      )}
      {onPickWithOptions && (
        <p className="kg-muted" style={{ margin: "4px 0 8px", fontSize: 12 }}>
          Click to put it on the key. Right-click for more ways: when held, double-tapped, or together with another key.
        </p>
      )}

      {category === "key" && (
        <div className="kg-picker-wrap">
          <div className="kg-picker-toolbar">
            {toolbarExtra}
            <input
              type="text"
              className="kg-search-inline"
              aria-label={`Search keys for ${label}`}
              placeholder="Search keys (e.g. Esc, F13, Vol, Lock, Trans)…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="kg-key-groups">
            {keyGroups.map((g) => (
              <div key={g.group} className="kg-key-group">
                <span className="kg-group-label">{g.group}</span>
                <div className="kg-chip-grid">{g.keys.map((k) => chip(k.code, k.label))}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {category === "shortcut" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="kg-muted">
            One press sends the key with modifiers, e.g. <strong>⌃⇧⌘4</strong> (screenshot), <strong>⌘C</strong> or{" "}
            <strong>⇧Tab</strong>.
          </div>
          <div className="kg-inline-form">
            <div style={{ display: "flex", gap: 12, alignItems: "center", paddingBottom: 6, flexWrap: "wrap" }}>
              {(
                [
                  [MOD_CTRL, "⌃ Ctrl"],
                  [MOD_SHIFT, "⇧ Shift"],
                  [MOD_ALT, "⌥ Alt / Opt"],
                  [MOD_GUI, "⌘ Cmd / Win"],
                  [MOD_RIGHT, "Right-hand"],
                ] as Array<[number, string]>
              ).map(([bit, lbl]) => (
                <label key={bit} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={Boolean(mods & bit)}
                    onChange={(e) => setMods((m) => (e.target.checked ? m | bit : m & ~bit))}
                  />
                  {lbl}
                </label>
              ))}
            </div>
            <label className="kg-field-inline">
              <span>Key</span>
              <select aria-label="Shortcut key" value={baseKey} onChange={(e) => setBaseKey(Number(e.target.value))}>
                {SHORTCUT_BASE_KEYS.map((k) => (
                  <option key={k.code} value={k.code}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="kg-btn-primary"
              disabled={(mods & 0x0f) === 0}
              {...((mods & 0x0f) !== 0 ? chipProps?.(shortcut, shortcutLabel) : {})}
              onClick={() => onPick(shortcut, shortcutLabel)}
              onContextMenu={withOptions(shortcut, shortcutLabel)}
            >
              Use {(mods & 0x0f) !== 0 ? shortcutLabel : "shortcut"}
            </button>
          </div>
          {(mods & 0x0f) === 0 && <div className="kg-muted">Pick at least one modifier.</div>}
          {(mods & 0x0f) !== 0 && <div className="kg-muted">Sends {modsGlyphs(mods)} with the key.</div>}
        </div>
      )}

      {category === "layer" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="kg-chip-grid">
            {LAYER_OP_OPTIONS.map((op) => (
              <button
                key={op.base}
                type="button"
                className={`kg-kc-chip kg-kc-wide ${layerOpBase === op.base ? "is-selected" : ""}`}
                aria-pressed={layerOpBase === op.base}
                onClick={() => setLayerOpBase(op.base)}
              >
                <span>{op.name}</span>
                <small className="kg-muted">{op.desc}</small>
              </button>
            ))}
          </div>
          <fieldset className="kg-chip-grid" aria-label="Target layer">
            {Array.from({ length: layers }, (_, i) => {
              const kc = encodeLayerOp(layerOpBase, i);
              const prefix = LAYER_OP_OPTIONS.find((o) => o.base === layerOpBase)?.prefix ?? "MO";
              return chip(kc, `L${i} · ${layerName(i)}`, { title: `${prefix}(${i})` });
            })}
          </fieldset>
        </div>
      )}

      {category === "action" && (
        <div className="kg-chip-grid">
          {actions.length === 0 && <span className="kg-muted">No module actions yet.</span>}
          {actions.map((a) => {
            const lbl = a.label || a.short_label || a.action_id;
            return chip(a.keycode, lbl, { wide: true, sub: `${actionSource(a)} · ${a.mode ?? "tap"}` });
          })}
        </div>
      )}

      {category === "gamepad" && (
        <div className="kg-chip-grid">
          {ANALOG_GAMEPAD_KEYS.map((g) => chip(g.code, g.label, { wide: true, sub: g.name, color: "#58f29c" }))}
        </div>
      )}
    </fieldset>
  );
};
