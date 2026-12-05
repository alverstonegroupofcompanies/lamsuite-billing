import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { interStoreTransferService, type InterStoreTransfer } from "./interStoreTransferService";
import { storeService, INITIAL_BRANCH_STORES } from "../masters/storeService";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { productsStore, type ProductBatch, type ProductItem } from "../masters/productsStore";
import { memoryCache } from "../data/memoryCache";
import { withMasters } from "../../test/mastersFixture";

type StubReply = { status?: number; body: Record<string, any> };

function stubServer(replies: { dispatch?: StubReply; receive?: StubReply; cancel?: StubReply }) {
  const calls: Array<{ url: string; init: any }> = [];
  vi.stubGlobal(
    "fetch",
    withMasters(
      vi.fn(async (url: any, init: any) => {
        const target = String(url);
        calls.push({ url: target, init });
        const reply = target.includes("/receive")
          ? replies.receive
          : target.includes("/cancel")
          ? replies.cancel
          : replies.dispatch;
        if (!reply) return { ok: false, status: 404, json: async () => ({ message: "unexpected call" }) };
        const status = reply.status ?? 201;
        return { ok: status < 400, status, json: async () => reply.body };
      }),
    ),
  );
  return calls;
}

const dispatchReply = (overrides: Record<string, any> = {}): StubReply => ({
  body: {
    success: true,
    id: 700,
    transfer_id: 700,
    transfer_no: "TRF/2026-27/0001",
    status: "dispatched",
    item_count: 1,
    lines: [{ id: 9001, product_id: "prod_paracetamol", batch_no: "DL-101", qty: 30 }],
    ...overrides,
  },
});

