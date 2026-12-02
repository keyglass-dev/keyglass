import { expect, it } from "vitest";
import type { ModuleCategory, V2ModuleRecord } from "../api/v2Client";
import { moduleLabel, sidebarModules } from "../components/moduleNav";

function mod(
  id: string,
  name: string,
  category: ModuleCategory,
  ui?: V2ModuleRecord["manifest"]["ui"],
): V2ModuleRecord {
  return {
    id,
    manifest: {
      id,
      name,
      version: "1.0.0",
      description: "",
      author: "Someone",
      category,
      stages: [],
      host_requirement: "none",
      slot_capable: false,
      stackable: false,
      entrypoints: {},
      channels: { subscribes: [], publishes: [] },
      settings: [],
      ui,
    },
    tier: "installed",
    path: `/modules/${id}`,
    healthy: true,
    state: { enabled: true, config: {} },
  };
}

it("lists a third-party module by its manifest, alongside first-party ones; key-face modules live on core pages", () => {
  const thirdParty = mod("acme-printer", "Acme Printer Status", "widget", { top_tab_label: "Printer" });
  const listed = sidebarModules([
    mod("widget-clock", "Clock Widget", "widget"),
    thirdParty,
    mod("bg-media", "Media Background", "background"),
    mod("keys-keymap", "Base Keymap Legends", "effect"),
    mod("keys-renderer", "Key Legends & Icons Renderer", "effect"),
    mod("keys-custom", "Custom Key Faces", "effect"),
    mod("keys-shortcuts", "App & OS Shortcuts", "effect"),
    { ...mod("acme-off", "Disabled", "widget"), state: { enabled: false, config: {} } },
  ]);
  expect(listed.map(moduleLabel)).toEqual(["Media Background", "Clock Widget", "Printer"]);
});
