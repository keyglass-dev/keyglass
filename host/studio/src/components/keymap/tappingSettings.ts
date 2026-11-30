/**
 * The Vial QMK Settings that decide whether a tap/hold key was tapped or held, with plain-words help,
 * read and written over the Vial QMK-settings protocol. A setting the firmware doesn't list in its
 * query answer isn't offered.
 */
import { useCallback, useEffect, useState } from "react";
import {
  isLayerTap,
  isModTap,
  tapDanceIndex,
  vialQmkSettingGet,
  vialQmkSettingSet,
  vialQmkSettingsQuery,
} from "../../api/vialProtocol";

export const QSID_TAPPING_TERM = 7;
export const QSID_PERMISSIVE_HOLD = 22;
export const QSID_HOLD_ON_OTHER_KEY_PRESS = 23;
export const QSID_RETRO_TAPPING = 24;
export const QSID_QUICK_TAP_TERM = 25;
export const QSID_CHORDAL_HOLD = 26;
export const QSID_FLOW_TAP_TERM = 27;
export const QSID_LAYER_TAP_STYLE = 28;
export const QSID_MOD_TAP_STYLE = 29;

export interface TappingSettingDef {
  qsid: number;
  width: 1 | 2;
  kind: "ms" | "bool" | "style";
  label: string;
  help: string;
}

export const TAPPING_SETTINGS: TappingSettingDef[] = [
  {
    qsid: QSID_LAYER_TAP_STYLE,
    width: 1,
    kind: "style",
    label: "Layer-Tap keys",
    help: "How keys that tap a key and hold a layer decide.",
  },
  {
    qsid: QSID_MOD_TAP_STYLE,
    width: 1,
    kind: "style",
    label: "Mod-Tap keys",
    help: "How keys that tap a key and hold a modifier decide.",
  },
  {
    qsid: QSID_TAPPING_TERM,
    width: 2,
    kind: "ms",
    label: "Tapping term",
    help: "Release a tap/hold key sooner than this and it's a tap; hold it longer and it's a hold.",
  },
  {
    qsid: QSID_QUICK_TAP_TERM,
    width: 2,
    kind: "ms",
    label: "Quick tap term",
    help: "Tap, then press and hold again within this time to repeat the tap (e.g. hold Space to auto-repeat) instead of holding.",
  },
  {
    qsid: QSID_FLOW_TAP_TERM,
    width: 2,
    kind: "ms",
    label: "Flow tap term",
    help: "While you're typing, a tap/hold key pressed within this time of the previous key is always a tap. 0 turns it off.",
  },
  {
    qsid: QSID_PERMISSIVE_HOLD,
    width: 1,
    kind: "bool",
    label: "Permissive hold",
    help: "Pressing and releasing another key while the tap/hold key is down makes it a hold, even inside the tapping term.",
  },
  {
    qsid: QSID_HOLD_ON_OTHER_KEY_PRESS,
    width: 1,
    kind: "bool",
    label: "Hold on other key press",
    help: "Pressing any other key while the tap/hold key is down makes it a hold right away.",
  },
  {
    qsid: QSID_CHORDAL_HOLD,
    width: 1,
    kind: "bool",
    label: "Chordal hold",
    help: "Another key on the same hand settles the tap/hold key as a tap; only the other hand can make it a hold.",
  },
  {
    qsid: QSID_RETRO_TAPPING,
    width: 1,
    kind: "bool",
    label: "Retro tapping",
    help: "Hold past the tapping term and release without pressing anything else, and it still sends the tap.",
  },
];

export interface TapHoldStyleOption {
  value: number;
  name: string;
  goodFor?: string;
  help: string;
}

/** Per-type tap-hold styles (QMK Settings 28 = Layer-Tap, 29 = Mod-Tap). */
export const TAP_HOLD_STYLES: TapHoldStyleOption[] = [
  {
    value: 0,
    name: "Follow the general settings",
    help: "Uses Permissive hold, Hold on other key press and Chordal hold as set below.",
  },
  {
    value: 1,
    name: "Hold on other key press",
    goodFor: "layer keys",
    help: "Pressing any other key while this one is down makes it a hold.",
  },
  {
    value: 2,
    name: "Home-row",
    goodFor: "home-row mods",
    help: "Rolling onto keys on the same hand stays a tap; holding it while you tap a key on the other hand is a hold.",
  },
  {
    value: 3,
    name: "Tap preferred",
    help: "Only the tapping term decides: release before it for a tap, hold past it for a hold.",
  },
];

export function styleName(value: number | undefined): string {
  return TAP_HOLD_STYLES.find((s) => s.value === value)?.name ?? "Follow the general settings";
}

export interface TappingSettingsState {
  status: "idle" | "loading" | "ready" | "error";
  /** QMK Settings ids the firmware serves. */
  supported: Set<number>;
  values: Record<number, number>;
  error?: string;
}

const INITIAL: TappingSettingsState = { status: "idle", supported: new Set(), values: {} };

/** Reads the tapping settings once the keyboard is connected; `set` writes one and reads it back. */
export function useTappingSettings(connected: boolean | null) {
  const [state, setState] = useState<TappingSettingsState>(INITIAL);

  const reload = useCallback(async () => {
    setState((s) => ({ ...s, status: "loading", error: undefined }));
    try {
      const ids = new Set(await vialQmkSettingsQuery());
      const values: Record<number, number> = {};
      for (const def of TAPPING_SETTINGS) {
        if (!ids.has(def.qsid)) continue;
        const v = await vialQmkSettingGet(def.qsid, def.width);
        if (v != null) values[def.qsid] = v;
      }
      setState({ status: "ready", supported: ids, values });
    } catch (err) {
      setState({
        status: "error",
        supported: new Set(),
        values: {},
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }, []);

  useEffect(() => {
    if (connected) void reload();
  }, [connected, reload]);

  const set = useCallback(async (qsid: number, value: number) => {
    const def = TAPPING_SETTINGS.find((d) => d.qsid === qsid);
    if (!def) throw new Error(`Unknown tapping setting ${qsid}`);
    await vialQmkSettingSet(qsid, value, def.width);
    const back = await vialQmkSettingGet(qsid, def.width);
    setState((s) => ({ ...s, values: { ...s.values, [qsid]: back ?? value } }));
  }, []);

  return { state, reload, set };
}

/** Plain words for how a key decides between tap and hold, under the current settings. */
export function tapHoldBehaviorFor(kc: number, settings: TappingSettingsState, tapDanceTermMs?: number): string | null {
  const term = settings.values[QSID_TAPPING_TERM];
  if (isModTap(kc) || isLayerTap(kc)) {
    const qsid = isModTap(kc) ? QSID_MOD_TAP_STYLE : QSID_LAYER_TAP_STYLE;
    const kind = isModTap(kc) ? "Mod-Tap" : "Layer-Tap";
    const termText = term != null ? `, tapping term ${term} ms` : "";
    if (!settings.supported.has(qsid)) {
      return `${kind} key — decided by the general tapping settings${termText}.`;
    }
    const style = settings.values[qsid] ?? 0;
    if (style === 0) return `${kind} key — follows the general tapping settings${termText}.`;
    return `${kind} key — ${styleName(style)} style${termText}.`;
  }
  if (tapDanceIndex(kc) != null) {
    const t = tapDanceTermMs ? ` (${tapDanceTermMs} ms)` : "";
    return `Tap dance — held longer than its own tapping term${t} is a hold; pressing another key first makes it a tap.`;
  }
  return null;
}
