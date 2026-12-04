import { beforeEach, describe, expect, it } from "vitest";
import { countUnsyncedOfflineRecords } from "./unsyncedGuard";
import { autoUpdateService } from "../settings/autoUpdateService";
import { companySettingsService } from "../settings/companySettingsService";
import { sqliteStorage, getMockDatabase } from "../db/sqliteStorage";
import { resetMockHandlers } from "../ipc/ipcBridge";

describe("Offline unsynced data protection", () => {
  beforeEach(() => {
    resetMockHandlers();
    sqliteStorage.registerMockIpcHandlers();
    getMockDatabase().reset();
  });

  it("counts unsynced offline purchase_documents and sync_queue_v2 items, deduplicated across tables", async () => {
    await sqliteStorage.insertRecord("purchase_documents", "pb_1", {
      id: "pb_1",
      purchase_number: "PUR-1",
      supplier_id: "sup_1",
      supplier_name: "Supplier",
      supplier_invoice_no: "V-1",
      purchase_date: "2026-12-04",
      grand_total: 100,
      sync_state: "pending",
      created_at: Date.now(),
    });
    await sqliteStorage.insertRecord("sync_queue", "q_1", {
      id: "q_1",
      entity_type: "purchase",
      entity_id: "pb_1",
      action: "create",
      payload: "{}",
      status: "pending",
      created_at: Date.now(),
    });
    await sqliteStorage.insertRecord("purchase_documents", "pb_2", {
      id: "pb_2",
      purchase_number: "PUR-2",
      supplier_id: "sup_1",
      supplier_name: "Supplier",
      supplier_invoice_no: "V-2",
      purchase_date: "2026-12-04",
      grand_total: 200,
      sync_state: "pending",
      created_at: Date.now(),
    });

    expect(await countUnsyncedOfflineRecords()).toBe(2);
    expect(await autoUpdateService.getUnsyncedBillsCount()).toBe(2);
  });

  it("refuses resetLocalData while offline transactions are unsynced, and allows it once synced", async () => {
    await sqliteStorage.insertRecord("purchase_documents", "pb_offline", {
      id: "pb_offline",
      purchase_number: "PUR-OFF",
      supplier_id: "sup_1",
      supplier_name: "Supplier",
      supplier_invoice_no: "V-OFF",
      purchase_date: "2026-12-04",
      grand_total: 150,
      sync_state: "pending",
      created_at: Date.now(),
    });

    await expect(companySettingsService.resetLocalData("transactions_only")).rejects.toThrow(
      /offline transaction\(s\) have not synced with the server yet/i,
    );

    const stillThere = await sqliteStorage.findById<any>("purchase_documents", "pb_offline");
    expect(stillThere?.purchase_number).toBe("PUR-OFF");

    await sqliteStorage.insertRecord("purchase_documents", "pb_offline", {
      ...stillThere,
      sync_state: "synced",
    });

    const res = await companySettingsService.resetLocalData("transactions_only");
    expect(res.success).toBe(true);
  });
});
