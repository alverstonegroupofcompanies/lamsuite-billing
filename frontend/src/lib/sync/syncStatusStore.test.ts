import { describe, it, expect, vi } from "vitest";
import { SyncStatusStore } from "./syncStatusStore";

describe("Sync status indicator (SYNC-110 / T6.3)", () => {
  it("stays out of date before the first pull", () => {
    const store = new SyncStatusStore();

    expect(store.snapshot(1_000).state).toBe("stale");
  });

  it("says synced only after a fresh pull with nothing waiting", () => {
    const store = new SyncStatusStore({ staleAfterMs: 120_000 });
    store.pulled(["product", "party"], 1_000);
    store.queue(0, false);

    expect(store.snapshot(30_000).state).toBe("synced");
  });

  it("never says synced while a bill is waiting to be sent", () => {
    const store = new SyncStatusStore({ staleAfterMs: 120_000 });
    store.pulled(["product"], 1_000);
    store.queue(2, false);

    const snapshot = store.snapshot(5_000);
    expect(snapshot.state).toBe("waiting");
    expect(snapshot.label).toBe("Waiting to send");
  });

  it("never says synced while the pipeline is running", () => {
    const store = new SyncStatusStore({ staleAfterMs: 120_000 });
    store.pulled(["product"], 1_000);
    store.queue(0, true);

    expect(store.snapshot(5_000).state).toBe("syncing");
  });

  it("turns stale when the last pull is older than the window", () => {
    const store = new SyncStatusStore({ staleAfterMs: 120_000 });
    store.pulled(["product"], 1_000);

    expect(store.snapshot(200_000).state).toBe("stale");
  });

  it("reports offline ahead of everything", () => {
    const store = new SyncStatusStore();
    store.pulled(["product"], 1_000);
    store.network(false);

    expect(store.snapshot(2_000).state).toBe("offline");
  });

  it("a failed phase blocks synced until the next successful pull", () => {
    const store = new SyncStatusStore({ staleAfterMs: 120_000 });
    store.pulled(["product"], 1_000);
    store.failed("push", "503 Service Unavailable", 2_000);

    const failed = store.snapshot(3_000);
    expect(failed.state).toBe("stale");
    expect(failed.lastError).toContain("503");

    store.pulled(["product"], 4_000);
    expect(store.snapshot(5_000).state).toBe("synced");
  });

  it("publishes snapshots to subscribers", () => {
    const store = new SyncStatusStore();
    const seen: string[] = [];
    const unsubscribe = store.subscribe((snapshot) => seen.push(snapshot.state));

    store.pulled(["product"], 1_000);
    store.queue(1, false);
    unsubscribe();
    store.queue(0, false);

    expect(seen.length).toBe(2);
    expect(seen.at(-1)).toBe("waiting");
  });
});