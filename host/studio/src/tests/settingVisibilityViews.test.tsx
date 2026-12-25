import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostIdentity, ProfileEntry, V2ModuleRecord } from "../api/v2Client";
import { ProfilesView } from "../components/ProfilesView";
import { inheritedLayers, inheritedOverride } from "../components/settings/profileInheritance";
import { TopBarDockTab } from "../components/TopBarDockTab";
import { renderWithNotifications } from "./renderWithNotifications";

const host: HostIdentity = { host_id: "MAC-1", host_name: "Desk", os: "macos" };

function profile(id: string, patch: Partial<ProfileEntry> = {}): ProfileEntry {
  return {
    id,
    name: id,
    parent: "default",
    enabled: true,
    match_apps: [],
    match_hosts: [],
    match_os: [],
    tags: [],
    module_overrides: {},
    ...patch,
  };
}

const clockOverride = (config: Record<string, unknown>) => ({ module_overrides: { "widget-clock": config } });

function clock(config: Record<string, unknown>): V2ModuleRecord {
  return {
    id: "widget-clock",
    manifest: {
      id: "widget-clock",
      name: "Clock Widget",
      version: "2.1.0",
      description: "Clock",
      author: "Test",
      category: "widget",
      stages: ["tile"],
      host_requirement: "optional",
      slot_capable: true,
      stackable: true,
      entrypoints: {},
      channels: { subscribes: [], publishes: [] },
      settings: [
        {
          key: "style",
          label: "Clock Style",
          kind: "select",
          default: "digital",
          options: ["digital", "analog"],
          option_labels: { digital: "Digital", analog: "Analog" },
        },
        {
          key: "use_24h",
          label: "24-Hour Clock",
          kind: "boolean",
          default: false,
          visible_when: { key: "style", values: ["digital"] },
        },
      ],
    },
    tier: "bundled",
    path: "/modules/widget-clock",
    healthy: true,
    state: { enabled: true, slot: 0, config },
  };
}

let modules: V2ModuleRecord[] = [];
let profiles: ProfileEntry[] = [];
let saved: unknown[] = [];

beforeEach(() => {
  saved = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        saved.push(JSON.parse(String(init.body)));
        return Response.json({ ok: true });
      }
      if (url === "/v2/modules") return Response.json({ modules });
      if (url === "/v2/profiles") return Response.json({ profiles, manual_profile_id: null, active: null, host });
      return Response.json({ error: "Not available in this test" }, { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function showTopBar(config: Record<string, unknown>) {
  modules = [clock(config)];
  await act(async () => {
    renderWithNotifications(<TopBarDockTab />);
  });
}

async function showProfile(id: string, config: Record<string, unknown>) {
  await act(async () => {
    renderWithNotifications(<ProfilesView modules={[clock(config)]} initialSelectedId={id} />);
  });
}

it("offers the select in the Top Bar tab and hides the setting that doesn't apply", async () => {
  await showTopBar({ style: "digital" });
  expect(screen.getByLabelText("24-Hour Clock")).toBeTruthy();
  await act(async () => {
    fireEvent.change(screen.getByLabelText("Clock Style"), { target: { value: "analog" } });
  });
  expect(saved).toContainEqual({ config: { style: "analog" } });
  expect(screen.queryByLabelText("24-Hour Clock")).toBeNull();
});

it("keeps an overridden setting visible in a profile so it can be reset", async () => {
  profiles = [profile("default"), profile("work", clockOverride({ style: "analog", use_24h: true }))];
  await showProfile("work", {});
  expect(screen.getByText("24-Hour Clock")).toBeTruthy();
});

it("hides a setting in a profile when the style it overrides doesn't use it", async () => {
  profiles = [profile("default"), profile("work", clockOverride({ style: "analog" }))];
  await showProfile("work", {});
  expect(screen.getByText("Clock Style")).toBeTruthy();
  expect(screen.queryByText("24-Hour Clock")).toBeNull();
});

it("uses the parent profile's value to decide what a profile shows", async () => {
  profiles = [
    profile("default"),
    profile("editor", clockOverride({ style: "digital" })),
    profile("debugging", { parent: "editor" }),
  ];
  await showProfile("debugging", { style: "analog" });
  expect(screen.getByText("24-Hour Clock")).toBeTruthy();
});

it("layers a profile on its app parents, computer, OS and default, like the daemon", () => {
  const all = [
    profile("default", clockOverride({ use_24h: true, style: "a" })),
    profile("macos", { match_os: ["macos"], ...clockOverride({ style: "b" }) }),
    profile("windows", { match_os: ["windows"], ...clockOverride({ style: "x" }) }),
    profile("desk", { match_hosts: ["mac-1"], match_os: ["macos"], ...clockOverride({ style: "c" }) }),
    profile("editor", { match_apps: ["code"] }),
    profile("debugging", { parent: "editor", match_apps: ["code"] }),
  ];
  const byId = (id: string) => all.find((p) => p.id === id) as ProfileEntry;
  const ids = (id: string) => inheritedLayers(all, byId(id), host).map((p) => p.id);
  expect(ids("debugging")).toEqual(["editor", "desk", "macos", "default"]);
  expect(ids("desk")).toEqual(["macos", "default"]);
  expect(ids("macos")).toEqual(["default"]);
  expect(ids("default")).toEqual([]);
  expect(inheritedOverride(all, byId("debugging"), host, "widget-clock", "style")).toBe("c");
  expect(inheritedOverride(all, byId("debugging"), host, "widget-clock", "use_24h")).toBe(true);
  expect(inheritedOverride(all, byId("default"), host, "widget-clock", "style")).toBeUndefined();
});

it("stops when profile parents form a loop", () => {
  const all = [profile("a", { parent: "b" }), profile("b", { parent: "a" })];
  expect(inheritedLayers(all, all[0], host).map((p) => p.id)).toEqual(["b"]);
});
