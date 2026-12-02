/** A fake of the daemon's v2 routes the Updates and sync tests use, and their sample data. */
import { vi } from "vitest";
import type { NoticeMemory } from "../api/updateCenter";
import type {
  KeyboardSetupOrigin,
  KeyboardSyncMeta,
  ModuleNeed,
  ModuleUpdateInfo,
  SetupModuleNeed,
  V2ModuleRecord,
} from "../api/v2Client";
import { MockDaemon } from "./mockDaemon";

/** The daemon's v2 routes Studio uses here, answered from plain state the test changes. */
export class V2Fake {
  private usbProtocol = "ofv2";
  get usb() {
    return this.usbProtocol;
  }
  set usb(protocol: string) {
    this.usbProtocol = protocol;
    this.publishSetup();
  }
  setupStreamAvailable = true;
  private setupSeq = 1;
  private setupWaiters = new Set<() => void>();
  syncCheckReads = 0;

  publishSetup() {
    this.setupSeq++;
    for (const ready of this.setupWaiters) ready();
    this.setupWaiters.clear();
  }

  private setupMessage() {
    return {
      topic: "host/keyboard/sync",
      seq: this.setupSeq,
      payload: {
        ...this.origin,
        connection: this.usb === "ofv2" ? "connected" : "disconnected",
        revision: this.setupSeq,
      },
    };
  }

  private async setupEvents(url: string) {
    const since = Number(new URLSearchParams(url.split("?")[1]).get("since_seq"));
    if (this.setupSeq <= since) {
      await new Promise<void>((resolve) => this.setupWaiters.add(resolve));
    }
    if (!this.setupStreamAvailable) throw new Error("Setup subscription disconnected");
    return Response.json({ events: [this.setupMessage()], latest_seq: this.setupSeq });
  }
  modules: V2ModuleRecord[] = [];
  /** What enabled modules wait for the person to allow, as `/v2/status` reports it. */
  moduleNeeds: ModuleNeed[] = [];
  /** The keyboard display's sleep and brightness settings. */
  displayPower = { brightness: 80, timeoutSec: 300, followHostDisplay: true };
  powerBodies: unknown[] = [];
  /** Bumped when the installed modules change, as the daemon does. */
  modulesRev = 1;
  moduleUpdates: ModuleUpdateInfo[] = [];
  origin: KeyboardSetupOrigin = { conflict: false, from_other_computer: false, local_host_id: "windows-pc" };
  /** What `POST /v2/modules/inspect` reports per source. */
  previews: Record<string, { executable_or_host_changed: boolean; channels_added: string[] } | null> = {};
  calls: string[] = [];
  keyboardNeeds: SetupModuleNeed[] = [];
  localNeeds: SetupModuleNeed[] = [];
  installBodies: unknown[] = [];
  adoptBodies: unknown[] = [];
  syncBodies: unknown[] = [];

