import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { MockThirdParty, mockServices, refusal } from "./mockDaemon";
import { memory, upToDateKeyboard, V2Fake } from "./v2Fake";

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  new V2Fake().install();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function asking(...apps: string[]) {
  const thirdParty = new MockThirdParty();
  thirdParty.regs.pending = apps.map((app) => ({ id: `id-${app}`, app, requestedAt: 0 }));
  return thirdParty;
}

function renderApp(thirdParty: MockThirdParty, page: string | null = null) {
  const client = thirdParty.client();
  const services = mockServices(upToDateKeyboard(), {
    thirdParty: client,
    navigation: { initialPage: async () => page, subscribe: () => () => {} },
  });
  render(<App services={services} updateOptions={{ pollMs: 5, memory: memory() }} />);
  return client;
}

const list = (name: string) => within(screen.getByRole("region", { name }));
const app = (listName: string, name: string) => within(list(listName).getByRole("listitem", { name }));

it("shows an app's request on any page, and leads to where it can be allowed", async () => {
  const client = renderApp(asking("Editor Plugin"));
  const notice = within(await screen.findByRole("region", { name: "Editor Plugin asks to use your keyboard" }));
  fireEvent.click(notice.getByRole("button", { name: "Review" }));

  expect(screen.getByRole("button", { name: "Apps (1 waiting)" }).getAttribute("aria-current")).toBe("page");
  expect(screen.queryByRole("region", { name: "Editor Plugin asks to use your keyboard" })).toBeNull();
  fireEvent.click(app("Waiting for your answer", "Editor Plugin").getByRole("button", { name: "Allow" }));

  await waitFor(() => expect(app("Allowed", "Editor Plugin")).toBeTruthy());
  expect(client.decide).toHaveBeenCalledWith("id-Editor Plugin", "approve");
  expect(list("Waiting for your answer").getByText("No app is asking for access.")).toBeTruthy();
});

it("takes the notice down when the app no longer waits", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const thirdParty = asking("Editor Plugin");
  renderApp(thirdParty);
  await screen.findByRole("region", { name: "Editor Plugin asks to use your keyboard" });
  thirdParty.regs.pending = [];
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.queryByRole("region", { name: "Editor Plugin asks to use your keyboard" })).toBeNull();
});

it("denies an app and lets it ask again", async () => {
  const client = renderApp(asking("Editor Plugin"), "apps");
  await waitFor(() => screen.getByRole("region", { name: "Waiting for your answer" }));
  fireEvent.click(app("Waiting for your answer", "Editor Plugin").getByRole("button", { name: "Deny" }));
  await waitFor(() => expect(app("Denied", "Editor Plugin")).toBeTruthy());
  expect(client.decide).toHaveBeenCalledWith("id-Editor Plugin", "deny");

  await waitFor(() =>
    expect(
      (app("Denied", "Editor Plugin").getByRole("button", { name: "Let it ask again" }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  fireEvent.click(app("Denied", "Editor Plugin").getByRole("button", { name: "Let it ask again" }));
  await waitFor(() => expect(list("Denied").queryByRole("listitem", { name: "Editor Plugin" })).toBeNull());
});

it("removes an app's access and says that it can ask again", async () => {
  const client = renderApp(asking(), "apps");
  await waitFor(() => screen.getByRole("region", { name: "Allowed" }));
  fireEvent.click(app("Allowed", "Status Helper").getByRole("button", { name: "Remove access" }));
  await waitFor(() => expect(list("Allowed").getByText("No app has access.")).toBeTruthy());
  expect(client.revoke).toHaveBeenCalledWith("Status Helper", false);
  expect(screen.getByText("Status Helper no longer has access")).toBeTruthy();
});

it("changes what apps may do, and keeps the setting when the daemon refuses", async () => {
  const thirdParty = asking();
  const client = renderApp(thirdParty, "apps");
  const box = (name: RegExp) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
  await waitFor(() => box(/Switch profiles/));
  fireEvent.click(box(/Switch profiles/));
  await waitFor(() => expect(box(/Switch profiles/).checked).toBe(false));
  expect(client.putSettings).toHaveBeenCalledWith({ profileChange: false });

  await waitFor(() => expect(box(/Let apps use your keyboard/).disabled).toBe(false));
  fireEvent.click(box(/Let apps use your keyboard/));
  await waitFor(() => expect(box(/Import settings/).closest("fieldset")?.disabled).toBe(true));

  vi.mocked(client.putSettings).mockRejectedValueOnce(refusal("invalid", "disk full", 500));
  await waitFor(() => expect(box(/Let apps use your keyboard/).disabled).toBe(false));
  fireEvent.click(box(/Let apps use your keyboard/));
  expect(await screen.findByText("disk full")).toBeTruthy();
  expect(box(/Let apps use your keyboard/).checked).toBe(false);
});
