import { vi } from "vitest";
import type {
  ComboEntry,
  KeymapChange,
  KeymapEntry,
  KeymapEvent,
  KeymapHistory,
  KeymapResult,
  KeymapStep,
} from "../api/keymapApi";
import type { V2ModuleRecord } from "../api/v2Client";

/** QMK settings the fake firmware serves: id -> width in bytes. */
const SETTING_WIDTHS: Record<number, number> = { 7: 2, 22: 1, 23: 1, 24: 1, 25: 2, 26: 1, 27: 2, 28: 1, 29: 1 };

export interface FakeTapDance {
  on_tap: number;
  on_hold: number;
  on_double_tap: number;
  on_tap_hold: number;
  tapping_term_ms: number;
}

const EMPTY_TD: FakeTapDance = { on_tap: 0, on_hold: 0, on_double_tap: 0, on_tap_hold: 0, tapping_term_ms: 0 };

/**
 * A Vial keyboard behind the daemon's `/v2/vial/xfer` passthrough, answering the VIA/Vial raw-HID
 * protocol the way Vial firmware does: keymap reads/writes, QMK Settings query/get/set and
 * tap-dance dynamic entries.
 */
export class FakeVialKeyboard {
  rows = 6;
  cols = 16;
  keymap: number[][][];
  settings = new Map<number, number>();
  tapDances: FakeTapDance[];
  /** Vial combos: up to 4 keys (0 = none) and the output. */
  combos: Array<{ keys: number[]; output: number }>;
  xfers: number[][] = [];

  constructor(opts: { layers?: number; tapDances?: number; settings?: Record<number, number> } = {}) {
    const layers = opts.layers ?? 16;
    this.keymap = Array.from({ length: layers }, (_, l) =>
      Array.from({ length: this.rows }, (_, r) =>
        Array.from({ length: this.cols }, (_, c) => (l === 0 ? 0x04 + ((r * this.cols + c) % 26) : 1)),
      ),
    );
    this.tapDances = Array.from({ length: opts.tapDances ?? 32 }, () => ({ ...EMPTY_TD }));
    this.combos = Array.from({ length: 32 }, () => ({ keys: [], output: 0 }));
    for (const [k, v] of Object.entries(
      opts.settings ?? { 7: 200, 22: 1, 23: 0, 24: 0, 25: 100, 26: 0, 27: 0, 28: 0, 29: 0 },
    )) {
      this.settings.set(Number(k), v);
    }
  }

  xfer(req: number[]): number[] {
    this.xfers.push(req);
    const out = new Array(32).fill(0);
    const layers = this.keymap.length;
    switch (req[0]) {
      case 0x04: {
        const kc = this.keymap[req[1]][req[2]][req[3]];
        out.splice(0, 6, ...req.slice(0, 4), kc >> 8, kc & 0xff);
        return out;
      }
      case 0x05:
        this.keymap[req[1]][req[2]][req[3]] = (req[4] << 8) | req[5];
        return req.slice();
      case 0x11:
        out[0] = 0x11;
        out[1] = layers;
        return out;
      case 0x12: {
        const off = (req[1] << 8) | req[2];
        const size = req[3];
        const flat: number[] = [];
        for (const l of this.keymap) for (const r of l) for (const kc of r) flat.push(kc >> 8, kc & 0xff);
        out.splice(0, 4, ...req.slice(0, 4));
        for (let i = 0; i < size; i++) out[4 + i] = flat[off + i] ?? 0;
        return out;
      }
      case 0xfe:
        return this.vial(req, out);
    }
    out[0] = 0xff;
    return out;
  }

