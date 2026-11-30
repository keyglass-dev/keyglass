import { vi } from "vitest";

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
  xfers: number[][] = [];

  constructor(opts: { layers?: number; tapDances?: number; settings?: Record<number, number> } = {}) {
    const layers = opts.layers ?? 16;
    this.keymap = Array.from({ length: layers }, (_, l) =>
      Array.from({ length: this.rows }, (_, r) =>
        Array.from({ length: this.cols }, (_, c) => (l === 0 ? 0x04 + ((r * this.cols + c) % 26) : 1)),
      ),
    );
    this.tapDances = Array.from({ length: opts.tapDances ?? 32 }, () => ({ ...EMPTY_TD }));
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
          out[1] = 32;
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

export interface FakeDaemonOptions {
  retained?: Record<string, unknown>;
  layerNames?: Record<string, string>;
  syncCheck?: unknown;
}

/** Stubs `fetch` with a daemon whose Vial passthrough reaches `keyboard`. */
export function stubDaemonWithKeyboard(keyboard: FakeVialKeyboard, opts: FakeDaemonOptions = {}) {
  const retained = opts.retained ?? {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, "http://studio.test");
      switch (u.pathname) {
        case "/v2/vial/status":
          return Response.json({ connected: true, product_name: "Flux", vendor_id: 1, product_id: 2 });
        case "/v2/vial/xfer": {
          const body = JSON.parse(String(init?.body)) as { data: number[] };
          return Response.json({ data: keyboard.xfer(body.data) });
        }
        case "/v2/bus/retained": {
          const topic = u.searchParams.get("pattern") ?? "";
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
          return Response.json({ modules: [], modules_rev: 1 });
        case "/v2/display/attachments":
          return Response.json({ bays: [], clear_rects: [], blocked_rects: [] });
        case "/v2/keyboard/sync-check":
          return Response.json(opts.syncCheck ?? { conflict: false, local_host_id: "h", remote: null });
      }
      return Response.json({});
    }),
  );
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
