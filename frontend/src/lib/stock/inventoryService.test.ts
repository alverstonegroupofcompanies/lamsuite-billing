import { afterEach, describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inventoryService } from "./inventoryService";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { productsStore, type ProductBatch, type ProductItem } from "../masters/productsStore";
import { INITIAL_BRANCH_STORES, storeService } from "../masters/storeService";
import { memoryCache } from "../data/memoryCache";
import { withMasters } from "../../test/mastersFixture";

function stubServer(body: Record<string, any>, status = 201) {
  const calls: Array<{ url: string; init: any }> = [];
  vi.stubGlobal(
    "fetch",
    withMasters(
      vi.fn(async (url: any, init: any) => {
        calls.push({ url: String(url), init });
        return { ok: status < 400, status, json: async () => body };
      }),
    ),
  );
  return calls;
}

/** The drafts door plus the transfer dispatch door, answered from memory. */
function stubTransferServer(reply: Record<string, any>) {
  const calls: Array<{ url: string; method: string; init: any }> = [];
  const drafts = new Map<string, Record<string, any>>();
  vi.stubGlobal(
    "fetch",
    withMasters(
      vi.fn(async (url: any, init: any) => {
        const target = String(url);
        const method = String(init?.method ?? "GET").toUpperCase();
        calls.push({ url: target, method, init });
        const path = new URL(target, "http://localhost").pathname;
        const ok = (body: Record<string, any>, status = 200) => ({
          ok: status < 400,
          status,
          json: async () => body,
        });

        if (path === "/api/drafts" && method === "GET") {
          return ok({ success: true, drafts: [...drafts.values()] });
        }
        const draftOne = path.match(/^\/api\/drafts\/([^/]+)$/);
        if (draftOne) {
          const id = decodeURIComponent(draftOne[1]);
          if (method === "PUT") {
            const body = JSON.parse(String(init.body ?? "{}"));
            const row = {
              id,
              kind: body.kind,
              cart_payload: body.cart_payload,
              items_count: body.items_count,
              grand_total: body.grand_total,
              customer_name: body.customer_name,
              version: 1,
              status: "open",
              updated_at: new Date().toISOString(),
            };
            drafts.set(id, row);
            return ok({ success: true, draft: row });
          }
          if (method === "GET") {
            const row = drafts.get(id);
            return row ? ok({ draft: row }) : ok({ message: "Not found" }, 404);
          }
          if (method === "DELETE") {
            drafts.delete(id);
            return ok({ success: true });
          }
        }
        if (path === "/api/stock/transfers" && method === "POST") {
          return ok(reply, 201);
        }
        return ok({ message: "unexpected call" }, 404);
      }),
    ),
  );
  return { calls, drafts };
}