  private vial(req: number[], out: number[]): number[] {
    const qsid = req[2] | (req[3] << 8);
    switch (req[1]) {
      case 0x09: {
        out.fill(0xff);
        const ids = [...this.settings.keys()].filter((id) => id > qsid).sort((a, b) => a - b);
        ids.slice(0, 16).forEach((id, i) => {
          out[i * 2] = id & 0xff;
          out[i * 2 + 1] = id >> 8;
        });
        return out;
      }
      case 0x0a: {
        const v = this.settings.get(qsid);
        if (v == null) {
          out[0] = 0xff;
          return out;
        }
        out[0] = 0;
        for (let i = 0; i < SETTING_WIDTHS[qsid]; i++) out[1 + i] = (v >> (8 * i)) & 0xff;
        return out;
      }
      case 0x0b: {
        if (!this.settings.has(qsid)) {
          out[0] = 0xff;
          return out;
        }
        let v = 0;
        for (let i = 0; i < SETTING_WIDTHS[qsid]; i++) v |= req[4 + i] << (8 * i);
        this.settings.set(qsid, v);
        out[0] = 0;
        return out;
      }
      case 0x0d: {
        const op = req[2];
        const idx = req[3];
        if (op === 0x00) {
          out[0] = this.tapDances.length;
          out[1] = this.combos.length;
          out[2] = 32;
          return out;
        }
        if (idx >= this.tapDances.length) {
          out[0] = 0xff;
          return out;
        }
        if (op === 0x01) {
          const td = this.tapDances[idx];
          const vals = [td.on_tap, td.on_hold, td.on_double_tap, td.on_tap_hold, td.tapping_term_ms];
          out[0] = 0;
          vals.forEach((v, i) => {
            out[1 + i * 2] = v & 0xff;
            out[2 + i * 2] = v >> 8;
          });
          return out;
        }
        if (op === 0x02) {
          const u16 = (i: number) => req[4 + i * 2] | (req[5 + i * 2] << 8);
          this.tapDances[idx] = {
            on_tap: u16(0),
            on_hold: u16(1),
            on_double_tap: u16(2),
            on_tap_hold: u16(3),
            tapping_term_ms: u16(4),
          };
          out[0] = 0;
          return out;
        }
        out[0] = 0xff;
        return out;
      }
    }
    out[0] = 0xff;
    return out;
  }
}

const KEYMAP_TOPIC = "host/keymap/edits";

