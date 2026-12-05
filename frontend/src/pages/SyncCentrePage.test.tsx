import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { getMockDatabase, sqliteStorage } from "../lib/db/sqliteStorage";
import { SyncCentrePage } from "./SyncCentrePage";
import { uncertainSavesStore } from "../lib/data/uncertainSavesStore";

const runtimeWith = (syncNow: () => Promise<unknown>) =>
  ({ triggers: { syncNow } }) as unknown as Parameters<typeof SyncCentrePage>[0]["runtime"];

describe("Sync centre (ONL-006 / T5.1)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    window.localStorage.clear();
    uncertainSavesStore.clear();
  });

  it("lists what the store server has sent down and how old each cursor is", async () => {
    await sqliteStorage.insertRecord("sync_cursors", "9:product", {
      store_id: "9",
      entity_type: "product",
      seq: 41,
      epoch: 2,
      updated_at: Date.now() - 120_000,
    });

    render(<SyncCentrePage storeId="9" runtime={runtimeWith(async () => {})} />);

    expect(await screen.findByText("41")).toBeTruthy();
    expect(screen.getByText("2m ago")).toBeTruthy();
  });

  it("says the till owes the server nothing, because it files nothing itself", async () => {
    render(<SyncCentrePage storeId="9" runtime={runtimeWith(async () => {})} />);

    expect(await screen.findByText(/this counter sends no documents/i)).toBeTruthy();
    expect(screen.queryByText(/waiting to send/i)).toBeNull();
    expect(screen.queryByText(/owed to the store server/i)).toBeNull();
  });

  it("Sync now runs the coalesced pipeline and refreshes the cursor table", async () => {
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
    await screen.findByText(/sync centre/i);

    fireEvent.click(screen.getByRole("button", { name: /sync now/i }));

    await waitFor(() => expect(syncNow).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("7")).toBeTruthy();
  });

  it("falls back to the caller's run when no runtime is mounted", async () => {
    const fallback = vi.fn(async () => undefined);
    render(<SyncCentrePage storeId="9" runtime={null} onSyncFallback={fallback} />);

    fireEvent.click(screen.getByRole("button", { name: /sync now/i }));

    await waitFor(() => expect(fallback).toHaveBeenCalledTimes(1));
  });

  it("shows a save the server never confirmed, with the retry that sends the same key", async () => {
    const command = { key: "inv_edit_77", kind: "invoice.revise" as const, payload: { id: "77" } };
    uncertainSavesStore.record(command, {
      status: "needs_attention",
      reason: "No answer from the store server. Do not save it again — retry it from Failed saves.",
    });

    render(<SyncCentrePage storeId="9" runtime={runtimeWith(async () => {})} />);

    expect(await screen.findByText("invoice.revise")).toBeTruthy();
    expect(screen.getByRole("button", { name: /retry/i })).toBeTruthy();
  });
});
