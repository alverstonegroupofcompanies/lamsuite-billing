import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { CHECKING_TEXT, ConnectionIndicator } from "./ConnectionIndicator";
import { ConnectionStore } from "../lib/data/connectionStore";

/**
 * T2.4 / ONL-002 — the indicator may only say what was measured.
 *
 * The probe ladder, the banner and the blocked save buttons all read the same
 * store, so the chip in the header cannot afford to be optimistic: a till that
 * claims "Connected" before its first probe has answered is the till that lets
 * an operator type a bill it then cannot file.
 */

let store: ConnectionStore;

beforeEach(() => {
  store = new ConnectionStore();
});

function renderChip(): void {
  render(<ConnectionIndicator store={store} />);
}

describe("the connection chip", () => {
  it("admits it has not measured yet instead of claiming a connection", () => {
    renderChip();

    const chip = screen.getByTitle(/measuring the link/i);
    expect(chip.textContent).toContain(CHECKING_TEXT);
    expect(chip.textContent).not.toContain("Connected");
    expect(chip.getAttribute("data-latency-ms")).toBe("");
  });

  it("shows the latency of the probe that measured it", () => {
    store.connected(42, 1000);
    renderChip();

    const chip = screen.getByTitle(/answered in 42 ms/i);
    expect(chip.textContent).toContain("Connected");
    expect(chip.textContent).toContain("42 ms");
    expect(chip).toHaveAttribute("data-connection-tone", "online");
  });

  it("calls a slow answer slow, without saying the link is gone", () => {
    store.report({ state: "slow", latencyMs: 2400, checkedAt: 1, error: null });
    renderChip();

    const chip = screen.getByTitle(/answers, but slowly/i);
    expect(chip.textContent).toContain("Slow link");
    expect(chip.textContent).toContain("2400 ms");
    expect(chip.textContent).not.toContain("No connection");
    expect(chip).toHaveAttribute("data-connection-tone", "slow");
  });

  it("says there is no connection once a probe fails, and stops showing the old number", () => {
    store.connected(42, 1000);
    act(() => store.disconnected("The server could not be reached.", 2000));
    renderChip();

    const chip = screen.getByTitle(/no connection to the store server/i);
    expect(chip.textContent).toContain("No connection");
    expect(chip.textContent).not.toContain("42 ms");
    expect(chip).toHaveAttribute("data-connection-state", "offline");
    expect(chip).toHaveAttribute("data-connection-tone", "offline");
  });

  it("changes with the store, because the shell's probe is the only author", () => {
    store.connected(30, 1000);
    renderChip();
    expect(screen.getByTitle(/answered in 30 ms/i)).toBeInTheDocument();

    act(() => store.disconnected(null, 2000));
    expect(screen.getByTitle(/keeps retrying on its own/i).textContent).toContain("No connection");

    act(() => store.connected(65, 3000));
    expect(screen.getByTitle(/answered in 65 ms/i).textContent).toContain("Connected");
  });

  it("names the reason the probe failed", () => {
    store.report({
      state: "offline",
      latencyMs: null,
      checkedAt: 1,
      error: "The server did not answer within 8 seconds.",
    });
    renderChip();

    expect(screen.getByTitle(/did not answer within 8 seconds/i)).toBeInTheDocument();
  });
});