/** Keymap-writing Vial packets, which the daemon refuses on its raw passthrough. */
function isRawKeymapWrite(req: number[]) {
  return (
    req[0] === 0x05 ||
    req[0] === 0x06 ||
    req[0] === 0x13 ||
    (req[0] === 0xfe && req[1] === 0x0d && [2, 4].includes(req[2]))
  );
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const same = (a: KeymapChange, b: KeymapChange) => JSON.stringify(a) === JSON.stringify(b);
const where = (c: KeymapChange) =>
  c.kind === "key"
    ? `Key L${c.layer} R${c.row} C${c.col}`
    : c.kind === "tap_dance"
      ? `Tap dance ${c.index}`
      : `Combo ${c.index}`;

/**
 * The daemon's keymap owner (`/v2/keymap*` and its `host/keymap/edits` topic) over the fake
 * keyboard, following the daemon's contract: read before, write, read back, record one step.
 */
export class FakeKeymapDaemon {
  revision = 0;
  private nextId = 0;
  private cursor = 0;
  entries: KeymapEntry[] = [];
  /** Bus sequence of the latest `host/keymap/edits` message. */
  seq = 0;
  event: KeymapEvent | null = null;
  private waiters = new Set<() => void>();
  /** Keymap writes that succeed before the next one fails like an unplugged cable; null never fails. */
  writesBeforeFailure: number | null = null;

  constructor(private readonly kb: FakeVialKeyboard) {}

  read(target: KeymapChange): KeymapChange {
    if (target.kind === "key") {
      return { ...target, keycode: this.kb.keymap[target.layer][target.row][target.col] };
    }
    if (target.kind === "tap_dance")
      return { kind: "tap_dance", index: target.index, ...this.kb.tapDances[target.index] };
    const c = this.kb.combos[target.index];
    return { kind: "combo", index: target.index, keys: [...c.keys], output: c.output };
  }

  private write(c: KeymapChange) {
    if (this.writesBeforeFailure != null && this.writesBeforeFailure-- <= 0) {
      this.writesBeforeFailure = null;
      throw new Refusal(502, `${where(c)}: Vial HID write failed: device unplugged`);
    }
    if (c.kind === "key") this.kb.keymap[c.layer][c.row][c.col] = c.keycode;
    else if (c.kind === "tap_dance") {
      const { kind: _k, index, ...td } = c;
      this.kb.tapDances[index] = td;
    } else this.kb.combos[c.index] = { keys: [...c.keys], output: c.output };
  }

  private validate(c: KeymapChange) {
    if (c.kind === "key" && c.layer >= this.kb.keymap.length) {
      throw new Refusal(400, `${where(c)}: the keyboard has ${this.kb.keymap.length} layers`);
    }
    if (c.kind === "combo" && !(c.keys.length === 0 && c.output === 0)) {
      if (c.keys.length < 2) throw new Refusal(400, `${where(c)}: press at least 2 keys together`);
      if (c.output === 0) throw new Refusal(400, `${where(c)}: choose what the combo does`);
    }
  }

  private summary(e: KeymapEntry | undefined) {
    return e ? { ...e, changes: e.changes.slice(0, 50) } : null;
  }

  history(): KeymapHistory {
    return {
      revision: this.revision,
      can_undo: this.cursor > 0,
      can_redo: this.cursor < this.entries.length,
      undo: this.summary(this.entries[this.cursor - 1]),
      redo: this.summary(this.entries[this.cursor]),
      undo_depth: this.cursor,
      redo_depth: this.entries.length - this.cursor,
      max_entries: 100,
    };
  }

  private commit(op: "edit" | "undo" | "redo", entryId: number, values: KeymapChange[]) {
    this.revision++;
    this.seq++;
    this.event = {
      revision: this.revision,
      history: this.history(),
      last: { op, entry_id: entryId, changes: values, change_count: values.length },
    };
    for (const wake of this.waiters) wake();
    this.waiters.clear();
  }

  edit(body: { changes: KeymapChange[]; label?: string; source?: string }): KeymapResult {
    for (const c of body.changes) this.validate(c);
    const steps: KeymapStep[] = [];
    let failure: Refusal | null = null;
    for (const after of body.changes) {
      const before = this.read(after);
      if (same(before, after)) continue;
      try {
        this.write(after);
      } catch (e) {
        failure = e as Refusal;
        break;
      }
      steps.push({ before, after: this.read(after) });
    }
    let entry: KeymapEntry | null = null;
    if (steps.length > 0) {
      entry = {
        id: ++this.nextId,
        label: body.label ?? null,
        source: body.source ?? "api",
        at_ms: Date.now(),
        change_count: steps.length,
        changes: steps,
      };
      this.entries = [...this.entries.slice(0, this.cursor), entry];
      this.cursor = this.entries.length;
      this.commit(
        "edit",
        entry.id,
        steps.map((s) => s.after),
      );
    }
    if (failure) {
      throw new Refusal(502, `Made ${steps.length} of ${body.changes.length} changes; ${failure.message}`);
    }
    return { ok: true, revision: this.revision, entry, changes: steps.map((s) => s.after), history: this.history() };
  }

  step(op: "undo" | "redo", body: { expect?: number; force?: boolean }): KeymapResult {
    const entry = op === "undo" ? this.entries[this.cursor - 1] : this.entries[this.cursor];
    if (!entry) throw new Refusal(409, `Nothing to ${op}`);
    if (body.expect != null && body.expect !== entry.id) {
      throw new Refusal(409, `That change is no longer the latest to ${op}; ${entry.label ?? "another change"} is`);
    }
    const pairs =
      op === "undo"
        ? [...entry.changes].reverse().map((s) => [s.after, s.before] as const)
        : entry.changes.map((s) => [s.before, s.after] as const);
    for (const [left, wanted] of pairs) {
      const now = this.read(wanted);
      if (!same(now, wanted) && !same(now, left) && !body.force) {
        throw new Refusal(409, `${where(wanted)} changed since, outside this history; ${op} would overwrite it.`);
      }
    }
    const values = pairs.map(([, wanted]) => {
      this.write(wanted);
      return this.read(wanted);
    });
    this.cursor += op === "undo" ? -1 : 1;
    this.commit(op, entry.id, values);
    return { ok: true, revision: this.revision, entry, changes: values, history: this.history() };
  }

  snapshot() {
    return {
      revision: this.revision,
      layer_count: this.kb.keymap.length,
      rows: 6,
      cols: 16,
      layers: this.kb.keymap.map((l) => l.map((r) => [...r])),
      tap_dances: this.kb.tapDances.map((td, index) => ({ index, ...td })),
      combos: this.kb.combos.map((c, index): ComboEntry => ({ index, keys: [...c.keys], output: c.output })),
      history: this.history(),
    };
  }

  async events(since: number) {
    if (this.seq <= since) {
      await new Promise<void>((resolve) => {
        this.waiters.add(resolve);
        setTimeout(resolve, 200);
      });
    }
    const events = this.event && this.seq > since ? [{ topic: KEYMAP_TOPIC, seq: this.seq, payload: this.event }] : [];
    return { events, latest_seq: this.seq };
  }

  /** Answers a `/v2/keymap*` request. */
  handle(path: string, body: unknown): Response {
    try {
      const b = (body ?? {}) as Record<string, unknown>;
      switch (path) {
        case "/v2/keymap":
          return Response.json(this.snapshot());
        case "/v2/keymap/edit":
          return Response.json(this.edit(b as { changes: KeymapChange[] }));
        case "/v2/keymap/undo":
          return Response.json(this.step("undo", b));
        case "/v2/keymap/redo":
          return Response.json(this.step("redo", b));
      }
      return Response.json({ error: "not found" }, { status: 404 });
    } catch (e) {
      const r = e as Refusal;
      return Response.json({ ok: false, error: r.message }, { status: r.status ?? 500 });
    }
  }
}

export interface FakeDaemonOptions {
  retained?: Record<string, unknown>;
  layerNames?: Record<string, string>;
  syncCheck?: unknown;
  /** Installed modules (`GET /v2/modules`); none by default. */
  modules?: V2ModuleRecord[];
}

/** Stubs `fetch` with a daemon whose keymap API and Vial passthrough reach `keyboard`. */
export function stubDaemonWithKeyboard(keyboard: FakeVialKeyboard, opts: FakeDaemonOptions = {}) {
  const retained = opts.retained ?? {};
  const keymap = new FakeKeymapDaemon(keyboard);
  // Module state changes (`PUT /v2/modules/<id>/state`) apply to the listed modules, as the daemon's do.
  let modules = opts.modules ?? [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, "http://studio.test");
      const moduleState = /^\/v2\/modules\/([^/]+)\/state$/.exec(u.pathname);
      if (moduleState && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { enabled?: boolean; config?: Record<string, unknown> };
        const id = decodeURIComponent(moduleState[1]);
        modules = modules.map((m) =>
          m.id === id
            ? {
                ...m,
                state: {
                  ...m.state,
                  enabled: body.enabled ?? m.state.enabled,
                  config: { ...m.state.config, ...body.config },
                },
              }
            : m,
        );
        return Response.json({ id, state: modules.find((m) => m.id === id)?.state });
      }
      if (
        u.pathname === "/v2/keymap" ||
        (u.pathname.startsWith("/v2/keymap/") && u.pathname !== "/v2/keymap/layer-names")
      ) {
        return keymap.handle(u.pathname, init?.body ? JSON.parse(String(init.body)) : undefined);
      }
      switch (u.pathname) {
        case "/v2/vial/status":
          return Response.json({ connected: true, product_name: "Flux", vendor_id: 1, product_id: 2 });
        case "/v2/vial/xfer": {
          const body = JSON.parse(String(init?.body)) as { data: number[] };
          if (isRawKeymapWrite(body.data)) {
            return Response.json({ error: "keymap changes go through POST /v2/keymap/edit" }, { status: 502 });
          }
          return Response.json({ data: keyboard.xfer(body.data) });
        }
        case "/v2/bus/events": {
          if (u.searchParams.get("pattern") === KEYMAP_TOPIC) {
            return Response.json(await keymap.events(Number(u.searchParams.get("since_seq"))));
          }
          return Response.json({ events: [], latest_seq: 0 });
        }
        case "/v2/bus/retained": {
          const topic = u.searchParams.get("pattern") ?? "";
          if (topic === KEYMAP_TOPIC) {
            return Response.json({
              messages: keymap.event ? [{ topic, seq: keymap.seq, payload: keymap.event }] : [],
            });
          }
          const payload = retained[topic];
          return Response.json({ messages: payload === undefined ? [] : [{ topic, payload }] });
        }
        case "/v2/profiles":
          return Response.json({
            profiles: [],
            manual_profile_id: null,
            active: {
              profile_id: "base",
              profile_name: "Base",
              chain: [],
              source: "auto",
              manual_override: false,
              tags: [],
              module_overrides: {},
            },
            host: { host_id: "h", host_name: "Mac", os: "macos" },
          });
        case "/v2/keymap/layer-names":
          return Response.json({ layer_names: opts.layerNames ?? {} });
        case "/v2/modules":
          return Response.json({ modules, modules_rev: 1 });
        case "/v2/display/attachments":
          return Response.json({ bays: [], clear_rects: [], blocked_rects: [] });
        case "/v2/keyboard/sync-check":
          return Response.json(opts.syncCheck ?? { conflict: false, local_host_id: "h", remote: null });
      }
      return Response.json({});
    }),
  );
  return keymap;
}

/** A 6x16 grid of keys, index = row * 16 + col. */
export const GRID_KEYS = Array.from({ length: 96 }, (_, i) => {
  const row = Math.floor(i / 16);
  const col = i % 16;
  return {
    index: i,
    row,
    col,
    center_x: col * 110 + 50,
    center_y: row * 110 + 200,
    rect: { x: col * 110, y: row * 110 + 150, w: 100, h: 100 },
  };
});
