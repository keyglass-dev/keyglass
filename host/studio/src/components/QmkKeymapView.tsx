import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ComboEntry, errorText, type KeymapChange, type KeymapEntry, type StepOptions } from "../api/keymapApi";
import { type ProfileEntry, v2Client } from "../api/v2Client";
import {
  type ActionSlotInfo,
  decodeQmkKeycode,
  domCodeToHid,
  hexKeycode,
  isLayerTap,
  KC_TRNS,
  layerOpOf,
  type TapDanceEntry,
  tapDanceIndex,
} from "../api/vialProtocol";
import { type ExternalChange, useKeymap } from "../hooks/useKeymap";
import { KeyboardSurface, type SurfaceKeyGeom } from "./KeyboardSurface";
import { ActionPicker, categoryFor, type PickerCategory } from "./keymap/ActionPicker";
import { BindTriggerCard } from "./keymap/BindTriggerCard";
import { type BindTrigger, type ComboPartner, planBind } from "./keymap/bindTrigger";
import { ComboEditor } from "./keymap/ComboEditor";
import {
  actionWords,
  comboWords,
  type DescribeContext,
  describeEntry,
  keyName,
  sourceWords,
} from "./keymap/describeKeymap";
import { fallThrough, useLiveLayer } from "./keymap/liveLayer";
import { TapDanceEditor, type TapDancesState, type TapDanceWrite } from "./keymap/TapDanceEditor";
import { TapHoldEditor } from "./keymap/TapHoldEditor";
import { TappingSettingsPanel } from "./keymap/TappingSettingsPanel";
import { QSID_TAPPING_TERM, tapHoldBehaviorFor, useTappingSettings } from "./keymap/tappingSettings";
import { useNotify } from "./Notifications";

interface QmkKeymapViewProps {
  keys: SurfaceKeyGeom[];
  initialKey?: number | null;
  onSynced?: () => void;
  onOpenProfile?: (profileId: string) => void;
  /** A module action (`module.action`) to bind: the editor opens with it chosen, ready for a key. */
  bindActionId?: string | null;
}

/** Keymap changes are written to the keyboard itself, so there's nothing to sync afterwards. */
const SAVED_ON_KEYBOARD = "Saved on the keyboard · nothing to sync";

type EditorMode = "key" | "shortcut" | "hold_tap" | "tap_dance" | "layer" | "action" | "gamepad";

const EDITOR_MODES: Array<[EditorMode, string]> = [
  ["key", "Key"],
  ["shortcut", "Shortcut"],
  ["hold_tap", "Tap / Hold"],
  ["tap_dance", "Tap Dance"],
  ["layer", "Layer"],
  ["action", "Module Action"],
  ["gamepad", "Gamepad"],
];

const PICKER_MODES: Partial<Record<EditorMode, PickerCategory>> = {
  key: "key",
  shortcut: "shortcut",
  layer: "layer",
  action: "action",
  gamepad: "gamepad",
};

/** The editor a keycode opens in. */
function modeForKeycode(kc: number, tapDances: TapDanceEntry[]): EditorMode {
  if (kc >= 0x2000 && kc <= 0x4fff) return "hold_tap";
  const td = tapDanceIndex(kc);
  if (td != null) {
    const e = tapDances[td];
    return e && (e.on_double_tap || e.on_tap_hold) ? "tap_dance" : "hold_tap";
  }
  if (layerOpOf(kc)) return "layer";
  if (kc >= 0x7e27 && kc <= 0x7e3f) return "gamepad";
  if (kc >= 0x7e00 && kc <= 0x7fff && kc !== 0x7e5f) return "action";
  if (kc >= 0x0100 && kc <= 0x1fff) return "shortcut";
  return "key";
}

const defaultLayerName = (i: number) => (i === 0 ? "Base" : `Layer ${i}`);

/** Standard ANSI A..Z letter positions (row, col, HID keycode) for 1-click "Fill Plain QWERTY". */
const PLAIN_QWERTY_LETTERS: Array<[number, number, number]> = [
  // Row 2: Q..P
  [2, 1, 0x14],
  [2, 2, 0x1a],
  [2, 3, 0x08],
  [2, 4, 0x15],
  [2, 5, 0x17],
  [2, 6, 0x1c],
  [2, 7, 0x18],
  [2, 8, 0x0c],
  [2, 9, 0x12],
  [2, 10, 0x13],
  // Row 3: A..L + ;
  [3, 1, 0x04],
  [3, 2, 0x16],
  [3, 3, 0x07],
  [3, 4, 0x09],
  [3, 5, 0x0a],
  [3, 6, 0x0b],
  [3, 7, 0x0d],
  [3, 8, 0x0e],
  [3, 9, 0x0f],
  [3, 10, 0x33],
  // Row 4: Z..M
  [4, 1, 0x1d],
  [4, 2, 0x1b],
  [4, 3, 0x06],
  [4, 4, 0x19],
  [4, 5, 0x05],
  [4, 6, 0x11],
  [4, 7, 0x10],
];

/** An action chosen to bind, waiting for the person to say how the selected key triggers it. */
interface PendingBind {
  keycode: number;
  name: string;
}

