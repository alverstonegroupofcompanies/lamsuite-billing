import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { getMockDatabase, sqliteStorage } from "../../lib/db/sqliteStorage";
import { SyncConflictStore } from "../../lib/sync/syncConflictStore";
import { ConflictResolverPanel } from "./ConflictResolverPanel";
import type { SyncQueueItem } from "../../lib/sync/syncQueueService";

function queueRow(partial: Partial<SyncQueueItem> & { id: string }): SyncQueueItem {
  return {
    entity_type: "product",
    entity_id: partial.id,
    action: "update",
    payload_json: "{}",
    status: "failed",
    retry_count: 0,
    created_at: 1,
    queue_id: partial.id,
    ...partial,
  } as SyncQueueItem;
}

describe("Conflict resolver panel (SYNC-108 / T5.5)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();

    await sqliteStorage.insertRecord("sync_queue", "p1", queueRow({
      id: "p1",
      conflict_state: "open",
    }) as unknown as Record<string, unknown>);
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
  });

  it("shows each field as the till and the server have it", async () => {
    render(<ConflictResolverPanel store={new SyncConflictStore()} pushNow={async () => {}} />);

    expect(await screen.findByText("Changes needing a decision")).toBeInTheDocument();
    expect(screen.getByText(/Paracetamol 500mg/)).toBeInTheDocument();
    expect(screen.getByText("sel_rate")).toBeInTheDocument();
    expect(screen.getByText("80")).toBeInTheDocument();
    expect(screen.getByText("95")).toBeInTheDocument();
    expect(screen.getByText("server version 3")).toBeInTheDocument();
  });

  it("keeps the till's values and clears the conflict once resolved", async () => {
    const pushNow = vi.fn().mockResolvedValue(undefined);
    render(<ConflictResolverPanel store={new SyncConflictStore()} pushNow={pushNow} />);

    fireEvent.click(await screen.findByText("Keep this till's values"));

    await waitFor(() => expect(screen.queryByText("Changes needing a decision")).toBeNull());
    const item = await sqliteStorage.findById<SyncQueueItem>("sync_queue", "p1");
    expect(item?.status).toBe("pending");
    expect(item?.base_version).toBe(3);
    expect(pushNow).toHaveBeenCalledTimes(1);
  });

  it("offers a restore for a row deleted on the server", async () => {
    await sqliteStorage.insertRecord("sync_queue", "gone", queueRow({
      id: "gone",
      conflict_state: "rejected",
      stranded_refused: true,
      server_response: { reason: "deleted_on_server" },
    }) as unknown as Record<string, unknown>);

    render(<ConflictResolverPanel store={new SyncConflictStore()} pushNow={async () => {}} />);

    expect(await screen.findByText(/deleted on the store server/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("Restore this record"));

    await waitFor(async () => {
      const item = await sqliteStorage.findById<SyncQueueItem>("sync_queue", "gone");
      expect(item?.status).toBe("pending");
      expect(item?.action).toBe("create");
    });
  });

  it("offers a merge for a barcode clash", async () => {
    await sqliteStorage.insertRecord("sync_queue", "twin", queueRow({
      id: "twin",
      conflict_state: "merge_offer",
    }) as unknown as Record<string, unknown>);
    await sqliteStorage.insertRecord("sync_conflicts", "twin", {
      queue_id: "twin",
      entity_type: "product",
      entity_id: "Crocin 500mg Tablet",
      server_version: null,
      local_fields: JSON.stringify({}),
      server_fields: JSON.stringify({ id: 7, external_id: "ext-bar-a", barcode: "8901234567890" }),
      state: "merge_offer",
      created_at: 2,
    });

    render(<ConflictResolverPanel store={new SyncConflictStore()} pushNow={async () => {}} />);

    expect(await screen.findByText(/same barcode|already has a product with this barcode/)).toBeInTheDocument();
    expect(screen.getByText("Merge into the server's product")).toBeInTheDocument();
  });

  it("renders nothing when there is nothing to decide", async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();

    const { container } = render(<ConflictResolverPanel store={new SyncConflictStore()} pushNow={async () => {}} />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});