/**
 * The keymap as the keyboard holds it, and the only way Studio changes it.
 *
 * Reads come from the daemon's `GET /v2/keymap`; changes, undo and redo go through the daemon's
 * keymap API, which confirms each value by readback. The model only ever shows values the daemon
 * reported from the keyboard: there's no optimistic value to snap back. While an operation runs,
 * `busy` says so; after a failure the model is read again, because part of it may have changed.
 *
 * Changes made anywhere else (fluxctl, another window, an AI through the API) arrive on the
 * daemon's `host/keymap/edits` topic and are applied the same way, then reported through
 * `onExternal`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ComboEntry,
  errorText,
  KEYMAP_TOPIC,
  type KeymapChange,
  type KeymapEntry,
  type KeymapEvent,
  type KeymapHistory,
  type KeymapResult,
  type KeymapSnapshot,
  keymapApi,
  type StepOptions,
} from "../api/keymapApi";
import { v2Client } from "../api/v2Client";
import type { TapDanceEntry } from "../api/vialProtocol";

export interface KeymapModel {
  status: "idle" | "loading" | "ready" | "offline" | "error";
  error?: string;
  layerCount: number;
  /** `[layer][row][col]` QMK keycodes. */
  layers: number[][][];
  tapDances: TapDanceEntry[];
  combos: ComboEntry[];
  history: KeymapHistory | null;
  revision: number;
}

/** A change another client made, as it reached this window. */
export interface ExternalChange {
  op: "edit" | "undo" | "redo";
  /** The step that was made, undone or redone. */
  entry: KeymapEntry | null;
}

const EMPTY: KeymapModel = {
  status: "idle",
  layerCount: 0,
  layers: [],
  tapDances: [],
  combos: [],
  history: null,
  revision: 0,
};

function fromSnapshot(s: KeymapSnapshot): KeymapModel {
  return {
    status: "ready",
    layerCount: s.layer_count,
    layers: s.layers,
    tapDances: s.tap_dances.map(({ index: _index, ...td }) => td),
    combos: s.combos,
    history: s.history,
    revision: s.revision,
  };
}

/** The model with the values the keyboard now holds at `changes` applied. */
export function withValues(m: KeymapModel, changes: KeymapChange[]): KeymapModel {
  let { layers, tapDances, combos } = m;
  for (const c of changes) {
    if (c.kind === "key") {
      if (layers === m.layers) layers = m.layers.map((l) => l.map((r) => [...r]));
      if (layers[c.layer]?.[c.row]) layers[c.layer][c.row][c.col] = c.keycode;
    } else if (c.kind === "tap_dance") {
      if (tapDances === m.tapDances) tapDances = [...m.tapDances];
      const { kind: _k, index, ...entry } = c;
      tapDances[index] = entry;
    } else {
      if (combos === m.combos) combos = [...m.combos];
      combos[c.index] = { index: c.index, keys: c.keys, output: c.output };
    }
  }
  return { ...m, layers, tapDances, combos };
}

export interface KeymapEditor {
  model: KeymapModel;
  /** What's being written right now ("Saving…", "Undoing…"), or null. */
  busy: string | null;
  /** Applies `changes` as one undoable step. Rejects with the daemon's words when it fails. */
  apply: (changes: KeymapChange[], label?: string) => Promise<KeymapResult>;
  undo: (opts?: StepOptions) => Promise<KeymapResult>;
  redo: (opts?: StepOptions) => Promise<KeymapResult>;
  reload: () => Promise<void>;
}

