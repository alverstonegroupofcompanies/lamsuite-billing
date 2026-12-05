import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ConnectionBanner } from "./ConnectionBanner";
import {
  ConnectionStore,
  OFFLINE_BANNER_TEXT,
  SLOW_BANNER_TEXT,
} from "../lib/data/connectionStore";

/**
 * T3.3 — the exact words, in a full-width bar, only when something is wrong.
 */
describe("connection banner", () => {
  it("says the exact offline copy when the server is gone", () => {
    const store = new ConnectionStore();
    store.report({ state: "offline", latencyMs: null, checkedAt: 1, error: "down" });

    render(<ConnectionBanner store={store} />);

    const banner = screen.getByRole("status");
    expect(banner.textContent?.trim()).toBe(OFFLINE_BANNER_TEXT);
    expect(banner).toHaveAttribute("data-connection-state", "offline");
  });

  it("tells a slow server apart from an absent one", () => {
    const store = new ConnectionStore();
    store.report({ state: "slow", latencyMs: 2400, checkedAt: 1, error: null });

    render(<ConnectionBanner store={store} />);

    const banner = screen.getByRole("status");
    expect(banner.textContent?.trim()).toBe(SLOW_BANNER_TEXT);
    expect(banner.textContent).not.toContain("No connection");
    expect(banner).toHaveAttribute("data-connection-state", "slow");
  });

  it("disappears the moment the server answers again", () => {
    const store = new ConnectionStore();
    store.report({ state: "offline", latencyMs: null, checkedAt: 1, error: "down" });

    const view = render(<ConnectionBanner store={store} />);
    expect(screen.getByRole("status")).toBeInTheDocument();

    act(() => store.connected(90));

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(view.container.innerHTML).toBe("");
  });
});
