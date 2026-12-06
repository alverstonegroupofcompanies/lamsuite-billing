import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { interStoreTransferService, type InterStoreTransfer } from "./interStoreTransferService";
import { storeService, INITIAL_BRANCH_STORES } from "../masters/storeService";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { productsStore, type ProductBatch, type ProductItem } from "../masters/productsStore";
import { memoryCache } from "../data/memoryCache";
import { withMasters } from "../../test/mastersFixture";

type StubReply = { status?: number; body: Record<string, any> };

/**
 * The store's side of T3.5: the drafts door, the transfer list and the three
 * write doors, answered from memory. A dispatch or a cancellation is reflected in
 * the list the way the store would reflect it.
 */
function stubServer(
  replies: { dispatch?: StubReply; receive?: StubReply; cancel?: StubReply; transfers?: Record<string, any>[] } = {}
) {
  const calls: Array<{ url: string; method: string; init: any }> = [];
  const drafts = new Map<string, Record<string, any>>();
  const transfers = replies.transfers ? [...replies.transfers] : [];
  const replyJson = (body: Record<string, any>, status = 200) => ({ ok: status < 400, status, json: async () => body });

  vi.stubGlobal(
    "fetch",
    withMasters(
      vi.fn(async (url: any, init: any) => {
        const target = String(url);
        const method = String(init?.method ?? "GET").toUpperCase();
        calls.push({ url: target, method, init });
        const path = new URL(target, "http://localhost").pathname;

        if (path === "/api/drafts" && method === "GET") {
          return replyJson({ success: true, drafts: [...drafts.values()] });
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
              version: Number(drafts.get(id)?.version ?? 0) + 1,
              status: "open",
              updated_at: new Date().toISOString(),
            };
            drafts.set(id, row);
            return replyJson({ success: true, draft: row });
          }
          if (method === "GET") {
            const row = drafts.get(id);
            return row ? replyJson({ draft: row }) : replyJson({ message: "Not found" }, 404);
          }
          if (method === "DELETE") {
            drafts.delete(id);
            return replyJson({ success: true });
          }
        }

        if (path === "/api/stock/transfers" && method === "GET") {
          return replyJson({ success: true, data: transfers });
        }

        const isTransferDoor = path.startsWith("/api/stock/transfers/");
        const reply = isTransferDoor && path.endsWith("/receive")
          ? replies.receive
          : isTransferDoor && path.endsWith("/cancel")
          ? replies.cancel
          : method === "POST" && path === "/api/stock/transfers"
          ? replies.dispatch
          : undefined;
        if (!reply) return replyJson({ message: "unexpected call" }, 404);

        const status = reply.status ?? 201;
        if (status < 400 && isTransferDoor) {
          const id = path.split("/")[4];
          const row = transfers.find((t) => String(t.id) === id);
          if (row && typeof reply.body.status === "string") row.status = reply.body.status;
        }
        return replyJson(reply.body, status);
      }),
    ),
  );
  return { calls, drafts };
}

