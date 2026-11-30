/**
 * Which layer the keyboard is actually resolving keys from, from what the keyboard reports on the bus.
 *
 * Preference order: the firmware's own layer state (`keyboard/state` default/active layer bitfields),
 * then the per-key `source_layer` in `keyboard/resolved_keys`, then the host's requested
 * `keyboard/layer_override`. A profile's configured layer is a wish, not evidence, so it isn't used.
 */
import { useEffect, useState } from "react";
import { v2Client } from "../../api/v2Client";

export interface LiveLayerInfo {
  /** The base (default) layer. */
  base: number | null;
  /** The highest active layer — the one the keyboard resolves keys from first. */
  top: number | null;
  /** Every active layer, ascending (base included). */
  active: number[];
  source: "keyboard" | "resolved_keys" | "layer_override" | null;
  /** The host's requested base layer, when it asked for one. */
  override: number | null;
}

const NONE: LiveLayerInfo = { base: null, top: null, active: [], source: null, override: null };

function bits(n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < 32; i++) if (Math.floor(n / 2 ** i) % 2 === 1) out.push(i);
  return out;
}

interface KeyboardStatePayload {
  active_layer_bitfield?: number;
  default_layer_bitfield?: number;
  qmk_state_valid?: boolean;
}

export function liveLayerFrom(
  state: KeyboardStatePayload | undefined,
  resolved: { keys?: Array<{ source_layer?: number }> } | undefined,
  override: { layer?: number | null } | undefined,
): LiveLayerInfo {
  const ovr = typeof override?.layer === "number" ? override.layer : null;
  const defBits = typeof state?.default_layer_bitfield === "number" ? state.default_layer_bitfield : 0;
  if (state && defBits > 0 && state.qmk_state_valid !== false) {
    const actBits = typeof state.active_layer_bitfield === "number" ? state.active_layer_bitfield : 0;
    const base = Math.max(...bits(defBits));
    const active = [...new Set([...bits(defBits), ...bits(actBits)])].sort((a, b) => a - b);
    return { base, top: Math.max(...active), active, source: "keyboard", override: ovr };
  }
  const layers = (resolved?.keys ?? []).map((k) => k.source_layer).filter((l): l is number => typeof l === "number");
  if (layers.length > 0) {
    const top = Math.max(...layers);
    const active = [...new Set(layers)].sort((a, b) => a - b);
    return { base: ovr ?? Math.min(...layers), top, active, source: "resolved_keys", override: ovr };
  }
  if (ovr != null) return { base: ovr, top: ovr, active: [ovr], source: "layer_override", override: ovr };
  return NONE;
}

async function retained<T>(topic: string): Promise<T | undefined> {
  try {
    const res = await v2Client.getBusRetained(topic);
    return res.messages.find((m) => m.topic === topic)?.payload as T | undefined;
  } catch {
    return undefined;
  }
}

/** Polls the keyboard's live layer. */
export function useLiveLayer(pollMs = 2000): LiveLayerInfo {
  const [info, setInfo] = useState<LiveLayerInfo>(NONE);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      const [state, resolved, override] = await Promise.all([
        retained<KeyboardStatePayload>("keyboard/state"),
        retained<{ keys?: Array<{ source_layer?: number }> }>("keyboard/resolved_keys"),
        retained<{ layer?: number | null }>("keyboard/layer_override"),
      ]);
      if (!alive) return;
      const next = liveLayerFrom(state, resolved, override);
      setInfo((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    void tick();
    const id = window.setInterval(() => void tick(), pollMs);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [pollMs]);
  return info;
}

/**
 * What a transparent key on `layer` falls through to with the keyboard's current layers: the highest
 * lower active layer that isn't transparent there, else layer 0 (QMK's fallback).
 */
export function fallThrough(
  keymaps: number[][][],
  layer: number,
  row: number,
  col: number,
  activeLayers: number[],
): { layer: number; keycode: number } {
  const below = activeLayers.filter((l) => l < layer).sort((a, b) => b - a);
  for (const l of below) {
    const kc = keymaps[l]?.[row]?.[col];
    if (kc != null && kc !== 1) return { layer: l, keycode: kc };
  }
  return { layer: 0, keycode: keymaps[0]?.[row]?.[col] ?? 0 };
}