export const QmkKeymapView: React.FC<QmkKeymapViewProps> = ({
  keys,
  initialKey,
  onSynced,
  onOpenProfile,
  bindActionId,
}) => {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [activeLayer, setActiveLayer] = useState<number>(0);
  const [selectedKey, setSelectedKey] = useState<number>(initialKey ?? 33); // Key W default
  const [editorMode, setEditorMode] = useState<EditorMode>("key");
  const [actionsBySlot, setActionsBySlot] = useState<Record<number, ActionSlotInfo>>({});
  // Declared actions that have no slot (so can't be bound yet), and the shared module slot budget.
  const [unassignedActions, setUnassignedActions] = useState<
    { action_id: string; module_id: string; label: string; reason: string; detail?: string }[]
  >([]);
  const [moduleSlots, setModuleSlots] = useState<{ total: number; used: number } | null>(null);
  const [profiles, setProfiles] = useState<ProfileEntry[]>([]);
  const [manualProfileId, setManualProfileId] = useState<string | null>(null);
  const [layerNames, setLayerNames] = useState<Record<string, string>>({});
  const [layerNameDraft, setLayerNameDraft] = useState<string>("");
  const [badgeEnabled, setBadgeEnabled] = useState<boolean>(false);
  const [badgeHideBase, setBadgeHideBase] = useState<boolean>(false);
  const [badgePos, setBadgePos] = useState<{ x: number; y: number }>({ x: 0.9, y: 0.06 });
  const [draggingBadge, setDraggingBadge] = useState<boolean>(false);
  const surfaceBoxRef = useRef<HTMLDivElement | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [fillingQwerty, setFillingQwerty] = useState(false);
  const notify = useNotify();
  const [syncingActions, setSyncingActions] = useState(false);
  const [showTapping, setShowTapping] = useState(false);
  const [showCombos, setShowCombos] = useState(false);
  const [tapDanceFocus, setTapDanceFocus] = useState<number | null>(null);
  const [actionsLoaded, setActionsLoaded] = useState(false);
  const [pendingBind, setPendingBind] = useState<PendingBind | null>(null);
  const [bindTrigger, setBindTrigger] = useState<BindTrigger>("instead");
  const [comboPartners, setComboPartners] = useState<number[]>([]);
  const [binding, setBinding] = useState(false);
  const pendingRef = useRef(pendingBind);
  pendingRef.current = pendingBind;

  const tapping = useTappingSettings(connected);
  // Changes made elsewhere are announced once this view knows how to describe them (below).
  const externalRef = useRef<((change: ExternalChange) => void) | null>(null);
  const onExternal = useCallback((change: ExternalChange) => externalRef.current?.(change), []);
  const keymap = useKeymap(connected, onExternal);
  const keymaps = keymap.model.layers;
  const layerCount = keymap.model.layerCount;
  const tapDanceState: TapDancesState = useMemo(
    () => ({
      status: keymap.model.status === "ready" ? "ready" : keymap.model.status === "error" ? "error" : "loading",
      entries: keymap.model.tapDances,
      error: keymap.model.error,
    }),
    [keymap.model.status, keymap.model.tapDances, keymap.model.error],
  );
  const live = useLiveLayer();
  // Open on the layer the keyboard is using, until the person picks a layer themselves.
  const layerChosenByUser = useRef(false);
  const chooseLayer = useCallback((idx: number) => {
    layerChosenByUser.current = true;
    setActiveLayer(idx);
  }, []);
  useEffect(() => {
    if (layerChosenByUser.current || live.top == null || keymaps.length === 0) return;
    if (live.top < keymaps.length) setActiveLayer(live.top);
  }, [live.top, keymaps.length]);

  useEffect(() => {
    if (initialKey != null) setSelectedKey(initialKey);
  }, [initialKey]);

  const loadProfiles = useCallback(async () => {
    try {
      const [res, lnRes, modsRes] = await Promise.all([
        v2Client.getProfiles(),
        v2Client.getLayerNames().catch(() => ({ layer_names: {} })),
        v2Client.listModules().catch(() => ({ modules: [] })),
      ]);
      const kmMod = modsRes.modules.find((m) => m.id === "keys-keymap") ?? null;
      setProfiles(res.profiles ?? []);
      setManualProfileId(res.manual_profile_id ?? null);
      setLayerNames(lnRes.layer_names ?? {});
      if (kmMod?.state?.config && !draggingBadge) {
        const cfg = kmMod.state.config;
        setBadgeEnabled(Boolean(cfg.layer_badge_enabled));
        setBadgeHideBase(Boolean(cfg.layer_badge_hide_base));
        const bx = typeof cfg.layer_badge_x === "number" ? cfg.layer_badge_x : 0.9;
        const by = typeof cfg.layer_badge_y === "number" ? cfg.layer_badge_y : 0.06;
        setBadgePos({ x: bx, y: by });
      }
    } catch {
      // ignore
    }
  }, [draggingBadge]);

  useEffect(() => {
    void loadProfiles();
    const id = window.setInterval(() => void loadProfiles(), 3000);
    return () => window.clearInterval(id);
  }, [loadProfiles]);

  useEffect(() => {
    setLayerNameDraft(layerNames[String(activeLayer)] ?? "");
  }, [activeLayer, layerNames]);

  const layerDisplayName = useCallback(
    (idx: number) => {
      const custom = layerNames[String(idx)];
      if (custom && custom.trim().length > 0) return custom.trim();
      const linked = profiles.filter((p) => p.enabled && p.qmk_layer === idx);
      if (linked.length > 0) return linked.map((p) => p.name).join(" / ");
      return defaultLayerName(idx);
    },
    [layerNames, profiles],
  );

  const handleSaveLayerName = async (idx: number, rawName: string) => {
    const trimmed = rawName.trim();
    const next = { ...layerNames };
    if (trimmed) {
      next[String(idx)] = trimmed;
    } else {
      delete next[String(idx)];
    }
    setLayerNames(next);
    try {
      await v2Client.putLayerNames(next);
      notify({
        kind: "success",
        title: trimmed ? `Renamed Layer ${idx} to "${trimmed}".` : `Cleared custom name for Layer ${idx}.`,
      });
      onSynced?.();
    } catch {
      notify({ kind: "error", title: "Couldn’t rename the layer." });
    }
  };

  const handleToggleProfileLayerLink = async (profileId: string, assignToActiveLayer: boolean) => {
    const nextProfiles = profiles.map((p) =>
      p.id === profileId ? { ...p, qmk_layer: assignToActiveLayer ? activeLayer : null } : p,
    );
    setProfiles(nextProfiles);
    try {
      await v2Client.putProfiles(manualProfileId, nextProfiles);
      await loadProfiles();
      const pName = profiles.find((p) => p.id === profileId)?.name ?? profileId;
      notify({
        kind: "success",
        title: assignToActiveLayer
          ? `Set Layer ${activeLayer} as the default layer for "${pName}".`
          : `Cleared default layer override on "${pName}".`,
      });
      onSynced?.();
    } catch {
      notify({ kind: "error", title: "Couldn’t change this profile’s default layer." });
    }
  };

  const persistLayerBadgeConfig = async (patch: Record<string, unknown>) => {
    try {
      const list = await v2Client.listModules();
      const mod = list.modules.find((m) => m.id === "keys-keymap");
      if (!mod) return;
      const nextCfg = { ...(mod.state.config ?? {}), ...patch };
      await v2Client.updateModuleState("keys-keymap", { enabled: mod.state.enabled, config: nextCfg });
      onSynced?.();
    } catch {
      notify({ kind: "error", title: "Couldn’t save the layer badge." });
    }
  };

  const profilesByLayer = useMemo(() => {
    const map: Record<number, ProfileEntry[]> = {};
    for (const p of profiles) {
      if (p.enabled && typeof p.qmk_layer === "number") {
        if (!map[p.qmk_layer]) map[p.qmk_layer] = [];
        map[p.qmk_layer].push(p);
      }
    }
    return map;
  }, [profiles]);

  const handleFillPlainQwerty = async () => {
    if (!connected) {
      notify({ kind: "warning", title: "Connect your keyboard to change this layer." });
      return;
    }
    if (
      !window.confirm(
        `Fill Layer ${activeLayer} letters (Q–P, A–;, Z–M) with plain QWERTY (no mod-taps or layer-taps)?\n\nAll other keys on Layer ${activeLayer} remain unchanged.`,
      )
    ) {
      return;
    }
    setFillingQwerty(true);
    try {
      await applyChanges(
        PLAIN_QWERTY_LETTERS.map(([row, col, keycode]) => ({ kind: "key", layer: activeLayer, row, col, keycode })),
        `Plain QWERTY letters on ${layerDisplayName(activeLayer)}`,
      );
    } catch {
      // applyChanges said what went wrong.
    } finally {
      setFillingQwerty(false);
    }
  };

  const loadActions = useCallback(async () => {
    try {
      const [saRes, modsRes] = await Promise.all([
        v2Client.getBusRetained("system/actions"),
        v2Client.listModules().catch(() => ({ modules: [] })),
      ]);
      const moduleNames = new Map(modsRes.modules.map((m) => [m.id, m.manifest.name]));
      const sa = saRes.messages[0]?.payload as
        | {
            slots?: Record<string, ActionSlotInfo>;
            unassigned?: { action_id: string; module_id: string; label: string; reason: string; detail?: string }[];
            module_slots?: { total: number; used: number };
          }
        | undefined;
      setUnassignedActions(sa?.unassigned ?? []);
      setModuleSlots(sa?.module_slots ?? null);
      const map: Record<number, ActionSlotInfo> = {};
      if (sa?.slots) {
        for (const [k, v] of Object.entries(sa.slots)) {
          const s = Number(k);
          const moduleName = v.module_id ? moduleNames.get(v.module_id) : undefined;
          map[s] = { ...v, slot: s, keycode: v.keycode ?? 0x7e00 + s, module_name: moduleName };
        }
      }
      setActionsBySlot(map);
    } catch {
      // ignore
    } finally {
      setActionsLoaded(true);
    }
  }, []);

  const loadFromKeyboard = useCallback(async () => {
    try {
      const st = await v2Client.vialStatus();
      setConnected(st.connected);
    } catch {
      setConnected(false);
      notify({ kind: "error", title: "Couldn’t reach the keyboard." });
    }
  }, [notify]);

  useEffect(() => {
    if (keymap.model.status === "error") {
      notify({ kind: "error", title: "Couldn’t read the keyboard layout.", detail: keymap.model.error });
    }
  }, [keymap.model.status, keymap.model.error, notify]);

  useEffect(() => {
    void loadActions();
    void loadFromKeyboard();
  }, [loadActions, loadFromKeyboard]);

  const selGeom = useMemo(() => keys.find((k) => k.index === selectedKey) ?? keys[0], [keys, selectedKey]);

  const currentKeycode = useMemo(() => {
    if (!selGeom) return 0;
    return keymaps[activeLayer]?.[selGeom.row]?.[selGeom.col] ?? 0;
  }, [keymaps, activeLayer, selGeom]);

  const decodeCtx = useMemo(() => ({ tapDances: keymap.model.tapDances }), [keymap.model.tapDances]);
  const describeCtx: DescribeContext = useMemo(
    () => ({
      actionsBySlot,
      tapDances: keymap.model.tapDances,
      layerName: layerDisplayName,
      keyIndexAt: (row, col) => keys.find((k) => k.row === row && k.col === col)?.index,
    }),
    [actionsBySlot, keymap.model.tapDances, layerDisplayName, keys],
  );

  const currentDecoded = useMemo(
    () => decodeQmkKeycode(currentKeycode, actionsBySlot, decodeCtx),
    [currentKeycode, actionsBySlot, decodeCtx],
  );

  /** Active layers for working out what transparent keys fall through to (base 0 when unknown). */
  const liveActive = live.active.length > 0 ? live.active : [0];

  // Open the editor that fits a key's binding when another key (or layer) is selected — not when
  // the person just changed this key, so they stay where they are.
  const autoModeFor = useRef<string | null>(null);
  useEffect(() => {
    if (keymaps.length === 0) return;
    const at = `${activeLayer}:${selectedKey}`;
    if (autoModeFor.current === at) return;
    autoModeFor.current = at;
    // While an action waits to be bound, the person is choosing a key for it: stay put.
    if (pendingRef.current) return;
    setEditorMode(modeForKeycode(currentKeycode, keymap.model.tapDances));
    setTapDanceFocus(null);
  }, [activeLayer, selectedKey, keymaps.length, currentKeycode, keymap.model.tapDances]);

  // One place says what happened to the keymap, whoever changed it, with the way back.
  const { undo: undoStep, redo: redoStep } = keymap;
  const doUndo = useCallback(
    async (opts?: StepOptions) => {
      try {
        const res = await undoStep(opts);
        if (res.entry) {
          const entry = res.entry;
          notify({
            kind: "info",
            title: `Undid: ${describeEntry(entry, describeCtx)}`,
            detail: SAVED_ON_KEYBOARD,
            action: { label: "Redo", run: () => void redoRef.current?.({ expect: entry.id }) },
          });
        }
        onSynced?.();
      } catch (e) {
        notify({ kind: "error", title: "Couldn’t undo; the keyboard wasn’t changed.", detail: errorText(e) });
      }
    },
    [undoStep, describeCtx, notify, onSynced],
  );
  const doRedo = useCallback(
    async (opts?: StepOptions) => {
      try {
        const res = await redoStep(opts);
        if (res.entry) {
          const entry = res.entry;
          notify({
            kind: "success",
            title: `Redid: ${describeEntry(entry, describeCtx)}`,
            detail: SAVED_ON_KEYBOARD,
            action: { label: "Undo", run: () => void undoRef.current?.({ expect: entry.id }) },
          });
        }
        onSynced?.();
      } catch (e) {
        notify({ kind: "error", title: "Couldn’t redo; the keyboard wasn’t changed.", detail: errorText(e) });
      }
    },
    [redoStep, describeCtx, notify, onSynced],
  );
  const undoRef = useRef(doUndo);
  undoRef.current = doUndo;
  const redoRef = useRef(doRedo);
  redoRef.current = doRedo;

  const announceEdit = useCallback(
    (entry: KeymapEntry) =>
      notify({
        kind: "success",
        title: describeEntry(entry, describeCtx),
        detail: SAVED_ON_KEYBOARD,
        action: { label: "Undo", run: () => void undoRef.current({ expect: entry.id }) },
      }),
    [describeCtx, notify],
  );

  externalRef.current = ({ op, entry }: ExternalChange) => {
    if (!entry) return;
    const what = describeEntry(entry, describeCtx);
    const from = `From ${sourceWords(entry.source)}`;
    if (op === "undo") {
      notify({
        kind: "info",
        title: `Undid: ${what}`,
        detail: from,
        action: { label: "Redo", run: () => void redoRef.current({ expect: entry.id }) },
      });
    } else {
      notify({
        kind: "info",
        title: op === "redo" ? `Redid: ${what}` : what,
        detail: from,
        action: { label: "Undo", run: () => void undoRef.current({ expect: entry.id }) },
      });
    }
  };

  /** Applies `changes` as one undoable step and says what changed; rethrows after saying why it failed. */
  const { apply: applyStep } = keymap;
  const applyChanges = useCallback(
    async (changes: KeymapChange[], label?: string) => {
      try {
        const res = await applyStep(changes, label);
        if (res.entry) announceEdit(res.entry);
        else notify({ kind: "info", title: "Already set on the keyboard; nothing changed." });
        onSynced?.();
        return res;
      } catch (e) {
        notify({ kind: "error", title: "Not saved: the keyboard wasn’t changed.", detail: errorText(e) });
        throw e;
      }
    },
    [applyStep, announceEdit, notify, onSynced],
  );

  /** Writes a keycode to a key on the layer being edited (with a tap dance it uses, in the same step). */
  const writeKeycode = useCallback(
    async (kc: number, targetGeom: SurfaceKeyGeom, labelHint?: string, withDance?: TapDanceWrite) => {
      if (!connected) {
        notify({ kind: "warning", title: "Connect your keyboard to change its keys." });
        throw new Error("The keyboard isn't connected.");
      }
      const { row, col } = targetGeom;
      const before = keymaps[activeLayer]?.[row]?.[col] ?? 0;
      const changes: KeymapChange[] = [];
      if (withDance) changes.push({ kind: "tap_dance", index: withDance.index, ...withDance.entry });
      changes.push({ kind: "key", layer: activeLayer, row, col, keycode: kc });
      const label = `${keyName(row, col, before, describeCtx)} on ${layerDisplayName(activeLayer)} → ${
        labelHint ?? actionWords(kc, describeCtx)
      }`;
      await applyChanges(changes, label);
    },
    [connected, activeLayer, keymaps, describeCtx, layerDisplayName, applyChanges, notify],
  );

  const assignKeycode = useCallback(
    async (kc: number, labelHint?: string, targetKeyIndex?: number) => {
      const targetGeom = targetKeyIndex != null ? (keys.find((k) => k.index === targetKeyIndex) ?? selGeom) : selGeom;
      if (!targetGeom) return;
      if (targetKeyIndex != null) {
        setSelectedKey(targetKeyIndex);
      }
      try {
        await writeKeycode(kc, targetGeom, labelHint);
      } catch {
        // writeKeycode said what went wrong.
      }
    },
    [keys, selGeom, writeKeycode],
  );

  /** For the tap/hold and tap-dance editors, which also show failures themselves. */
  const assignToSelected = useCallback(
    async (kc: number, labelHint?: string, withDance?: TapDanceWrite) => {
      if (!selGeom) throw new Error("Select a key first.");
      await writeKeycode(kc, selGeom, labelHint, withDance);
    },
    [selGeom, writeKeycode],
  );

  // A tap dance on its own is described from its values (see describeEntry).
  const saveTapDance = useCallback(
    (index: number, entry: TapDanceEntry) => applyChanges([{ kind: "tap_dance", index, ...entry }]),
    [applyChanges],
  );

  /** Chooses an action to bind; the person then says how the selected key triggers it. */
  const chooseBindAction = useCallback((kc: number, name: string) => {
    setPendingBind({ keycode: kc, name });
    setEditorMode("action");
  }, []);
  const cancelBind = useCallback(() => {
    setPendingBind(null);
    setBindTrigger("instead");
    setComboPartners([]);
  }, []);

  // "Bind →" on a module page opens the editor with that action chosen.
  const boundFromModule = useRef<string | null>(null);
  useEffect(() => {
    if (!bindActionId || !actionsLoaded || boundFromModule.current === bindActionId) return;
    boundFromModule.current = bindActionId;
    const action = Object.values(actionsBySlot).find((a) => a.action_id === bindActionId);
    if (action) {
      chooseBindAction(action.keycode, action.label || action.short_label || action.action_id);
      return;
    }
    const waiting = unassignedActions.find((u) => u.action_id === bindActionId);
    notify({
      kind: "warning",
      title: `${waiting?.label || bindActionId} can't be bound to a key yet.`,
      detail: waiting
        ? waiting.reason === "no_free_slot"
          ? "Every module action slot is in use; turn off a module you don't use to free one."
          : waiting.detail || waiting.reason
        : "The keyboard hasn't listed this action. Try Sync Module Actions.",
    });
  }, [bindActionId, actionsLoaded, actionsBySlot, unassignedActions, chooseBindAction, notify]);

  const selectKey = useCallback(
    (k: number) => {
      // Building a combo: clicking keys picks the ones pressed together.
      if (pendingRef.current && bindTrigger === "combo") {
        if (k !== selectedKey) {
          setComboPartners((ps) => (ps.includes(k) ? ps.filter((p) => p !== k) : [...ps, k]));
        }
        return;
      }
      if (k !== selectedKey) setComboPartners([]);
      setSelectedKey(k);
    },
    [bindTrigger, selectedKey],
  );

  const saveCombo = useCallback(
    (combo: ComboEntry) => applyChanges([{ kind: "combo", ...combo }], `Combo ${comboWords(combo, describeCtx)}`),
    [applyChanges, describeCtx],
  );

  // Cmd+Z / Cmd+Shift+Z (Ctrl+Z / Ctrl+Shift+Z or Ctrl+Y elsewhere) undo and redo keymap changes.
  // Text fields keep their own undo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (capturing || !(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      const isUndo = k === "z" && !e.shiftKey;
      const isRedo = (k === "z" && e.shiftKey) || (k === "y" && e.ctrlKey && !e.shiftKey);
      if (!isUndo && !isRedo) return;
      const t = e.target as HTMLElement | null;
      const typing =
        t != null &&
        (t.isContentEditable ||
          t.tagName === "TEXTAREA" ||
          (t.tagName === "INPUT" && !["checkbox", "radio", "range", "button"].includes((t as HTMLInputElement).type)));
      if (typing) return;
      e.preventDefault();
      void (isUndo ? undoRef.current() : redoRef.current());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [capturing]);

  const makeDragProps = (kc: number, label: string) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData("application/x-keyglass-keycode", JSON.stringify({ kc, label }));
      e.dataTransfer.setData("text/plain", label);
      e.dataTransfer.effectAllowed = "copy";
    },
    title: `Click to bind to Key ${selectedKey}, or drag onto any keycap above`,
  });

  const handleDropOnKey = useCallback(
    (keyIndex: number, dt: DataTransfer) => {
      const raw = dt.getData("application/x-keyglass-keycode");
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw) as { kc?: number; label?: string };
        if (typeof parsed.kc !== "number") return;
        if (categoryFor(parsed.kc) === "action") {
          // Dropping an action on a key asks how that key should trigger it.
          setComboPartners([]);
          setSelectedKey(keyIndex);
          chooseBindAction(parsed.kc, parsed.label ?? actionWords(parsed.kc, describeCtx));
        } else {
          void assignKeycode(parsed.kc, parsed.label, keyIndex);
        }
      } catch {
        // ignore invalid drop payload
      }
    },
    [assignKeycode, chooseBindAction, describeCtx],
  );

  // Live "Press any key..." capture mode
  useEffect(() => {
    if (!capturing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const hid = domCodeToHid(e.code);
      setCapturing(false);
      if (hid != null) {
        void assignKeycode(hid);
      } else {
        notify({ kind: "warning", title: `Unrecognized key "${e.code}" — pick from the grid below.` });
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [capturing, assignKeycode, notify]);

  const handleSyncActions = async () => {
    setSyncingActions(true);

    try {
      const res = await v2Client.vialSyncActions();
      await loadActions();
      notify({
        kind: res.firmware_synced ? "success" : "warning",
        title: res.firmware_synced
          ? `Synced ${res.slot_count} module actions to keyboard`
          : "Actions saved on this computer, but not synced to the keyboard.",
      });
    } catch {
      notify({ kind: "error", title: "Couldn’t sync module actions to the keyboard." });
    } finally {
      setSyncingActions(false);
    }
  };

  // If the selected key points to another layer (layer switch, LT, or a tap dance that holds one), offer a jump.
  const linkedLayerTarget = useMemo(() => {
    if (isLayerTap(currentKeycode)) return (currentKeycode >> 8) & 0x0f;
    const op = layerOpOf(currentKeycode);
    if (op) return op.layer;
    const td = tapDanceIndex(currentKeycode);
    const holdOp = td != null ? layerOpOf(keymap.model.tapDances[td]?.on_hold ?? 0) : null;
    return holdOp ? holdOp.layer : null;
  }, [currentKeycode, keymap.model.tapDances]);

  const reloadEverything = () => {
    void loadFromKeyboard();
    if (connected) void keymap.reload();
    void tapping.reload();
  };

  /** Combo descriptions by the key binding they match, for the key faces' titles. */
  const combosByKeycode = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const c of keymap.model.combos) {
      if (c.keys.length === 0) continue;
      for (const k of c.keys) map.set(k, [...(map.get(k) ?? []), comboWords(c, describeCtx)]);
    }
    return map;
  }, [keymap.model.combos, describeCtx]);
  const comboNote = (kc: number) => {
    const list = combosByKeycode.get(kc);
    return list ? ` · Combo: ${list.join("; ")}` : "";
  };
  const history = keymap.model.history;

  const shownLayers = Math.max(1, layerCount);
  const layerIds = Array.from({ length: shownLayers }, (_, i) => i);
  const tdIndex = tapDanceIndex(currentKeycode);
  const behavior = tapHoldBehaviorFor(
    currentKeycode,
    tapping.state,
    tdIndex != null ? keymap.model.tapDances[tdIndex]?.tapping_term_ms : undefined,
  );
  const currentFallThrough =
    currentKeycode === KC_TRNS && selGeom
      ? fallThrough(keymaps, activeLayer, selGeom.row, selGeom.col, liveActive)
      : null;
  const pickerCategory = PICKER_MODES[editorMode];

  /** What a key does on the layer being edited, transparent keys resolved. */
  const effectiveAt = (row: number, col: number) => {
    const kc = keymaps[activeLayer]?.[row]?.[col] ?? 0;
    return kc === KC_TRNS ? fallThrough(keymaps, activeLayer, row, col, liveActive).keycode : kc;
  };
  const partners: ComboPartner[] = comboPartners.flatMap((keyIndex) => {
    const g = keys.find((k) => k.index === keyIndex);
    if (!g) return [];
    const kc = effectiveAt(g.row, g.col);
    return [{ keyIndex, keycode: kc, name: keyName(g.row, g.col, kc, describeCtx) }];
  });
  const bindKey =
    selGeom && pendingBind
      ? {
          layer: activeLayer,
          row: selGeom.row,
          col: selGeom.col,
          keycode: currentKeycode,
          effective: currentFallThrough?.keycode ?? currentKeycode,
          name: keyName(selGeom.row, selGeom.col, currentFallThrough?.keycode ?? currentKeycode, describeCtx),
        }
      : null;
  const bindPlan =
    bindKey && pendingBind
      ? planBind({
          trigger: bindTrigger,
          action: pendingBind.keycode,
          key: bindKey,
          partners: bindTrigger === "combo" ? partners : [],
          keymaps,
          tapDances: keymap.model.tapDances,
          combos: keymap.model.combos,
          baseLayer: live.base ?? 0,
          defaultTermMs: tapping.state.values[QSID_TAPPING_TERM],
          ctx: describeCtx,
        })
      : null;
  const bindUnavailable = !connected
    ? "Connect your keyboard to change its keys."
    : keymap.model.status !== "ready"
      ? "Reading the keyboard's keymap…"
      : null;

  const bindNow = async () => {
    if (!bindPlan || bindPlan.problem || bindUnavailable) return;
    setBinding(true);
    try {
      await applyChanges(bindPlan.changes, bindPlan.label);
      cancelBind();
    } catch {
      // applyChanges said what went wrong; the choice stays so it can be tried again.
    } finally {
      setBinding(false);
    }
  };
  /** Combos that use what the selected key does, e.g. "Esc + Enter → Play / Exit DOOM". */
  const selectedCombos = combosByKeycode.get(currentFallThrough?.keycode ?? currentKeycode) ?? [];

  return (
    <div className="kg-module-page">
      {/* Calm Module Header */}
      <div className="kg-page-header">
        <div className="kg-page-title-row">
          <h1>QMK Keymap</h1>
          <span className="kg-pill-subtle">Native Live EEPROM</span>
          <span className={`kg-status-badge ${connected ? "is-ok" : "is-warn"}`}>
            {connected === null ? "Checking…" : connected ? "Live Connected" : "Keyboard Offline"}
          </span>
        </div>
        <div className="kg-header-actions">
          {keymap.busy && (
            <span className="kg-muted" role="status">
              {keymap.busy}
            </span>
          )}
          <button
            type="button"
            className="kg-btn-ghost"
            disabled={!history?.can_undo || keymap.busy != null}
            title={history?.undo ? `Undo ${describeEntry(history.undo, describeCtx)} (⌘Z)` : "Nothing to undo"}
            onClick={() => void doUndo()}
          >
            Undo
          </button>
          <button
            type="button"
            className="kg-btn-ghost"
            disabled={!history?.can_redo || keymap.busy != null}
            title={history?.redo ? `Redo ${describeEntry(history.redo, describeCtx)} (⇧⌘Z)` : "Nothing to redo"}
            onClick={() => void doRedo()}
          >
            Redo
          </button>
          <button
            type="button"
            className="kg-btn-ghost"
            disabled={syncingActions}
            onClick={() => void handleSyncActions()}
          >
            {syncingActions ? "Syncing…" : "Sync Module Actions"}
          </button>
          <button
            type="button"
            className={showTapping ? "kg-btn-primary" : "kg-btn-ghost"}
            aria-expanded={showTapping}
            onClick={() => setShowTapping((v) => !v)}
          >
            Tap &amp; Hold Settings
          </button>
          <button
            type="button"
            className={showCombos ? "kg-btn-primary" : "kg-btn-ghost"}
            aria-expanded={showCombos}
            onClick={() => setShowCombos((v) => !v)}
          >
            Combos
          </button>
          <button type="button" className="kg-btn-ghost" onClick={reloadEverything}>
            Reload from Keyboard
          </button>
        </div>
      </div>

      {/* Layer Switcher Pills (up to 16 layers with custom names & live Profile links!) */}
      <div className="kg-layer-pills" role="tablist" aria-label="QMK Layers">
        {layerIds.map((idx) => {
          const linkedProfs = profilesByLayer[idx] ?? [];
          const isBase = live.base === idx;
          const isLive = live.top === idx;
          const lbl = layerDisplayName(idx);
          const liveWords = isLive
            ? isBase
              ? "The keyboard is using this layer now (base layer)"
              : "The keyboard is using this layer now"
            : isBase
              ? "Base layer the keyboard is using under the active layer"
              : null;
          return (
            <button
              key={idx}
              type="button"
              role="tab"
              aria-selected={activeLayer === idx}
              className={`kg-layer-pill ${activeLayer === idx ? "is-active" : ""}`}
              onClick={() => chooseLayer(idx)}
              title={[
                `Layer ${idx} (${lbl})`,
                linkedProfs.length > 0 ? `Activated by profile: ${linkedProfs.map((p) => p.name).join(", ")}` : null,
                liveWords,
              ]
                .filter(Boolean)
                .join(" — ")}
            >
              {(isLive || isBase) && (
                <span
                  className={`kg-conn-dot ${isLive ? "is-on" : ""}`}
                  style={{ display: "inline-block", marginRight: 6, verticalAlign: "middle" }}
                  aria-hidden="true"
                />
              )}
              L{idx} · {lbl}
              {isLive && <span className="kg-layer-live">{isBase ? "in use" : "active"}</span>}
              {!isLive && isBase && <span className="kg-layer-live">base</span>}
            </button>
          );
        })}
        {activeLayer > 0 && connected && (
          <button
            type="button"
            className="kg-btn-ghost"
            style={{ marginLeft: "auto", padding: "4px 10px", fontSize: 11 }}
            disabled={fillingQwerty}
            onClick={() => void handleFillPlainQwerty()}
            title="Fill Q–P, A–;, Z–M on this layer with plain QWERTY letters (no tap-hold / mod-taps)"
          >
            {fillingQwerty ? "Filling…" : `Fill L${activeLayer} Plain QWERTY`}
          </button>
        )}
      </div>

      {/* Layer Controls Strip: Rename Layer + Assign Profile Default Layer + Draggable On-Keyboard Layer Badge */}
      <div className="kg-calm-card kg-calm-row" style={{ padding: "8px 14px", flexWrap: "wrap", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span className="kg-muted" style={{ fontSize: 11 }}>
            Layer {activeLayer} name:
          </span>
          <input
            type="text"
            value={layerNameDraft}
            onChange={(e) => setLayerNameDraft(e.target.value)}
            onBlur={() => {
              if ((layerNames[String(activeLayer)] ?? "") !== layerNameDraft.trim()) {
                void handleSaveLayerName(activeLayer, layerNameDraft);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                void handleSaveLayerName(activeLayer, layerNameDraft);
                (e.target as HTMLInputElement).blur();
              }
            }}
            placeholder={defaultLayerName(activeLayer)}
            style={{ width: 132, padding: "4px 8px", fontSize: 12 }}
          />
          <span className="kg-muted" style={{ fontSize: 11, marginLeft: 4 }}>
            Default for profile:
          </span>
          <select
            value=""
            onChange={(e) => {
              const pid = e.target.value;
              if (!pid) return;
              const existing = profiles.find((p) => p.id === pid);
              void handleToggleProfileLayerLink(pid, existing?.qmk_layer !== activeLayer);
            }}
            style={{ padding: "4px 8px", fontSize: 12 }}
            title="Toggle which Profile automatically selects this layer as its default layer"
          >
            <option value="">
              {(profilesByLayer[activeLayer] ?? []).length > 0
                ? (profilesByLayer[activeLayer] ?? []).map((p) => p.name).join(", ")
                : "None (click to assign…)"}
            </option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.qmk_layer === activeLayer ? `✓ ${p.name} (click to clear)` : `Assign to ${p.name}`}
              </option>
            ))}
          </select>
          {(profilesByLayer[activeLayer] ?? []).length > 0 && onOpenProfile && (
            <button
              type="button"
              className="kg-btn-ghost"
              style={{ padding: "2px 8px", fontSize: 11 }}
              onClick={() => onOpenProfile(profilesByLayer[activeLayer][0].id)}
            >
              Open Profile →
            </button>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: "auto", flexWrap: "wrap" }}>
          <label
            style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, cursor: "pointer" }}
            title="Show a draggable active layer indicator pill directly on your keyboard display"
          >
            <input
              type="checkbox"
              checked={badgeEnabled}
              onChange={(e) => {
                const on = e.target.checked;
                setBadgeEnabled(on);
                void persistLayerBadgeConfig({ layer_badge_enabled: on });
              }}
            />
            <span>Layer Badge on Keyboard</span>
          </label>
          {badgeEnabled && (
            <>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={badgeHideBase}
                  onChange={(e) => {
                    const hide = e.target.checked;
                    setBadgeHideBase(hide);
                    void persistLayerBadgeConfig({ layer_badge_hide_base: hide });
                  }}
                />
                <span className="kg-muted">Hide on base</span>
              </label>
              <button
                type="button"
                className="kg-btn-ghost"
                style={{ padding: "2px 7px", fontSize: 11 }}
                onClick={() => {
                  const def = { x: 0.9, y: 0.06 };
                  setBadgePos(def);
                  void persistLayerBadgeConfig({ layer_badge_x: def.x, layer_badge_y: def.y });
                }}
              >
                Reset Pos
              </button>
            </>
          )}
        </div>
      </div>

      {/* Double-Click Quick-Capture Banner */}
      {capturing && (
        <div
          className="kg-calm-card kg-calm-row"
          style={{ borderColor: "rgba(92, 225, 255, 0.55)", background: "rgba(92, 225, 255, 0.08)" }}
        >
          <div style={{ fontSize: 12 }}>
            <strong style={{ color: "#7dd3fc" }}>
              Listening for key press on Key {selectedKey} (L{activeLayer})…
            </strong>{" "}
            <span className="kg-muted">Press any physical key on your keyboard to bind it immediately.</span>
          </div>
          <button type="button" className="kg-btn-ghost" onClick={() => setCapturing(false)}>
            Cancel
          </button>
        </div>
      )}

      {/* Shared Interactive 85-Key Keyboard (with Draggable On-Keyboard Layer Badge!) */}
      <div className="kg-surface-wrap" ref={surfaceBoxRef}>
        <KeyboardSurface
          keys={keys}
          selectedKey={selectedKey}
          onSelectKey={(k) => {
            selectKey(k);
            if (capturing) setCapturing(false);
          }}
          onDoubleClickKey={(k) => {
            setSelectedKey(k);
            setCapturing(true);
          }}
          onDropOnKey={handleDropOnKey}
          topBarSummary={
            live.top != null && live.top !== activeLayer
              ? `Editing L${activeLayer} (${layerDisplayName(activeLayer)}) — the keyboard is using L${live.top} (${layerDisplayName(live.top)}) right now`
              : badgeEnabled
                ? `Editing L${activeLayer} (${layerDisplayName(activeLayer)}) — Drag the glowing Layer Badge pill anywhere on the keyboard`
                : `Editing L${activeLayer} (${layerDisplayName(activeLayer)}) — Click a key, double-click & type to quick-bind, or drag any binding below`
          }
          overlayChildren={
            badgeEnabled ? (
              <div
                role="slider"
                aria-label="Draggable Layer Badge Position"
                aria-valuenow={Math.round(badgePos.x * 100)}
                aria-valuetext={`${Math.round(badgePos.x * 100)}%, ${Math.round(badgePos.y * 100)}%`}
                tabIndex={0}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDraggingBadge(true);
                }}
                onPointerMove={(e) => {
                  if (!draggingBadge) return;
                  const surface = e.currentTarget.parentElement;
                  if (!surface) return;
                  const rect = surface.getBoundingClientRect();
                  const nx = Math.max(0.04, Math.min(0.96, (e.clientX - rect.left) / rect.width));
                  const ny = Math.max(0.03, Math.min(0.96, (e.clientY - rect.top) / rect.height));
                  setBadgePos({ x: Number(nx.toFixed(3)), y: Number(ny.toFixed(3)) });
                }}
                onPointerUp={(e) => {
                  if (!draggingBadge) return;
                  e.currentTarget.releasePointerCapture(e.pointerId);
                  setDraggingBadge(false);
                  const surface = e.currentTarget.parentElement;
                  if (!surface) return;
                  const rect = surface.getBoundingClientRect();
                  const nx = Number(Math.max(0.04, Math.min(0.96, (e.clientX - rect.left) / rect.width)).toFixed(3));
                  const ny = Number(Math.max(0.03, Math.min(0.96, (e.clientY - rect.top) / rect.height)).toFixed(3));
                  setBadgePos({ x: nx, y: ny });
                  void persistLayerBadgeConfig({ layer_badge_x: nx, layer_badge_y: ny });
                }}
                style={{
                  position: "absolute",
                  left: `${badgePos.x * 100}%`,
                  top: `${badgePos.y * 100}%`,
                  transform: "translate(-50%, -50%)",
                  zIndex: 25,
                  cursor: draggingBadge ? "grabbing" : "grab",
                  userSelect: "none",
                  padding: "4px 12px",
                  borderRadius: 999,
                  background: "rgba(10, 14, 24, 0.88)",
                  border: "1.5px solid rgba(92, 225, 255, 0.8)",
                  boxShadow: draggingBadge ? "0 0 20px rgba(92, 225, 255, 0.55)" : "0 4px 14px rgba(0, 0, 0, 0.55)",
                  color: "#eef6ff",
                  fontSize: 12,
                  fontWeight: 600,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  whiteSpace: "nowrap",
                }}
                title="Drag anywhere on the keyboard to position the live Layer Badge"
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: "50%",
                    background: "#5ce1ff",
                    display: "inline-block",
                  }}
                />
                L{activeLayer} · {layerDisplayName(activeLayer)}
              </div>
            ) : null
          }
          renderKey={(k) => {
            const isCap = capturing && selectedKey === k.index;
            if (isCap) {
              return {
                label: "Type…",
                sub: "listen",
                color: "#5ce1ff",
                border: "rgba(92, 225, 255, 0.9)",
                bg: "rgba(92, 225, 255, 0.16)",
                title: `Listening for physical key press on Key ${k.index}`,
              };
            }
            const kc = keymaps[activeLayer]?.[k.row]?.[k.col] ?? 0;
            const hex = hexKeycode(kc);
            if (kc === KC_TRNS) {
              // Show what a transparent key falls through to, muted, with the layer it comes from.
              const ft = fallThrough(keymaps, activeLayer, k.row, k.col, liveActive);
              const below = decodeQmkKeycode(ft.keycode, actionsBySlot, decodeCtx);
              return {
                label: ft.keycode === KC_TRNS ? "▽" : below.label,
                sub: `▽ L${ft.layer}`,
                color: "#64748b",
                muted: true,
                title: `Key ${k.index} (R${k.row} C${k.col}) · Transparent — falls through to L${ft.layer}: ${below.detail ?? below.label} (${hex})${comboNote(ft.keycode)}`,
              };
            }
            const dec = decodeQmkKeycode(kc, actionsBySlot, decodeCtx);
            const inCombo = pendingBind != null && bindTrigger === "combo" && comboPartners.includes(k.index);
            return {
              ...(inCombo ? { border: "rgba(250, 104, 49, 0.95)", bg: "rgba(250, 104, 49, 0.14)" } : {}),
              label: dec.label,
              sub: dec.sub,
              color: dec.accent || "#eef4ff",
              muted: dec.kind === "none",
              dotColor:
                dec.kind === "gamepad"
                  ? "#58f29c"
                  : dec.kind === "action"
                    ? dec.accent || "#fa6831"
                    : dec.kind === "layer" || dec.kind === "hold_tap"
                      ? "#a78bfa"
                      : undefined,
              title: `Key ${k.index} (R${k.row} C${k.col}) · ${dec.detail ?? dec.label} (${hex})${comboNote(kc)} — Double-click to quick-bind`,
            };
          }}
        />
      </div>

      {showTapping && (
        <div className="kg-calm-card" style={{ padding: "14px 18px" }}>
          <TappingSettingsPanel state={tapping.state} onSet={tapping.set} onReload={() => void tapping.reload()} />
        </div>
      )}

      {showCombos && (
        <div className="kg-calm-card" style={{ padding: "14px 18px" }}>
          <ComboEditor
            combos={keymap.model.combos}
            selected={
              selGeom && keymap.model.status === "ready"
                ? {
                    name: keyName(selGeom.row, selGeom.col, currentFallThrough?.keycode ?? currentKeycode, describeCtx),
                    keycode: currentFallThrough?.keycode ?? currentKeycode,
                  }
                : null
            }
            actionsBySlot={actionsBySlot}
            describe={describeCtx}
            layerCount={shownLayers}
            layerName={layerDisplayName}
            busy={keymap.busy != null}
            onSave={saveCombo}
          />
        </div>
      )}

      {/* Focused Single-Key Binding Strip */}
      <div className="kg-keymap-strip">
        <div className="kg-strip-top">
          <div className="kg-strip-id" style={{ flexWrap: "wrap" }}>
            <strong>Key {selectedKey}</strong>
            {selGeom && (
              <span className="kg-muted">
                (R{selGeom.row} C{selGeom.col})
              </span>
            )}
            <span className="kg-pill-accent">
              L{activeLayer} · {layerDisplayName(activeLayer)}
            </span>
            <span className="kg-muted">
              Bound to:{" "}
              <strong style={{ color: currentDecoded.accent || "#eef4ff" }}>
                {currentDecoded.detail ?? currentDecoded.label}
              </strong>{" "}
              <code style={{ opacity: 0.65 }}>{hexKeycode(currentKeycode)}</code>
            </span>
            {currentFallThrough && (
              <span className="kg-muted">
                → falls through to L{currentFallThrough.layer}:{" "}
                <strong>
                  {decodeQmkKeycode(currentFallThrough.keycode, actionsBySlot, decodeCtx).detail ??
                    decodeQmkKeycode(currentFallThrough.keycode, actionsBySlot, decodeCtx).label}
                </strong>
              </span>
            )}
            {selectedCombos.length > 0 && (
              <span className="kg-muted">
                Combo: <strong>{selectedCombos.join("; ")}</strong>
              </span>
            )}
            {activeLayer > 0 && currentKeycode !== KC_TRNS && (
              <button
                type="button"
                className="kg-btn-ghost"
                style={{ padding: "3px 9px", fontSize: 11 }}
                title="Transparent keys use whatever the layer below has here"
                onClick={() => void assignKeycode(KC_TRNS, "Transparent")}
              >
                ▽ Make transparent
              </button>
            )}
            {linkedLayerTarget != null && linkedLayerTarget !== activeLayer && linkedLayerTarget < shownLayers && (
              <button type="button" className="kg-btn-ghost" onClick={() => chooseLayer(linkedLayerTarget)}>
                Edit L{linkedLayerTarget} · {layerDisplayName(linkedLayerTarget)} →
              </button>
            )}
          </div>
          {behavior && (
            <div className="kg-muted" style={{ width: "100%" }}>
              {behavior}{" "}
              <button type="button" className="kg-link-btn" onClick={() => setShowTapping(true)}>
                Tap &amp; hold settings
              </button>
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap" }}>
            <span className="kg-mode-label" id="kg-keymap-mode-label">
              Set this key to:
            </span>
            <div className="kg-segmented" role="tablist" aria-labelledby="kg-keymap-mode-label">
              {EDITOR_MODES.map(([m, lbl]) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={editorMode === m}
                  className={`kg-seg-btn ${editorMode === m ? "is-active" : ""}`}
                  onClick={() => {
                    setEditorMode(m);
                    if (m !== "action") cancelBind();
                  }}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="kg-strip-body">
          {pendingBind && bindPlan && bindKey && (
            <BindTriggerCard
              actionName={pendingBind.name}
              keyName={bindKey.name}
              trigger={bindTrigger}
              onTrigger={(t) => {
                setBindTrigger(t);
                if (t !== "combo") setComboPartners([]);
              }}
              plan={bindPlan}
              partners={partners}
              onRemovePartner={(k) => setComboPartners((ps) => ps.filter((p) => p !== k))}
              unavailable={bindUnavailable}
              busy={binding || keymap.busy != null}
              onBind={() => void bindNow()}
              onCancel={cancelBind}
            />
          )}
          {pickerCategory && (
            <ActionPicker
              label="Key binding"
              value={pickerCategory === "action" && pendingBind ? pendingBind.keycode : currentKeycode}
              category={pickerCategory}
              onPick={(kc, lbl) =>
                pickerCategory === "action" ? chooseBindAction(kc, lbl) : void assignKeycode(kc, lbl)
              }
              actionsBySlot={actionsBySlot}
              layerCount={shownLayers}
              layerName={layerDisplayName}
              chipProps={makeDragProps}
              toolbarExtra={
                <button
                  type="button"
                  className={capturing ? "kg-btn-primary" : "kg-btn-ghost"}
                  onClick={() => setCapturing((v) => !v)}
                >
                  {capturing ? "Press any key now…" : "⌨ Press Key to Bind"}
                </button>
              }
            />
          )}

          {editorMode === "action" && (
            <>
              {moduleSlots && (
                <div className="kg-muted" style={{ fontSize: 11, marginTop: 8 }}>
                  Module action slots: {moduleSlots.used} of {moduleSlots.total} in use.
                </div>
              )}
              {unassignedActions.length > 0 && (
                <div className="kg-muted" style={{ fontSize: 11, marginTop: 6 }}>
                  <strong>Not bindable yet ({unassignedActions.length}):</strong>{" "}
                  {unassignedActions
                    .map(
                      (u) =>
                        `${u.label || u.action_id} (${u.module_id}: ${
                          u.reason === "no_free_slot" ? "no free slot" : u.detail || u.reason
                        })`,
                    )
                    .join(", ")}
                </div>
              )}
            </>
          )}

          {editorMode === "gamepad" && (
            <div className="kg-muted" style={{ marginTop: 8, fontSize: 12 }}>
              Bind any Hall-effect key to an analog stick, trigger, or button — turn on Classic HID in the{" "}
              <strong>Analog Gamepad</strong> module to stream at 1000 Hz as a standard USB gamepad.
            </div>
          )}

          {editorMode === "hold_tap" && selGeom && (
            <TapHoldEditor
              keycode={currentKeycode}
              here={{ layer: activeLayer, row: selGeom.row, col: selGeom.col }}
              keymaps={keymaps}
              tapDances={tapDanceState.status === "ready" ? tapDanceState.entries : null}
              tapping={tapping.state}
              actionsBySlot={actionsBySlot}
              layerCount={shownLayers}
              layerName={layerDisplayName}
              onAssign={assignToSelected}
              onOpenTapDance={(i) => {
                setTapDanceFocus(i);
                setEditorMode("tap_dance");
              }}
              onOpenSettings={() => setShowTapping(true)}
            />
          )}

          {editorMode === "tap_dance" && (
            <TapDanceEditor
              tapDances={tapDanceState}
              currentKeycode={currentKeycode}
              keyName={`Key ${selectedKey}`}
              keymaps={keymaps}
              actionsBySlot={actionsBySlot}
              layerCount={shownLayers}
              layerName={layerDisplayName}
              defaultTermMs={tapping.state.values[QSID_TAPPING_TERM]}
              focusIndex={tapDanceFocus}
              onSave={saveTapDance}
              onAssign={assignToSelected}
              onReload={() => void keymap.reload()}
            />
          )}
        </div>
      </div>
    </div>
  );
};
