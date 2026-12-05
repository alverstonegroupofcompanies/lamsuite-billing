import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ConnectionStore } from "../lib/data/connectionStore";
import { useServerActionsBlocked } from "../lib/data/useConnection";

/**
 * T3.3 — losing the server takes the server buttons away, not the keyboard.
 * The operator can keep building the bill; only "file it" waits for the link.
 */
function PosProbe({ store }: { store: ConnectionStore }) {
  const blocked = useServerActionsBlocked(store);

  return (
    <div>
      <input aria-label="Quantity" defaultValue="" />
      <button type="button">Add line</button>
      <button type="button" disabled={blocked}>
        Save bill
      </button>
    </div>
  );
}

describe("offline blocks only server actions", () => {
  it("keeps typing and local edits, and disables the save", async () => {
    const store = new ConnectionStore();
    store.report({ state: "offline", latencyMs: null, checkedAt: 1, error: "down" });

    render(<PosProbe store={store} />);

    const quantity = screen.getByLabelText("Quantity");
    await userEvent.type(quantity, "12");
    expect(quantity).toHaveValue("12");

    expect(screen.getByRole("button", { name: "Add line" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Save bill" })).toBeDisabled();
  });

  it("gives the save back as soon as the server answers", () => {
    const store = new ConnectionStore();
    store.report({ state: "offline", latencyMs: null, checkedAt: 1, error: "down" });

    render(<PosProbe store={store} />);
    expect(screen.getByRole("button", { name: "Save bill" })).toBeDisabled();

    act(() => store.connected(80));

    expect(screen.getByRole("button", { name: "Save bill" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Add line" })).toBeEnabled();
  });

  it("does not disable the save just because the server is slow", () => {
    const store = new ConnectionStore();
    store.report({ state: "slow", latencyMs: 2400, checkedAt: 1, error: null });

    render(<PosProbe store={store} />);

    expect(screen.getByRole("button", { name: "Save bill" })).toBeEnabled();
    expect(store.serverActionsBlocked()).toBe(false);
  });
});
