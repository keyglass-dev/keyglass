import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NotificationProvider, useNotify } from "../components/Notifications";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Controls({ retry }: { retry: () => void }) {
  const notify = useNotify();
  return (
    <button
      type="button"
      onClick={() => {
        notify({ kind: "success", title: "Changes saved" });
        notify({ kind: "info", title: "Update available" });
        notify({ kind: "warning", title: "Keyboard not connected" });
        notify({ kind: "error", title: "Couldn’t check for updates", action: { label: "Retry", run: retry } });
      }}
    >
      Send notices
    </button>
  );
}

it("stacks distinct notices, expires routine news, and leaves problems until acted on or dismissed", () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  render(
    <NotificationProvider>
      <Controls retry={retry} />
    </NotificationProvider>,
  );
  const send = screen.getByRole("button", { name: "Send notices" });
  fireEvent.click(send);
  fireEvent.click(send);
  const stack = within(screen.getByRole("region", { name: "Notifications" }));
  expect(stack.getAllByRole("status")).toHaveLength(2);
  expect(stack.getAllByRole("alert")).toHaveLength(2);
  act(() => vi.advanceTimersByTime(10000));
  expect(stack.queryAllByRole("status")).toHaveLength(0);
  expect(stack.getAllByRole("alert")).toHaveLength(2);
  fireEvent.click(stack.getByRole("button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledOnce();
  fireEvent.click(stack.getByRole("button", { name: "Dismiss: Keyboard not connected" }));
  expect(stack.queryAllByRole("alert")).toHaveLength(0);
});
