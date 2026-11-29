import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { getMockDatabase, sqliteStorage } from "../lib/db/sqliteStorage";
import { SyncCentrePage } from "./SyncCentrePage";
import type { SyncQueueItem } from "../lib/sync/syncQueueService";

function queueRow(partial: Partial<SyncQueueItem> & { id: string }): SyncQueueItem {
  return {
    entity_type: "invoice",
    entity_id: partial.id,
    action: "create",
    payload_json: "{}",
    status: "pending",
    retry_count: 0,
    created_at: 1,
    queue_id: partial.id,
    ...partial,
  } as SyncQueueItem;
}

const runtimeWith = (syncNow: () => Promise<unknown>) =>
  ({ triggers: { syncNow } }) as unknown as Parameters<typeof SyncCentrePage>[0]["runtime"];

describe("Sync centre (SYNC-111 / T6.4)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    window.localStorage.clear();
  });

  it("lists what is owed, why it failed, and how old each type's cursor is", async () => {
    await sqliteStorage.insertRecord(
      "sync_queue",
      "inv-1",
      queueRow({ id: "inv-1", status: "failed", last_error: "HTTP 422: party not found" }) as unknown as Record<string, unknown>
    );
    await sqliteStorage.insertRecord(
      "sync_queue",
      "inv-2",
      queueRow({ id: "inv-2", status: "pending" }) as unknown as Record<string, unknown>
    );
    await sqliteStorage.insertRecord("sync_cursors", "9:product", {
      store_id: "9",
      entity_type: "product",
      seq: 41,
      epoch: 2,
      updated_at: Date.now() - 120_000,
    });

    render(<SyncCentrePage storeId="9" runtime={runtimeWith(async () => {})} />);

    expect(await screen.findByText("HTTP 422: party not found")).toBeTruthy();
    expect(screen.getByText(/invoice · inv-1/)).toBeTruthy();
    expect(screen.getByText(/invoice · inv-2/)).toBeTruthy();
    expect(screen.getByText("41")).toBeTruthy();
    expect(screen.getByText("2m ago")).toBeTruthy();
  });

  it("Sync now runs the coalesced pipeline and refreshes the list", async () => {
    await sqliteStorage.insertRecord(
      "sync_queue",
      "inv-3",
      queueRow({ id: "inv-3", status: "pending" }) as unknown as Record<string, unknown>
    );
    const syncNow = vi.fn(async () => {
      await sqliteStorage.insertRecord("sync_cursors", "9:party", {
        store_id: "9",
        entity_type: "party",
        seq: 7,
        epoch: 1,
        updated_at: Date.now(),
      });
      return { trigger: "manual", failures: [] };
    });

    render(<SyncCentrePage storeId="9" runtime={runtimeWith(syncNow)} />);
    await screen.findByText(/invoice · inv-3/);

    fireEvent.click(screen.getByRole("button", { name: /sync now/i }));

    await waitFor(() => expect(syncNow).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("7")).toBeTruthy();
  });

  it("falls back to the queue drain when no runtime is mounted", async () => {
    const fallback = vi.fn(async () => undefined);
    render(<SyncCentrePage storeId="9" runtime={null} onSyncFallback={fallback} />);

    fireEvent.click(screen.getByRole("button", { name: /sync now/i }));

    await waitFor(() => expect(fallback).toHaveBeenCalledTimes(1));
  });

  it("shows conflicts that need a person and says so when nothing is owed", async () => {
    await sqliteStorage.insertRecord(
      "sync_queue",
      "p1",
      queueRow({
        id: "p1",
        entity_type: "product",
        entity_id: "Paracetamol 500mg",
        action: "update",
        status: "failed",
        conflict_state: "open",
      }) as unknown as Record<string, unknown>
    );
    await sqliteStorage.insertRecord("sync_conflicts", "p1", {
      queue_id: "p1",
      entity_type: "product",
      entity_id: "Paracetamol 500mg",
      server_version: 3,
      local_fields: JSON.stringify({ sel_rate: 80 }),
      server_fields: JSON.stringify({ sel_rate: 95 }),
      state: "open",
      created_at: 1,
    });

    render(<SyncCentrePage storeId="9" runtime={null} onSyncFallback={async () => undefined} />);

    expect(await screen.findByText("Changes needing a decision")).toBeTruthy();
    expect(screen.getAllByText(/Paracetamol 500mg/).length).toBeGreaterThan(0);
  });
});