const serverRow = (overrides: Record<string, any> = {}): Record<string, any> => ({
  id: 700,
  from_store_id: "store_main",
  to_store_id: "store_north",
  transfer_number: "TRF/2026-27/0001",
  status: "dispatched",
  notes: null,
  created_at: "2026-12-06T10:00:00",
  received_at: null,
  fromStore: { id: "store_main", name: "LamStone Pharmacy & Clinic (Main Store)", code: "MAIN" },
  toStore: { id: "store_north", name: "LamStone North Palakkad Branch", code: "NORTH" },
  items: [
    {
      id: 9101,
      product_id: "prod_syrup",
      batch_no: "BN-55",
      qty: 10,
      received_qty: null,
      short_qty: null,
      product: { id: "prod_syrup", name: "Benadryl Cough Syrup 100ml", barcode: "8909876543210" },
    },
  ],
  ...overrides,
});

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
      const { calls, drafts } = stubServer();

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

      // ONL-003: the parked draft is the store's record, keyed by the till's own id.
      const put = calls.find((c) => c.method === "PUT" && c.url.includes("/api/drafts/"))!;
      expect(put).toBeTruthy();
      expect(put.url).toMatch(/\/api\/drafts\/st_/);
      const saved = JSON.parse(put.init.body);
      expect(saved.kind).toBe("stock_transfer");
      expect(saved.items_count).toBe(2);
      expect(saved.grand_total).toBe(716.2);
      expect(saved.customer_name).toBe("LamStone North Palakkad Branch");
      expect(saved.cart_payload.transfer.transfer_no).toBe(transfer.transfer_no);
      expect(saved.cart_payload.transfer.lines).toHaveLength(2);
      expect(drafts.size).toBe(1);
    });

    it("applies inter-state IGST when transferring to a branch with a different state GSTIN", async () => {
      await seedSampleCatalog();
      stubServer();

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
      stubServer();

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
    it("dispatches the draft once, hands it to the store and keeps no ledger of its own", async () => {
      await seedSampleCatalog();
      const { calls, drafts } = stubServer({ dispatch: dispatchReply() });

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

      const dispatchCall = calls.find(
        (c) => c.method === "POST" && new URL(c.url, "http://localhost").pathname === "/api/stock/transfers"
      )!;
      expect(dispatchCall).toBeTruthy();
      const sent = JSON.parse(dispatchCall.init.body);
      expect(sent).toMatchObject({ from_store_id: "MAIN", to_store_id: "NORTH" });
      expect(sent.lines).toEqual([{ product_id: "prod_paracetamol", batch_no: "DL-101", qty: 30 }]);

      // The draft was handed over; nothing is left parked on the store.
      expect(drafts.has(draft.id)).toBe(false);

      // T3.5: the shelf and the ledger are the store's — no device row moves here.
      expect((await sqliteStorage.findById<ProductBatch>("product_batches", "batch_dolo_1"))?.stock_qty).toBe(100);
      expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    });

    it("writes nothing when the server refuses the dispatch", async () => {
      await seedSampleCatalog();
      const { drafts } = stubServer({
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

      expect((await sqliteStorage.findById<ProductBatch>("product_batches", "batch_benadryl_1"))?.stock_qty).toBe(40);
      // A refused dispatch leaves the draft where it was, ready to fix and resend.
      expect(drafts.has(draft.id)).toBe(true);
      const stored = await interStoreTransferService.getTransferById(draft.id);
      expect(stored?.status).toBe("draft");
    });
  });

  describe("Destination Receiving & Variance Reconciliation", () => {
    it("receives transfer in full by mirroring the server's resolutions", async () => {
      await seedSampleCatalog();
      const { calls } = stubServer({
        transfers: [serverRow()],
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

      const received = await interStoreTransferService.receiveTransfer("700", [
        {
          line_id: "9101",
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

      // T3.5: the destination shelf is the store's; the till writes no batch or ledger row.
      expect(await sqliteStorage.findAll("product_batches")).toHaveLength(3);
      expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    });

    it("credits only the accepted units and leaves the shortfall off both shelves", async () => {
      await seedSampleCatalog();
      const { calls } = stubServer({
        transfers: [
          serverRow({
            items: [
              {
                id: 9102,
                product_id: "prod_syrup",
                batch_no: "BN-55",
                qty: 20,
                product: { id: "prod_syrup", name: "Benadryl Cough Syrup 100ml", barcode: "8909876543210" },
              },
            ],
          }),
        ],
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

      // 17 arrived, 2 damaged: 15 accepted into this store's shelf.
      const received = await interStoreTransferService.receiveTransfer("700", [
        {
          line_id: "9102",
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
      expect(line.short_qty).toBe(5);

      const receiveCall = calls.find((c) => c.url.includes("/receive"))!;
      expect(JSON.parse(receiveCall.init.body).lines).toEqual([
        { item_id: "9102", received_qty: 15, shortage_reason: "3 broken in carton, 2 short packed" },
      ]);

      // The store credits what arrived; nothing lands on a device shelf or ledger.
      expect(await sqliteStorage.findAll("product_batches")).toHaveLength(3);
      expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    });
  });

  describe("Cancellation & Stock Rollback", () => {
    it("tells the store to cancel and never touches the shelf itself", async () => {
      await seedSampleCatalog();
      const { calls } = stubServer({
        transfers: [
          serverRow({
            items: [
              {
                id: 9103,
                product_id: "prod_syrup",
                batch_no: "BN-55",
                qty: 15,
                product: { id: "prod_syrup", name: "Benadryl Cough Syrup 100ml", barcode: "8909876543210" },
              },
            ],
          }),
        ],
        cancel: {
          body: { success: true, id: 700, transfer_id: 700, status: "cancelled" },
        },
      });

      const cancelled = await interStoreTransferService.cancelTransfer("700", "Trip aborted by driver");
      expect(cancelled.status).toBe("cancelled");

      const cancelCall = calls.find((c) => c.url.includes("/cancel"))!;
      expect(cancelCall.url).toContain("/api/stock/transfers/700/cancel");
      expect(JSON.parse(cancelCall.init.body)).toMatchObject({ reason: "Trip aborted by driver" });

      // The source shelf rolls back on the store; the till's copy does not move.
      expect((await sqliteStorage.findById<ProductBatch>("product_batches", "batch_benadryl_1"))?.stock_qty).toBe(40);
      expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    });

    it("disallows cancelling a transfer that was already received", async () => {
      await seedSampleCatalog();
      stubServer({ transfers: [serverRow({ status: "received" })] });

      await expect(interStoreTransferService.cancelTransfer("700")).rejects.toThrow("Cannot cancel");
    });
  });

  describe("FEFO Auto-Splitting Across Multiple Batches", () => {
    it("splits requested quantity across sequential batches in FEFO order", async () => {
      await seedSampleCatalog();
      stubServer();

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
      stubServer();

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

  describe("Transfer Book", () => {
    it("lists the store's transfers and this counter's open drafts without inventing money", async () => {
      await seedSampleCatalog();
      stubServer({ transfers: [serverRow()] });

      const draft = await interStoreTransferService.createDraft({
        destination_store_id: "store_north",
        source_store_id: "store_main",
        lines: [
          {
            product_id: "prod_paracetamol",
            batch_id: "batch_dolo_1",
            transfer_packs: 2,
          },
        ],
      });

      const all = await interStoreTransferService.getAllTransfers();

      const held = all.find((t) => t.id === "700")!;
      expect(held).toBeTruthy();
      expect(held.server_held).toBe(true);
      expect(held.status).toBe("dispatched");
      expect(held.transfer_no).toBe("TRF/2026-27/0001");
      expect(held.source_store_name).toBe("LamStone Pharmacy & Clinic (Main Store)");
      expect(held.destination_store_name).toBe("LamStone North Palakkad Branch");
      expect(held.total_transfer_qty).toBe(10);
      expect(held.lines[0].product_name).toBe("Benadryl Cough Syrup 100ml");
      expect(held.lines[0].server_item_id).toBe("9101");
      // The store keeps quantities only; the till does not guess at a challan value.
      expect(held.grand_total).toBe(0);

      const parked = all.find((t) => t.id === draft.id)!;
      expect(parked.server_held).toBe(false);
      expect(parked.grand_total).toBe(67.2);

      expect(all[0].id).toBe(draft.id);
    });
  });

  describe("Print Data Generator", () => {
    it("formats transfer as Delivery Challan / Transfer Note for universal print engine", async () => {
      await seedSampleCatalog();
      stubServer();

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
