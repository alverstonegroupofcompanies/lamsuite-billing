import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { SyncStatusStore } from "../../lib/sync/syncStatusStore";
import { SyncStatusBadge } from "./SyncStatusBadge";

describe("Sync status badge (SYNC-110 / T6.3)", () => {
  it("shows the unsent count instead of claiming Synced", () => {
    const store = new SyncStatusStore();
    store.queue(3, false);
    render(<SyncStatusBadge store={store} />);

    expect(screen.getByText("Waiting to send")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.queryByText("Synced")).toBeNull();
  });

  it("is Out of date when a run failed, with the reason in the tooltip", () => {
    const store = new SyncStatusStore();
    store.pulled(["product"]);
    store.failed("push", "HTTP 500");

    render(<SyncStatusBadge store={store} />);

    expect(screen.getByText("Out of date")).toBeTruthy();
    expect(screen.queryByText("Synced")).toBeNull();
    expect((screen.getByRole("button") as HTMLButtonElement).title).toContain("push: HTTP 500");
  });

  it("is Out of date when nothing has been pulled past the freshness window", () => {
    const store = new SyncStatusStore({ staleAfterMs: 1_000 });
    store.pulled(["product"], Date.now() - 60_000);

    render(<SyncStatusBadge store={store} />);

    expect(screen.getByText("Out of date")).toBeTruthy();
  });

  it("offline wins over everything and does not fire a sync on click", () => {
    const onSync = vi.fn();
    const store = new SyncStatusStore();
    store.pulled(["product"]);
    store.queue(2, false);
    store.network(false);

    render(<SyncStatusBadge store={store} onSync={onSync} />);
    expect(screen.getByText("Offline")).toBeTruthy();

    fireEvent.click(screen.getByRole("button"));
    expect(onSync).not.toHaveBeenCalled();
  });

  it("only says Synced once fresh, idle and empty, and click asks for a run", () => {
    const onSync = vi.fn();
    const store = new SyncStatusStore();

    render(<SyncStatusBadge store={store} onSync={onSync} />);
    expect(screen.getByText("Out of date")).toBeTruthy();

    act(() => store.pulled(["product", "party"]));
    expect(screen.getByText("Synced")).toBeTruthy();

    fireEvent.click(screen.getByRole("button"));
    expect(onSync).toHaveBeenCalledTimes(1);
  });
});