describe("Inventory Control & Stock Ledger (STK-001 - STK-006)", () => {
  beforeEach(async () => {
    vi.spyOn(storeService, "fetchBranchesFromApi").mockResolvedValue([]);
    getMockDatabase().reset();
    memoryCache.clear();
    await sqliteStorage.initDatabase();
    for (const store of INITIAL_BRANCH_STORES) {
      await sqliteStorage.insertRecord("stores", store.id, store as unknown as Record<string, unknown>);
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("Stock Adjustments (STK-002)", () => {
    it("records negative stock adjustment (write-off due to damage) and logs ADJUSTMENT_OUT", async () => {
      const calls = stubServer({
        success: true,
        duplicate: false,
        id: 902,
        document_id: "adj_inv_1",
        document_number: "ADJ/2026-27/0002",
        status: "posted",
        requires_approval: false,
        lines_count: 1,
        total_qty: 10,
        adjustments_posted: 1,
        affected_batches: [
          { product_id: "prod_syrup", batch_no: "SYR-99", stock_qty: 40, qty_delta: -10, unit_cost: 0 },
        ],
      });

      const batchId = "batch_adjust_1";
      await sqliteStorage.insertRecord("product_batches", batchId, {
        id: batchId,
        product_id: "prod_syrup",
        batch_no: "SYR-99",
        expiry_date: "2027-06-30",
        stock_qty: 50,
      });

      const fold = vi.spyOn(productsStore, "upsertBatch");
      const res = await inventoryService.recordStockAdjustment({
        product_id: "prod_syrup",
        batch_id: batchId,
        adjustment_qty: -10,
        reason: "Damaged",
        notes: "Broken bottles during shelf cleaning",
      });

      expect(res.success).toBe(true);
      expect(res.adjustmentId).toMatch(/^adj_/);
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toContain("/api/stock/adjustments");
      const sent = JSON.parse(calls[0].init.body);
      expect(sent.lines[0]).toMatchObject({
        product_id: "prod_syrup",
        batch_no: "SYR-99",
        adjustment_qty: -10,
        reason: "Damaged",
        notes: "Broken bottles during shelf cleaning",
      });

      // T3.5: the shelf that moves is the store's. The till folds the answer into
      // the catalogue copy it holds and keeps no ledger row of its own.
      expect(fold).toHaveBeenCalledTimes(1);
      expect(fold.mock.calls[0][0]).toMatchObject({ id: batchId, stock_qty: 40 });

      const batch = await sqliteStorage.findById<ProductBatch>("product_batches", batchId);
      expect(batch?.stock_qty).toBe(50);
      expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    });

    it("records positive stock adjustment (found stock) and logs ADJUSTMENT_IN", async () => {
      stubServer({
        success: true,
        duplicate: false,
        id: 903,
        document_id: "adj_inv_2",
        document_number: "ADJ/2026-27/0003",
        status: "posted",
        requires_approval: false,
        lines_count: 1,
        total_qty: 5,
        adjustments_posted: 1,
        affected_batches: [
          { product_id: "prod_ointment", batch_no: "ONT-01", stock_qty: 30, qty_delta: 5, unit_cost: 0 },
        ],
      });

      const batchId = "batch_adjust_2";
      await sqliteStorage.insertRecord("product_batches", batchId, {
        id: batchId,
        product_id: "prod_ointment",
        batch_no: "ONT-01",
        expiry_date: "2028-01-01",
        stock_qty: 25,
      });

      const fold = vi.spyOn(productsStore, "upsertBatch");
      const res = await inventoryService.recordStockAdjustment({
        product_id: "prod_ointment",
        batch_id: batchId,
        adjustment_qty: 5,
        reason: "Found Stock",
        notes: "Found extra box in storage rack B",
      });

      expect(res.success).toBe(true);

      expect(fold).toHaveBeenCalledTimes(1);
      expect(fold.mock.calls[0][0]).toMatchObject({ id: batchId, stock_qty: 30 });

      const batch = await sqliteStorage.findById<ProductBatch>("product_batches", batchId);
      expect(batch?.stock_qty).toBe(25);
      expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    });
  });

  describe("Physical Inventory Reconciliation (STK-003)", () => {
    it("posts variance adjustments when physical count differs from system stock", async () => {
      stubServer({
        success: true,
        duplicate: false,
        id: 904,
        document_id: "adj_rec_1",
        document_number: "ADJ/2026-27/0004",
        status: "posted",
        requires_approval: false,
        lines_count: 1,
        total_qty: 5,
        adjustments_posted: 1,
        affected_batches: [
          { product_id: "prod_a", batch_no: "B-A1", stock_qty: 95, qty_delta: -5, unit_cost: 0 },
        ],
      });

      const batchA = "batch_rec_a";
      const batchB = "batch_rec_b";

      await sqliteStorage.insertRecord("product_batches", batchA, {
        id: batchA,
        product_id: "prod_a",
        batch_no: "B-A1",
        expiry_date: "2027-12-31",
        stock_qty: 100, // Counted 95 -> -5 variance
      });

      await sqliteStorage.insertRecord("product_batches", batchB, {
        id: batchB,
        product_id: "prod_b",
        batch_no: "B-B1",
        expiry_date: "2027-12-31",
        stock_qty: 20, // Counted 20 -> 0 variance (no adjustment)
      });

      const fold = vi.spyOn(productsStore, "upsertBatch");
      const result = await inventoryService.recordPhysicalReconciliation([
        { product_id: "prod_a", batch_id: batchA, counted_qty: 95 },
        { product_id: "prod_b", batch_id: batchB, counted_qty: 20 },
      ]);

      expect(result.success).toBe(true);
      expect(result.adjustmentsPosted).toBe(1);

      // Only the batch that disagrees with the store's own count is sent, and the
      // answer is folded — no device ledger or batch row is written.
      expect(fold).toHaveBeenCalledTimes(1);
      expect(fold.mock.calls[0][0]).toMatchObject({ id: batchA, stock_qty: 95 });

      const updatedBatchA = await sqliteStorage.findById<ProductBatch>("product_batches", batchA);
      expect(updatedBatchA?.stock_qty).toBe(100);
      expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    });
  });

  describe("Inter-Store Transfers (STK-004)", () => {
    it("dispatches the transfer at the store and credits no shelf of its own", async () => {
      const { calls, drafts } = stubTransferServer({
        success: true,
        id: 701,
        transfer_id: 701,
        transfer_no: "TRF/2026-27/0002",
        status: "dispatched",
        item_count: 1,
        lines: [{ id: 9002, product_id: "prod_capsule", batch_no: "CAP-05", qty: 30 }],
      });

      const batchId = "batch_transfer_1";
      await sqliteStorage.insertRecord("products", "prod_capsule", {
        id: "prod_capsule",
        name: "Capsule",
        barcode: "8902001",
        mrp: 10,
        sel_rate: 9,
        gst_percent: 12,
        units_per_pack: 1,
        current_stock: 80,
        is_active: true,
      });
      await sqliteStorage.insertRecord("product_batches", batchId, {
        id: batchId,
        product_id: "prod_capsule",
        batch_no: "CAP-05",
        expiry_date: "2027-08-31",
        stock_qty: 80,
      });

      const res = await inventoryService.dispatchInterStoreTransfer({
        transfer_no: "TR-2026-001",
        source_store_id: "store_main",
        destination_store_id: "store_north",
        product_id: "prod_capsule",
        batch_id: batchId,
        transfer_qty: 30,
      });

      expect(res.success).toBe(true);
      expect(res.transferId).toBe("701");

      const dispatchCall = calls.find(
        (c) => c.method === "POST" && new URL(c.url, "http://localhost").pathname === "/api/stock/transfers"
      )!;
      expect(dispatchCall).toBeTruthy();
      const sent = JSON.parse(dispatchCall.init.body);
      expect(sent).toMatchObject({ from_store_id: "MAIN", to_store_id: "NORTH" });
      expect(sent.lines).toEqual([{ product_id: "prod_capsule", batch_no: "CAP-05", qty: 30 }]);

      // ONL-003: the dispatch supersedes the parked draft.
      expect(drafts.size).toBe(0);

      // T3.5: the store takes the stock off its own shelf; the till keeps none.
      const batch = await sqliteStorage.findById<ProductBatch>("product_batches", batchId);
      expect(batch?.stock_qty).toBe(80);
      expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    });

    it("prevents transfer if the server refuses the quantity against its stock", async () => {
      stubServer(
        {
          success: false,
          error: "VALIDATION_FAILED",
          message: "Insufficient stock for Capsule (batch CAP-06): requested 15, available 10.",
        },
        422
      );

      const batchId = "batch_low_stock";
      await sqliteStorage.insertRecord("products", "prod_capsule", {
        id: "prod_capsule",
        name: "Capsule",
        barcode: "8902001",
        mrp: 10,
        sel_rate: 9,
        gst_percent: 12,
        units_per_pack: 1,
        current_stock: 10,
        is_active: true,
      });
      await sqliteStorage.insertRecord("product_batches", batchId, {
        id: batchId,
        product_id: "prod_capsule",
        batch_no: "CAP-06",
        expiry_date: "2027-08-31",
        stock_qty: 10,
      });

      await expect(
        inventoryService.dispatchInterStoreTransfer({
          transfer_no: "TR-2026-002",
          source_store_id: "store_main",
          destination_store_id: "store_north",
          product_id: "prod_capsule",
          batch_id: batchId,
          transfer_qty: 15, // exceeds 10
        })
      ).rejects.toThrow("Insufficient stock");

      const batch = await sqliteStorage.findById<ProductBatch>("product_batches", batchId);
      expect(batch?.stock_qty).toBe(10);
    });
  });

  describe("Near-Expiry & Low Stock Queries (STK-005, STK-006)", () => {
    it("reads the batch register from the store, keeping no shelf of its own", () => {
      const source = readFileSync(join(process.cwd(), "src/lib/stock/inventoryService.ts"), "utf8");

      // T3.5 / ONL-001: the batch rows this service answers from are the store's, read through
      // the master door (productsStore.getAllBatches), never this machine's table.
      expect(source).not.toContain("sqliteStorage");
      expect(source).not.toContain("product_batches");
    });

    it("identifies batches nearing expiry within threshold days", async () => {
      const refDate = new Date("2026-10-01");

      // Batch 1: Expires in 30 days (2026-10-31) -> within 60 days
      await sqliteStorage.insertRecord("product_batches", "b_near", {
        id: "b_near",
        product_id: "p1",
        batch_no: "BN-01",
        expiry_date: "2026-10-31",
        stock_qty: 15,
      });

      // Batch 2: Expires in 90 days (2026-12-30) -> beyond 60 days
      await sqliteStorage.insertRecord("product_batches", "b_far", {
        id: "b_far",
        product_id: "p2",
        batch_no: "BF-01",
        expiry_date: "2026-12-30",
        stock_qty: 40,
      });

      // Batch 3: Zero stock (expired) -> should be ignored
      await sqliteStorage.insertRecord("product_batches", "b_zero", {
        id: "b_zero",
        product_id: "p3",
        batch_no: "BZ-01",
        expiry_date: "2026-10-15",
        stock_qty: 0,
      });

      const nearExpiry = await inventoryService.getBatchesNearExpiry(60, refDate);
      expect(nearExpiry.length).toBe(1);
      expect(nearExpiry[0].batch_no).toBe("BN-01");
    });

    it("identifies active products that reached or fell below reorder level", async () => {
      const lowProduct: ProductItem = {
        id: "prod_low",
        name: "Insulin Vial",
        barcode: "8901001",
        mrp: 150,
        sel_rate: 140,
        gst_percent: 5,
        units_per_pack: 1,
        current_stock: 4,
        reorder_level: 10,
        is_active: true,
      };

      const normalProduct: ProductItem = {
        id: "prod_normal",
        name: "Cough Syrup",
        barcode: "8901002",
        mrp: 60,
        sel_rate: 55,
        gst_percent: 12,
        units_per_pack: 1,
        current_stock: 50,
        reorder_level: 15,
        is_active: true,
      };

      await sqliteStorage.insertRecord("products", lowProduct.id, lowProduct);
      await sqliteStorage.insertRecord("products", normalProduct.id, normalProduct);

      const lowStock = await inventoryService.getLowStockProducts();
      expect(lowStock.length).toBe(1);
      expect(lowStock[0].id).toBe("prod_low");
    });

    it("retrieves batches with negative stock balances (shortages)", async () => {
      await sqliteStorage.insertRecord("product_batches", "b_neg_1", {
        id: "b_neg_1",
        product_id: "p_neg",
        batch_no: "NEG-01",
        expiry_date: "2027-12-31",
        stock_qty: -5,
      });
      await sqliteStorage.insertRecord("product_batches", "b_pos_1", {
        id: "b_pos_1",
        product_id: "p_neg",
        batch_no: "POS-01",
        expiry_date: "2027-12-31",
        stock_qty: 15,
      });

      const negBatches = await inventoryService.getNegativeStockBatches();
      expect(negBatches.length).toBe(1);
      expect(negBatches[0].batch_no).toBe("NEG-01");
      expect(negBatches[0].stock_qty).toBe(-5);
    });
  });
});