describe("Inter-Store Multi-Product Transfer Engine (STK-TRF-001 - STK-TRF-010)", () => {
  beforeEach(async () => {
    vi.spyOn(storeService, "fetchBranchesFromApi").mockResolvedValue([]);
    getMockDatabase().reset();
    memoryCache.clear();
    await sqliteStorage.initDatabase();
    for (const store of INITIAL_BRANCH_STORES) {
      await sqliteStorage.insertRecord("stores", store.id, store as unknown as Record<string, unknown>);
    }
    await storeService.ensureStoresSeeded();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const seedSampleCatalog = async () => {
    const prodA: ProductItem = {
      id: "prod_paracetamol",
      barcode: "8901234567890",
      name: "Dolo 650mg Tablet",
      sel_rate: 30,
      mrp: 35,
      ptr: 25,
      pts: 22,
      gst_percent: 12,
      units_per_pack: 15,
      is_active: true,
      current_stock: 150,
    };
    await sqliteStorage.insertRecord("products", prodA.id, prodA as unknown as Record<string, unknown>);

    const batchA1: ProductBatch = {
      id: "batch_dolo_1",
      product_id: "prod_paracetamol",
      batch_no: "DL-101",
      expiry_date: "2027-12-31",
      stock_qty: 100,
      mrp: 35,
      selling_rate: 30,
      purchase_rate: 20,
    };
    await sqliteStorage.insertRecord("product_batches", batchA1.id, batchA1 as unknown as Record<string, unknown>);

    const batchA2: ProductBatch = {
      id: "batch_dolo_2",
      product_id: "prod_paracetamol",
      batch_no: "DL-102",
      expiry_date: "2028-06-30",
      stock_qty: 50,
      mrp: 35,
      selling_rate: 30,
      purchase_rate: 20,
    };
    await sqliteStorage.insertRecord("product_batches", batchA2.id, batchA2 as unknown as Record<string, unknown>);

    const prodB: ProductItem = {
      id: "prod_syrup",
      barcode: "8909876543210",
      name: "Benadryl Cough Syrup 100ml",
      sel_rate: 110,
      mrp: 125,
      ptr: 95,
      pts: 88,
      gst_percent: 18,
      units_per_pack: 1,
      is_active: true,
      current_stock: 40,
    };
    await sqliteStorage.insertRecord("products", prodB.id, prodB as unknown as Record<string, unknown>);

    const batchB1: ProductBatch = {
      id: "batch_benadryl_1",
      product_id: "prod_syrup",
      batch_no: "BN-55",
      expiry_date: "2027-04-30",
      stock_qty: 40,
      mrp: 125,
      selling_rate: 110,
      purchase_rate: 80,
    };
    await sqliteStorage.insertRecord("product_batches", batchB1.id, batchB1 as unknown as Record<string, unknown>);
  };

  describe("Draft Creation & Multi-Product Aggregation", () => {
    it("creates a multi-item transfer draft with intra-state CGST+SGST", async () => {
      await seedSampleCatalog();

      const transfer = await interStoreTransferService.createDraft({
        destination_store_id: "store_north",
        source_store_id: "store_main",
        transport_details: {
          transporter_name: "Swift Express",
          vehicle_number: "KL-09-AB-1234",
        },
        notes: "Urgent restocking for north branch",
        default_rate_basis: "sel_rate",
        lines: [
          {
            product_id: "prod_paracetamol",
            batch_id: "batch_dolo_1",
            transfer_packs: 2, // 2 packs = 30 units
            transfer_loose: 0,
          },
          {
            product_id: "prod_syrup",
            batch_id: "batch_benadryl_1",
            transfer_packs: 5,
            transfer_loose: 0,
          },
        ],
      });

      expect(transfer.id).toBeDefined();
      expect(transfer.status).toBe("draft");
      expect(transfer.gst_treatment).toBe("intra_state");
      expect(transfer.item_count).toBe(2);
      expect(transfer.lines.length).toBe(2);

      // Line 1: Dolo 650 (2 packs @ ₹30 = ₹60, GST 12% -> CGST ₹3.60, SGST ₹3.60)
      const line1 = transfer.lines[0];
      expect(line1.product_name).toBe("Dolo 650mg Tablet");
      expect(line1.transfer_total_qty).toBe(30);
      expect(line1.unit_rate).toBe(30);
      expect(line1.taxable_amount).toBe(60);
      expect(line1.cgst_amount).toBe(3.6);
      expect(line1.sgst_amount).toBe(3.6);
      expect(line1.igst_amount).toBe(0);
      expect(line1.total_amount).toBe(67.2);

      // Line 2: Benadryl (5 pcs @ ₹110 = ₹550, GST 18% -> CGST ₹49.50, SGST ₹49.50)
      const line2 = transfer.lines[1];
      expect(line2.taxable_amount).toBe(550);
      expect(line2.cgst_amount).toBe(49.5);
      expect(line2.sgst_amount).toBe(49.5);
      expect(line2.total_amount).toBe(649);

      // Totals
      expect(transfer.taxable_subtotal).toBe(610);
      expect(transfer.cgst_total).toBe(53.1);
      expect(transfer.sgst_total).toBe(53.1);
      expect(transfer.grand_total).toBe(716.2);
    });

    it("applies inter-state IGST when transferring to a branch with a different state GSTIN", async () => {
      await seedSampleCatalog();

      const transfer = await interStoreTransferService.createDraft({
        destination_store_id: "store_coimbatore", // Tamil Nadu (33)
        source_store_id: "store_main", // Kerala (32)
        lines: [
          {
            product_id: "prod_syrup",
            batch_id: "batch_benadryl_1",
            transfer_packs: 10,
          },
        ],
      });

      expect(transfer.gst_treatment).toBe("inter_state");
      const line = transfer.lines[0];
      expect(line.taxable_amount).toBe(1100);
      expect(line.cgst_amount).toBe(0);
      expect(line.sgst_amount).toBe(0);
      expect(line.igst_amount).toBe(198); // 18% IGST on ₹1100
      expect(line.total_amount).toBe(1298);
      expect(transfer.igst_total).toBe(198);
    });

    it("prevents selecting source store as destination store", async () => {
      await seedSampleCatalog();

      await expect(
        interStoreTransferService.createDraft({
          source_store_id: "store_main",
          destination_store_id: "store_main",
          lines: [],
        })
      ).rejects.toThrow("Destination store cannot be the same as the source store");
    });
  });

  describe("Dispatch & Stock Deductions", () => {
    it("deducts batch stock from source and mirrors the server's transfer number", async () => {
      await seedSampleCatalog();
      const calls = stubServer({ dispatch: dispatchReply() });

      const draft = await interStoreTransferService.createDraft({
        destination_store_id: "store_north",
        source_store_id: "store_main",
        lines: [
          {
            product_id: "prod_paracetamol",
            batch_id: "batch_dolo_1",
            transfer_packs: 2, // 30 units from 100 available
          },
        ],
      });

      const dispatched = await interStoreTransferService.dispatchTransfer(draft.id, "Staff A");
      expect(dispatched.status).toBe("dispatched");
      expect(dispatched.dispatched_by).toBe("Staff A");
      expect(dispatched.server_id).toBe("700");
      expect(dispatched.transfer_no).toBe("TRF/2026-27/0001");
      expect(dispatched.lines[0].server_item_id).toBe("9001");

      expect(calls).toHaveLength(1);
      expect(calls[0].url).toContain("/api/stock/transfers");
      const sent = JSON.parse(calls[0].init.body);
      expect(sent).toMatchObject({ from_store_id: "MAIN", to_store_id: "NORTH" });
      expect(sent.lines).toEqual([{ product_id: "prod_paracetamol", batch_no: "DL-101", qty: 30 }]);

      const batch = await sqliteStorage.findById<ProductBatch>("product_batches", "batch_dolo_1");
      expect(batch?.stock_qty).toBe(70);

      const product = await productsStore.getProductById("prod_paracetamol");
      expect(product?.current_stock).toBe(120);

      const txs = await sqliteStorage.findAll<{ event_type: string; qty_delta: number; reference_id: string }>(
        "stock_transactions"
      );
      expect(
        txs.some(
          (t) => t.event_type === "TRANSFER_OUT" && t.qty_delta === -30 && t.reference_id === "TRF/2026-27/0001"
        )
      ).toBe(true);
      expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
    });

    it("writes nothing when the server refuses the dispatch", async () => {
      await seedSampleCatalog();
      stubServer({
        dispatch: {
          status: 422,
          body: {
            success: false,
            error: "VALIDATION_FAILED",
            message: "Insufficient stock for Benadryl Cough Syrup 100ml (batch BN-55): requested 50, available 40.",
          },
        },
      });

      const draft = await interStoreTransferService.createDraft({
        destination_store_id: "store_north",
        lines: [
          {
            product_id: "prod_syrup",
            batch_id: "batch_benadryl_1",
            transfer_packs: 50, // exceeds available 40
          },
        ],
      });

      await expect(interStoreTransferService.dispatchTransfer(draft.id)).rejects.toThrow(/Insufficient stock/);

      const batch = await sqliteStorage.findById<ProductBatch>("product_batches", "batch_benadryl_1");
      expect(batch?.stock_qty).toBe(40);
      const stored = await interStoreTransferService.getTransferById(draft.id);
      expect(stored?.status).toBe("draft");
    });
  });

  describe("Destination Receiving & Variance Reconciliation", () => {
    it("receives transfer in full by mirroring the server's resolutions", async () => {
      await seedSampleCatalog();
      const calls = stubServer({
        dispatch: dispatchReply({
          lines: [{ id: 9101, product_id: "prod_syrup", batch_no: "BN-55", qty: 10 }],
        }),
        receive: {
          body: {
            success: true,
            id: 700,
            transfer_id: 700,
            transfer_no: "TRF/2026-27/0001",
            status: "received",
            received_at: "2026-12-05 10:00:00",
            resolutions: [
              {
                item_id: 9101,
                source_product_id: "prod_syrup",
                dest_product_id: "prod_syrup",
                qty: 10,
                received_qty: 10,
                short_qty: 0,
                batch_no: "BN-55",
              },
            ],
          },
        },
      });

      const draft = await interStoreTransferService.createDraft({
        destination_store_id: "store_north",
        lines: [
          {
            product_id: "prod_syrup",
            batch_id: "batch_benadryl_1",
            transfer_packs: 10,
          },
        ],
      });

      await interStoreTransferService.dispatchTransfer(draft.id);

      const received = await interStoreTransferService.receiveTransfer(draft.id, [
        {
          line_id: draft.lines[0].id,
          received_packs: 10,
          received_loose: 0,
        },
      ]);

      expect(received.status).toBe("received");
      expect(received.lines[0].accepted_qty).toBe(10);
      expect(received.lines[0].short_qty).toBe(0);
      expect(received.lines[0].dest_product_id).toBe("prod_syrup");

      const receiveCall = calls.find((c) => c.url.includes("/receive"))!;
      expect(receiveCall.url).toContain("/api/stock/transfers/700/receive");
      const sent = JSON.parse(receiveCall.init.body);
      expect(sent.auto_create).toBe(true);
      expect(sent.lines).toEqual([{ item_id: "9101", received_qty: 10, shortage_reason: null }]);

      const destBatch = await sqliteStorage.findById<ProductBatch>(
        "product_batches",
        "store_north_prod_syrup_BN-55"
      );
      expect(destBatch?.stock_qty).toBe(10);

      const txs = await sqliteStorage.findAll<{ event_type: string; qty_delta: number }>("stock_transactions");
      expect(txs.some((t) => t.event_type === "TRANSFER_IN" && t.qty_delta === 10)).toBe(true);
    });

    it("credits only the accepted units and leaves the shortfall off both shelves", async () => {
      await seedSampleCatalog();
      stubServer({
        dispatch: dispatchReply({
          lines: [{ id: 9102, product_id: "prod_syrup", batch_no: "BN-55", qty: 20 }],
        }),
        receive: {
          body: {
            success: true,
            id: 700,
            transfer_id: 700,
            transfer_no: "TRF/2026-27/0001",
            status: "received",
            resolutions: [
              {
                item_id: 9102,
                source_product_id: "prod_syrup",
                dest_product_id: "prod_syrup",
                qty: 20,
                received_qty: 15,
                short_qty: 5,
                shortage_reason: "3 broken in carton, 2 short packed",
                batch_no: "BN-55",
              },
            ],
          },
        },
      });

      const draft = await interStoreTransferService.createDraft({
        destination_store_id: "store_north",
        lines: [
          {
            product_id: "prod_syrup",
            batch_id: "batch_benadryl_1",
            transfer_packs: 20, // 20 dispatched
          },
        ],
      });

      await interStoreTransferService.dispatchTransfer(draft.id);

      let sourceBatch = await sqliteStorage.findById<ProductBatch>("product_batches", "batch_benadryl_1");
      expect(sourceBatch?.stock_qty).toBe(20);

      // 17 arrived, 2 damaged: 15 accepted into this store's shelf.
      const received = await interStoreTransferService.receiveTransfer(draft.id, [
        {
          line_id: draft.lines[0].id,
          received_packs: 17,
          received_loose: 0,
          damaged_packs: 2,
          damaged_loose: 0,
          variance_reason: "3 broken in carton, 2 short packed",
          variance_action: "return_source",
        },
      ]);

      expect(received.status).toBe("received");
      const line = received.lines[0];
      expect(line.accepted_qty).toBe(15);
      expect(line.damaged_qty).toBe(2);
      expect(line.short_qty).toBe(3);

      // The server credits what arrived; the shortfall stays off both shelves.
      sourceBatch = await sqliteStorage.findById<ProductBatch>("product_batches", "batch_benadryl_1");
      expect(sourceBatch?.stock_qty).toBe(20);

      const txs = await sqliteStorage.findAll<{ event_type: string; qty_delta: number }>("stock_transactions");
      expect(txs.some((t) => t.event_type === "TRANSFER_IN" && t.qty_delta === 15)).toBe(true);
      expect(txs.some((t) => t.event_type === "TRANSFER_RETURN_RESTORE")).toBe(false);
      expect(txs.some((t) => t.event_type === "TRANSFER_DAMAGE_LOSS")).toBe(false);
    });
  });

  describe("Cancellation & Stock Rollback", () => {
    it("restores source stock when the server cancels a dispatched transfer", async () => {
      await seedSampleCatalog();
      const calls = stubServer({
        dispatch: dispatchReply({
          lines: [{ id: 9103, product_id: "prod_syrup", batch_no: "BN-55", qty: 15 }],
        }),
        cancel: {
          body: { success: true, id: 700, transfer_id: 700, status: "cancelled" },
        },
      });

      const draft = await interStoreTransferService.createDraft({
        destination_store_id: "store_north",
        lines: [
          {
            product_id: "prod_syrup",
            batch_id: "batch_benadryl_1",
            transfer_packs: 15,
          },
        ],
      });

      await interStoreTransferService.dispatchTransfer(draft.id);

      let batch = await sqliteStorage.findById<ProductBatch>("product_batches", "batch_benadryl_1");
      expect(batch?.stock_qty).toBe(25); // 40 - 15

      const cancelled = await interStoreTransferService.cancelTransfer(draft.id, "Trip aborted by driver");
      expect(cancelled.status).toBe("cancelled");

      const cancelCall = calls.find((c) => c.url.includes("/cancel"))!;
      expect(cancelCall.url).toContain("/api/stock/transfers/700/cancel");
      expect(JSON.parse(cancelCall.init.body)).toMatchObject({ reason: "Trip aborted by driver" });

      batch = await sqliteStorage.findById<ProductBatch>("product_batches", "batch_benadryl_1");
      expect(batch?.stock_qty).toBe(40);
    });

    it("disallows cancelling a transfer that was already received", async () => {
      await seedSampleCatalog();
      stubServer({
        dispatch: dispatchReply({
          lines: [{ id: 9104, product_id: "prod_syrup", batch_no: "BN-55", qty: 5 }],
        }),
        receive: {
          body: {
            success: true,
            id: 700,
            transfer_id: 700,
            status: "received",
            resolutions: [
              {
                item_id: 9104,
                dest_product_id: "prod_syrup",
                qty: 5,
                received_qty: 5,
                short_qty: 0,
                batch_no: "BN-55",
              },
            ],
          },
        },
      });

      const draft = await interStoreTransferService.createDraft({
        destination_store_id: "store_north",
        lines: [
          {
            product_id: "prod_syrup",
            batch_id: "batch_benadryl_1",
            transfer_packs: 5,
          },
        ],
      });

      await interStoreTransferService.dispatchTransfer(draft.id);
      await interStoreTransferService.receiveTransfer(draft.id, [
        { line_id: draft.lines[0].id, received_packs: 5, received_loose: 0 },
      ]);

      await expect(interStoreTransferService.cancelTransfer(draft.id)).rejects.toThrow("Cannot cancel");
    });
  });

  describe("FEFO Auto-Splitting Across Multiple Batches", () => {
    it("splits requested quantity across sequential batches in FEFO order", async () => {
      await seedSampleCatalog();

      // Dolo has Batch 1 (100 units, exp 2027) and Batch 2 (50 units, exp 2028)
      // Requesting 8 packs = 120 units (Pack size = 15)
      const splitLines = await interStoreTransferService.autoSplitAcrossBatches("prod_paracetamol", 8, 0);

      expect(splitLines.length).toBe(2);
      // Line 1 takes 100 units (6 packs + 10 loose) from batch 1
      expect(splitLines[0].batch_no).toBe("DL-101");
      expect(splitLines[0].transfer_total_qty).toBe(100);

      // Line 2 takes remaining 20 units (1 pack + 5 loose) from batch 2
      expect(splitLines[1].batch_no).toBe("DL-102");
      expect(splitLines[1].transfer_total_qty).toBe(20);
    });
  });

  describe("CSV & Excel Bulk Line Import", () => {
    it("parses CSV rows, matches products/batches, and reports invalid rows", async () => {
      await seedSampleCatalog();

      const csvData = `
        Barcode,Batch,Qty
        8901234567890,DL-101,2
        8909876543210,BN-55,3
        INVALID_BARCODE,X-99,5
      `;

      const result = await interStoreTransferService.importFromCsv(csvData);
      expect(result.summary.validCount).toBe(2);
      expect(result.summary.invalidCount).toBe(1);
      expect(result.validLines[0].product_name).toBe("Dolo 650mg Tablet");
      expect(result.validLines[1].product_name).toBe("Benadryl Cough Syrup 100ml");
      expect(result.invalidRows[0].error).toContain("Product not found");
    });
  });

  describe("Print Data Generator", () => {
    it("formats transfer as Delivery Challan / Transfer Note for universal print engine", async () => {
      await seedSampleCatalog();

      const transfer = await interStoreTransferService.createDraft({
        destination_store_id: "store_north",
        source_store_id: "store_main",
        transport_details: {
          transporter_name: "KTC Express",
          vehicle_number: "KL-09-XX-9999",
          lr_number: "LR-8822",
        },
        lines: [
          {
            product_id: "prod_paracetamol",
            batch_id: "batch_dolo_1",
            transfer_packs: 4,
          },
        ],
      });

      const printData = interStoreTransferService.generateTransferPrintData(transfer);
      expect(printData.invoice_number).toBe(transfer.transfer_no);
      expect(printData.payment_status).toBe("STOCK TRANSFER / DELIVERY CHALLAN");
      expect(printData.customer_name).toBe("LamStone North Palakkad Branch");
      expect(printData.lines.length).toBe(1);
      expect(printData.terms_and_conditions).toContain("Rule 55");
      expect(printData.terms_and_conditions).toContain("KL-09-XX-9999");
    });
  });
});