export function useKeymap(connected: boolean | null, onExternal?: (change: ExternalChange) => void): KeymapEditor {
  const [model, setModel] = useState<KeymapModel>(EMPTY);
  const [busy, setBusy] = useState<string | null>(null);
  const revision = useRef<number | null>(null);
  const loadSeq = useRef(0);
  const inFlight = useRef(0);
  const deferred = useRef<Array<{ ev: KeymapEvent; announce: boolean }>>([]);
  const external = useRef(onExternal);
  external.current = onExternal;

  const reload = useCallback(async () => {
    const seq = ++loadSeq.current;
    setModel((m) => ({ ...m, status: m.status === "ready" ? "ready" : "loading", error: undefined }));
    try {
      const snap = await keymapApi.get();
      if (seq !== loadSeq.current) return;
      revision.current = snap.revision;
      setModel(fromSnapshot(snap));
    } catch (e) {
      if (seq !== loadSeq.current) return;
      revision.current = null;
      setModel({ ...EMPTY, status: "error", error: errorText(e) });
    }
  }, []);

  useEffect(() => {
    if (connected) void reload();
    else if (connected === false) {
      loadSeq.current++;
      revision.current = null;
      setModel({ ...EMPTY, status: "offline" });
    }
  }, [connected, reload]);

  const absorb = useCallback(
    (ev: KeymapEvent, announce: boolean) => {
      const known = revision.current;
      // Before the first read, the read itself is the newest truth.
      if (known == null || ev.revision <= known) return;
      revision.current = ev.revision;
      const values = ev.last?.changes;
      if (values && ev.revision === known + 1) {
        setModel((m) => ({ ...withValues(m, values), history: ev.history, revision: ev.revision }));
      } else {
        setModel((m) => ({ ...m, history: ev.history }));
        void reload();
      }
      if (announce && ev.last) {
        const entry = ev.last.op === "undo" ? ev.history.redo : ev.history.undo;
        external.current?.({ op: ev.last.op, entry: entry?.id === ev.last.entry_id ? entry : null });
      }
    },
    [reload],
  );

  const receive = useCallback(
    (payload: unknown, announce: boolean) => {
      const ev = payload as KeymapEvent | null;
      if (!ev || typeof ev.revision !== "number" || !ev.history) return;
      // Our own result arrives over HTTP; decide about this one once it's in.
      if (inFlight.current > 0) deferred.current.push({ ev, announce });
      else absorb(ev, announce);
    },
    [absorb],
  );

  useEffect(() => {
    let active = true;
    let resume: (() => void) | undefined;
    let timer: number | undefined;
    const delay = (ms: number) =>
      new Promise<void>((resolve) => {
        resume = resolve;
        timer = window.setTimeout(resolve, ms);
      });
    const retained = async (announce: boolean) => {
      const { messages } = await v2Client.getBusRetained(KEYMAP_TOPIC);
      const m = messages.find((x) => x.topic === KEYMAP_TOPIC);
      if (m && active) receive(m.payload, announce);
      return m?.seq ?? 0;
    };
    const subscribe = async () => {
      let cursor = 0;
      let bootstrap = true;
      while (active) {
        try {
          if (bootstrap) {
            cursor = await retained(false);
            bootstrap = false;
          }
          const { events, latest_seq } = await v2Client.pollBusEvents(KEYMAP_TOPIC, cursor, 4000);
          if (!active) return;
          if (latest_seq < cursor) {
            bootstrap = true; // the daemon restarted; its bus counts from zero again
            continue;
          }
          const mine = events.filter((e) => e.topic === KEYMAP_TOPIC);
          for (const e of mine) receive(e.payload, true);
          if (mine.length > 0) {
            cursor = mine[mine.length - 1].seq;
          } else {
            // A busy bus can drop events before we see them; the retained one has the latest.
            cursor = Math.max(latest_seq, await retained(true));
            if (active) await delay(50);
          }
        } catch {
          if (!active) return;
          bootstrap = true;
          await delay(500);
        }
      }
    };
    void subscribe();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
      resume?.();
    };
  }, [receive]);

  const run = useCallback(
    async (what: string, call: () => Promise<KeymapResult>): Promise<KeymapResult> => {
      inFlight.current++;
      setBusy(what);
      try {
        const res = await call();
        const known = revision.current;
        if (known != null && res.revision === known + 1) {
          revision.current = res.revision;
          setModel((m) => ({ ...withValues(m, res.changes), history: res.history, revision: res.revision }));
        } else if (known != null && res.revision === known) {
          setModel((m) => ({ ...m, history: res.history }));
        } else {
          void reload(); // something else changed in between too
        }
        return res;
      } catch (e) {
        // Part of the operation may have reached the keyboard; show what it holds. Its own bus
        // event isn't someone else's change, so nothing is taken from the bus until then.
        revision.current = null;
        deferred.current = [];
        void reload();
        throw e;
      } finally {
        inFlight.current--;
        if (inFlight.current === 0) {
          setBusy(null);
          const waiting = deferred.current;
          deferred.current = [];
          for (const { ev, announce } of waiting) absorb(ev, announce);
        }
      }
    },
    [absorb, reload],
  );

  const apply = useCallback(
    (changes: KeymapChange[], label?: string) => run("Saving to the keyboard…", () => keymapApi.edit(changes, label)),
    [run],
  );
  const undo = useCallback((opts?: StepOptions) => run("Undoing…", () => keymapApi.undo(opts)), [run]);
  const redo = useCallback((opts?: StepOptions) => run("Redoing…", () => keymapApi.redo(opts)), [run]);

  return { model, busy, apply, undo, redo, reload };
}
