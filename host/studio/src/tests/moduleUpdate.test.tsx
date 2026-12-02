import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ModuleView } from "../components/ModuleView";
import { renderWithNotifications as render } from "./renderWithNotifications";
import { installedModule, moduleUpdate, V2Fake } from "./v2Fake";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(update: ReturnType<typeof moduleUpdate>, diff: V2Fake["previews"][string]) {
  const fake = new V2Fake();
  const mod = installedModule(update.id, update.name);
  fake.modules = [mod];
  fake.moduleUpdates = [update];
  fake.previews[update.source] = diff;
  fake.install();
  const onUpdated = vi.fn(async () => {});
  render(<ModuleView mod={mod} keys={[]} onUpdated={onUpdated} onOpenKeymap={() => {}} />);
  return { fake, onUpdated };
}

it("an update that adds a program to run shows its review on the module's page, and installs what was reviewed once approved", async () => {
  const { fake, onUpdated } = setup(moduleUpdate("game-doom", "DOOM", "1.1.0"), {
    executable_or_host_changed: true,
    channels_added: [],
  });

  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  const review = await screen.findByRole("region", { name: "Review Update" });
  expect(review.textContent).toContain("game-doom v1.1.0");
  expect(fake.installBodies).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "Approve & Update" }));
  await waitFor(() => expect(fake.installBodies).toHaveLength(1));
  expect(fake.installBodies[0]).toMatchObject({
    source: "game-doom",
    accept_disclosure: true,
    inspect_token: "token-game-doom",
  });
  expect(await screen.findByText("Updated DOOM to v1.1.0")).toBeTruthy();
  expect(onUpdated).toHaveBeenCalled();
  expect(screen.queryByText(/requires_acceptance|"preview"/)).toBeNull();
});

it("an update that changes nothing the module may do installs straight away", async () => {
  const { fake } = setup(moduleUpdate("widget-clock", "Clock", "1.1.0"), {
    executable_or_host_changed: false,
    channels_added: [],
  });
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  await waitFor(() => expect(fake.installBodies).toHaveLength(1));
  expect(screen.queryByRole("region", { name: "Review Update" })).toBeNull();
});

it("a rebuild of the same version is described as one, not as v1.0.0 → v1.0.0", async () => {
  setup({ ...moduleUpdate("game-doom", "DOOM", "1.0.0") }, { executable_or_host_changed: false, channels_added: [] });
  expect(await screen.findByText("Updated build of v1.0.0 available")).toBeTruthy();
  expect(screen.queryByText(/v1\.0\.0 → v1\.0\.0/)).toBeNull();
});