  install() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (method !== "GET") this.calls.push(`${method} ${url}`);
        if (url.startsWith("/v2/bus/retained?") && url.includes("host%2Fkeyboard%2Fsync")) {
          if (!this.setupStreamAvailable) throw new Error("Setup subscription disconnected");
          return Response.json({ messages: [this.setupMessage()] });
        }
        if (url.startsWith("/v2/bus/events?") && url.includes("host%2Fkeyboard%2Fsync")) {
          return this.setupEvents(url);
        }
        switch (url) {
          case "/v2/status":
            return Response.json({
              pid: 1,
              modules_rev: this.modulesRev,
              usb_protocol: this.usb,
              module_needs: this.moduleNeeds,
            });
          case "/v2/modules":
            return Response.json({ modules: this.modules, modules_rev: this.modulesRev });
          case "/v2/display/prefs":
            return Response.json({ power: this.displayPower });
          case "/v2/display/parallax":
            return Response.json({ ok: true });
          case "/v2/display/power":
            this.powerBodies.push(body);
            this.displayPower = { ...this.displayPower, ...body };
            return Response.json({ ok: true });
          case "/v2/modules/updates":
            return Response.json({ updates: this.moduleUpdates, available_count: 0 });
          case "/v2/keyboard/sync-check":
            this.syncCheckReads++;
            return Response.json(this.origin);
          // Keeping this computer's or copying the keyboard's setup records the keyboard's as reconciled.
          case "/v2/keyboard/keep-local":
            this.origin = {
              ...this.origin,
              conflict: false,
              from_other_computer: false,
              reconciled: this.origin.remote,
            };
            this.publishSetup();
            return Response.json(this.origin);
          case "/v2/setup/check-modules":
            return Response.json({ missing_modules: this.localNeeds });
          case "/v2/keyboard/adopt":
            this.adoptBodies.push(body);
            if (!body.setup_id && this.keyboardNeeds.length)
              return Response.json(
                { ok: false, setup_id: "from-mac", missing_modules: this.keyboardNeeds },
                { status: 202 },
              );
            this.origin = {
              ...this.origin,
              conflict: false,
              from_other_computer: false,
              reconciled: this.origin.remote,
            };
            this.publishSetup();
            return Response.json({ ok: true, enabled_modules: 3, downloaded_media: [], warnings: [] });
          case "/v2/keyboard/sync": {
            this.syncBodies.push(body);
            const meta: KeyboardSyncMeta = {
              host_id: this.origin.local_host_id,
              host_name: "This PC",
              synced_at_ms: Date.now(),
              state_sha256: "local",
              setup_sha256: "local",
              enabled_modules: [],
            };
            this.origin = {
              ...this.origin,
              conflict: false,
              from_other_computer: false,
              remote: meta,
              reconciled: meta,
              in_sync: true,
            };
            this.publishSetup();
            return Response.json({
              ok: true,
              uploaded_files: ["/home/root/keyglass/v2/modules_state.json"],
              uploaded_bytes: 10,
              skipped_unchanged: 0,
              persisted_verified: true,
              runtime_applied: true,
            });
          }
          case "/v2/modules/inspect": {
            const diff = this.previews[body.source];
            return Response.json({
              inspect_token: `token-${body.source}`,
              preview: {
                disclosure: disclosure(body.source),
                update_diff: diff
                  ? {
                      module_id: body.source,
                      old_version: "1.0.0",
                      new_version: "1.1.0",
                      added_files: [],
                      removed_files: [],
                      modified_files: [],
                      channels_removed: [],
                      summary_lines: diff.executable_or_host_changed ? ["Now runs a program on this computer"] : [],
                      ...diff,
                    }
                  : null,
              },
            });
          }
          case "/v2/modules/install":
            this.installBodies.push(body);
            return Response.json({ installed: true, preview: { disclosure: disclosure(body.source) } });
        }
        return Response.json({ error: "Not available in this test" }, { status: 404 });
      }),
    );
  }
}

function disclosure(source: string) {
  return {
    module_id: source,
    name: source,
    version: "1.1.0",
    host_requirement: "none",
    runs_host_process: source.includes("host"),
    host_entrypoint: source.includes("host") ? "host/run" : null,
    has_native_binaries: false,
    has_lua_script: true,
    has_shaders: false,
    subscribes: [],
    publishes: [],
    total_bytes: 10,
    files: [],
    warnings: source.includes("network") ? ["Requests outbound host network access (HTTP/TCP)."] : [],
    summary_lines: [],
  };
}

export function installedModule(id: string, name: string, version = "1.0.0"): V2ModuleRecord {
  return {
    id,
    manifest: {
      id,
      name,
      version,
      description: "",
      author: "Test",
      category: "widget",
      stages: [],
      host_requirement: "none",
      slot_capable: false,
      stackable: true,
      entrypoints: {},
      channels: { subscribes: [], publishes: [] },
      settings: [],
    },
    tier: "installed",
    path: `/modules/${id}`,
    healthy: true,
    state: { enabled: false, config: {} },
  };
}

export function moduleUpdate(id: string, name: string, to: string): ModuleUpdateInfo {
  return {
    id,
    name,
    current_version: "1.0.0",
    available_version: to,
    has_update: true,
    source: id,
    list_name: "Official",
  };
}

export function memory(): NoticeMemory & { keys: string[] } {
  const m = {
    keys: [] as string[],
    told: () => new Set(m.keys),
    remember: (keys: string[]) => {
      m.keys = keys;
    },
  };
  return m;
}

export const upToDateKeyboard = () => {
  const d = new MockDaemon();
  for (const c of d.status.keyboard.components) {
    c.installed = "1.0.1";
    c.latest = "1.0.1";
    c.state = "upToDate";
  }
  d.status.keyboard.plan = null;
  d.status.host = { installed: "1.0.0", latest: "1.0.0", state: "upToDate", reason: null, notesUrl: null };
  return d;
};
