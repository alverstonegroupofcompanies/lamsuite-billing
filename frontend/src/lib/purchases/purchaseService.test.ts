import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { purchaseService, type PurchaseLineItemInput } from "./purchaseService";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { productsStore, type ProductBatch } from "../masters/productsStore";
import { supplierLedgerService } from "./supplierLedgerService";
import { onlineTransactionService } from "../sync/onlineTransactionService";
import { storeDeviceService } from "../auth/storeDeviceService";
import { memoryCache } from "../data/memoryCache";
import { withMasters } from "../../test/mastersFixture";

describe("Purchase Service & Inward Stock Receipts (PUR-001, PUR-002, PUR-003, STK-001)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    memoryCache.clear();
    await sqliteStorage.initDatabase();
  });

  describe("Pack, Loose, Free Goods & Taxable Calculations", () => {
    it("computes taxable value on billed quantity only, while crediting full stock", () => {
      // 10 billed strips + 2 free strips @ ₹100/strip. 10 tablets per strip.
      const line: PurchaseLineItemInput = {
        product_id: "prod_amox",
        product_name: "Amoxicillin 500mg",
        batch_no: "AMX-101",
        expiry_date: "2027-12-31",
        pack_qty: 10,
        free_qty: 2,
        units_per_pack: 10,
        purchase_rate: 100, // ex-tax rate
        gst_percent: 12,
      };

      const calc = purchaseService.calculateLineTotals(line);

      // Taxable amount is strictly 10 * 100 = ₹1,000 (free strips are not billed)
      expect(calc.taxable_amount).toBe(1000);

      // 12% GST on ₹1,000 = ₹120 (CGST ₹60 + SGST ₹60)
      expect(calc.total_tax).toBe(120);
      expect(calc.cgst_amount).toBe(60);
      expect(calc.sgst_amount).toBe(60);
      expect(calc.igst_amount).toBe(0);
      expect(calc.total_amount).toBe(1120);

      // Total stock received = (10 + 2) * 10 = 120 base units
      expect(calc.total_stock_units).toBe(120);

      // Effective unit cost = 1000 / 120 = ₹8.33 / tablet
      expect(calc.effective_unit_cost).toBe(8.33);
    });

    it("calculates pack + loose units and applies trade discount and scheme discount", () => {
      // 2 packs (10 units/pack) + 5 loose units @ ₹100/pack -> Gross = 2.5 * 100 = ₹250
      // 10% trade discount = ₹25, flat discount = ₹5 -> Discount = ₹30 -> Taxable = ₹220
      const line: PurchaseLineItemInput = {
        product_id: "prod_syrup",
        product_name: "Cough Syrup",
        batch_no: "CS-01",
        expiry_date: "2027-08-31",
        pack_qty: 2,
        loose_qty: 5,
        units_per_pack: 10,
        purchase_rate: 100,
        discount_percent: 10,
        discount_amount: 5,
        gst_percent: 18,
      };

      const calc = purchaseService.calculateLineTotals(line);
      expect(calc.billed_units).toBe(25);
      expect(calc.gross_amount).toBe(250);
      expect(calc.discount_amount).toBe(30);
      expect(calc.taxable_amount).toBe(220);
      expect(calc.total_tax).toBe(39.6);
      expect(calc.total_amount).toBe(259.6);
    });

    it("handles interstate IGST mode when isInterstate flag is true", () => {
      const line: PurchaseLineItemInput = {
        product_id: "prod_inter",
        product_name: "Interstate Device",
        batch_no: "INT-1",
        expiry_date: "2028-01-01",
        pack_qty: 1,
        units_per_pack: 1,
        purchase_rate: 500,
        gst_percent: 18,
      };

      const calc = purchaseService.calculateLineTotals(line, true);
      expect(calc.cgst_amount).toBe(0);
      expect(calc.sgst_amount).toBe(0);
      expect(calc.igst_amount).toBe(90);
      expect(calc.total_tax).toBe(90);
      expect(calc.total_amount).toBe(590);
    });

    it("computes margin percentage against selling rate", () => {
      const line: PurchaseLineItemInput = {
        product_id: "prod_margin",
        product_name: "Margin Item",
        batch_no: "M-01",
        expiry_date: "2027-12-31",
        pack_qty: 1,
        units_per_pack: 1,
        purchase_rate: 80, // landing cost 80
        selling_rate: 100, // selling rate 100
        gst_percent: 0,
      };

      const calc = purchaseService.calculateLineTotals(line);
      // margin = ((100 - 80) / 100) * 100 = 20%
      expect(calc.margin_percent).toBe(20);
    });
  });

  describe("Duplicate Invoice Detection", () => {
    it("detects when the same supplier invoice number is recorded", async () => {
      await sqliteStorage.insertRecord("purchase_documents", "pb_dup", {
        id: "pb_dup",
        external_id: "pb_dup",
        purchase_number: "PUR/2026-27/0007",
        module_key: "purchase",
        supplier_id: "sup_1",
        supplier_name: "Distributor A",
        supplier_invoice_no: "INV-9901",
        purchase_date: "2026-10-01",
        status: "received",
      });

      const dup = await purchaseService.checkDuplicateInvoice("sup_1", "inv-9901");
      expect(dup).not.toBeNull();
      expect(dup?.purchase_number).toBe("PUR/2026-27/0007");

      const notDup = await purchaseService.checkDuplicateInvoice("sup_2", "inv-9901");
      expect(notDup).toBeNull();
    });
  });

  describe("Server-first inward posting (ONL-001)", () => {
    const purchaseReply = (body: any, overrides: Record<string, unknown> = {}) => {
      const items = (body.lines ?? []).map((line: any, idx: number) => ({
        id: 900 + idx,
        ...line,
        pack_qty: line.pack_qty ?? line.qty ?? 0,
      }));

      return {
        ok: true,
        status: 201,
        json: async () => ({
          success: true,
          purchase: {
            id: 501,
            external_id: body.external_id,
            document_number: "PUR/2026-27/0001",
            invoice_number: body.invoice_number,
            supplier_invoice_no: body.supplier_invoice_no ?? body.invoice_number,
            supplier_name: body.supplier_name,
            supplier_id: 44,
            invoice_date: body.invoice_date,
            place_of_supply: body.place_of_supply ?? "Kerala",
            is_interstate: false,
            is_rcm: false,
            itc_eligibility: "eligible",
            subtotal: 100,
            bill_discount: 0,
            freight_charges: 0,
            tax_total: 5,
            cgst_total: 2.5,
            sgst_total: 2.5,
            igst_total: 0,
            cess_total: 0,
            round_off: 0,
            grand_total: 105,
            paid_amount: 0,
            status: "received",
            items,
            ...overrides,
          },
        }),
      } as any;
    };

    let server: ReturnType<typeof vi.fn>;

    const stubServer = () => {
      server = vi.fn(async (input: any, init: any) => {
        const url = String(input);
        if (url.includes("/cancel")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              purchase: { id: 501, document_number: "PUR/2026-27/0001", status: "cancelled" },
            }),
          } as any;
        }
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return purchaseReply(body);
      });
      vi.stubGlobal("fetch", withMasters(server));
      return server;
    };

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("files the bill on the server and mirrors the number the server assigned", async () => {
      stubServer();

      const res = await purchaseService.recordInwardPurchaseBill({
        supplier_id: "sup_apex",
        supplier_name: "Apex Healthcare",
        supplier_invoice_no: "SUP-INV-9902",
        purchase_date: "2026-10-02",
        lines: [
          {
            product_id: "prod_paracetamol",
            product_name: "Paracetamol 500mg",
            batch_no: "PB-02",
            expiry_date: "2027-10-31",
            pack_qty: 5,
            units_per_pack: 10,
            purchase_rate: 20,
            gst_percent: 5,
            mrp: 30,
            selling_rate: 28,
          },
        ],
      });

      expect(res.success).toBe(true);
      expect(res.syncState).toBe("synced");
      expect(res.purchaseNumber).toBe("PUR/2026-27/0001");

      const [, init] = server.mock.calls[0] as any[];
      const sent = JSON.parse(String(init.body));
      // The supplier's bill is the supplier's; the store's number is the server's.
      expect(sent.invoice_number).toBe("SUP-INV-9902");
      expect(sent.purchase_number).toBeUndefined();
      expect(sent.external_id).toBe(res.purchaseId);
      expect(sent.lines).toHaveLength(1);
      expect(sent.lines[0].purchase_rate).toBe(20);
      expect(init.headers["X-Idempotency-Key"]).toBe(res.purchaseId);

      // The local row is the server's answer, not a second book.
      const local = await sqliteStorage.findById<any>("purchase_documents", res.purchaseId);
      expect(local?.purchase_number).toBe("PUR/2026-27/0001");
      expect(local?.sync_state).toBe("synced");
      expect(local?.server_id).toBe("501");

      // Stock and the supplier's balance were moved by the server, not by this till.
      const batches = await productsStore.getBatchesForProduct("prod_paracetamol", false);
      expect(batches).toHaveLength(0);
      const stockTx = await sqliteStorage.findAll<any>("stock_transactions");
      expect(stockTx).toHaveLength(0);
    });

    it("passes batchless lines and their extended fields through to the server", async () => {
      stubServer();

      const res = await purchaseService.recordInwardPurchaseBill({
        supplier_id: "sup_ext",
        supplier_name: "Ext Supplier",
        supplier_invoice_no: "EXT-001",
        purchase_date: "2026-11-02",
        lines: [
          {
            product_id: "prod_ext",
            product_name: "Extended Item",
            batch_no: "",
            mfg_date: "2026-02-01",
            expiry_date: "2028-02-28",
            pack_qty: 1,
            free_qty: 1,
            free_loose_qty: 3,
            units_per_pack: 10,
            purchase_rate: 100,
            mrp: 150,
            hsn_code: "30049099",
            ptr: 98,
            pts: 95,
            ptss: 93,
            selling_rate: 140,
            discount_type: "amount",
            discount_percent: 0,
            discount_amount: 5,
            gst_percent: 12,
          },
        ],
      });

      const [, init] = server.mock.calls[0] as any[];
      const sent = JSON.parse(String(init.body));
      expect(sent.lines[0]).toMatchObject({
        batch_no: "",
        mfg_date: "2026-02-01",
        free_loose_qty: 3,
        hsn_code: "30049099",
        ptr: 98,
        pts: 95,
        ptss: 93,
        discount_type: "amount",
        discount_amount: 5,
        discount_percent: 0,
      });
      expect(res.success).toBe(true);
    });

    it("voids through the server and records the answer, keeping the number", async () => {
      stubServer();

      const res = await purchaseService.recordInwardPurchaseBill({
        supplier_id: "sup_cancel",
        supplier_name: "Cancel Supplier",
        supplier_invoice_no: "CAN-001",
        purchase_date: "2026-10-02",
        lines: [
          {
            product_id: "p_cancel",
            product_name: "Cancel Item",
            batch_no: "CAN-B1",
            expiry_date: "2027-10-31",
            pack_qty: 10,
            units_per_pack: 1,
            purchase_rate: 10,
            gst_percent: 0,
          },
        ],
      });

      const cancelRes = await purchaseService.cancelPurchaseBill(res.purchaseId, "Wrong shipment received");
      expect(cancelRes.success).toBe(true);

      const cancelCall = server.mock.calls.find(([url]) => String(url).includes("/cancel")) as any[];
      expect(String(cancelCall[0])).toContain(`/api/purchases/${encodeURIComponent(res.purchaseId)}/cancel`);
      expect(JSON.parse(String(cancelCall[1].body))).toMatchObject({ reason: "Wrong shipment received" });

      const local = await sqliteStorage.findById<any>("purchase_documents", res.purchaseId);
      expect(local?.status).toBe("cancelled");
      expect(local?.purchase_number).toBe("PUR/2026-27/0001");

      await expect(purchaseService.cancelPurchaseBill(res.purchaseId, "again")).rejects.toThrow(
        "Purchase bill is already cancelled"
      );
    });

    it("refuses to report success when the server says no", async () => {
      vi.stubGlobal(
        "fetch",
        withMasters(
          vi.fn(async () => ({
            ok: false,
            status: 422,
            json: async () => ({
              message: "Supplier invoice #SUP-INV-9902 is already recorded",
              errors: {},
            }),
          })) as any
        )
      );

      await expect(
        purchaseService.recordInwardPurchaseBill({
          supplier_id: "sup_apex",
          supplier_name: "Apex Healthcare",
          supplier_invoice_no: "SUP-INV-9902",
          purchase_date: "2026-10-02",
          lines: [
            {
              product_id: "prod_paracetamol",
              product_name: "Paracetamol 500mg",
              batch_no: "PB-02",
              expiry_date: "2027-10-31",
              pack_qty: 5,
              purchase_rate: 20,
              gst_percent: 5,
            },
          ],
        })
      ).rejects.toThrow(/already recorded/);
    });
  });

  describe("Document Totals — Bill Discount, Freight and Round-off (items 21, 22)", () => {
    it("pro-rates a percent bill discount before tax, adds freight after tax and rounds last", () => {
      const totals = purchaseService.calculateDocumentTotals(
        [
          {
            product_id: "p1",
            product_name: "Line One",
            batch_no: "B1",
            expiry_date: "2028-01-01",
            pack_qty: 1,
            units_per_pack: 10,
            purchase_rate: 100,
            discount_percent: 10,
            gst_percent: 12,
          },
        ],
        false,
        { bill_discount_type: "percent", bill_discount_value: 10, freight_charges: 5 }
      );

      expect(totals.subtotal).toBe(100); // gross before discounts
      expect(totals.discountTotal).toBe(19); // 10 line + 9 bill
      expect(totals.billDiscountAmount).toBe(9);
      expect(totals.taxableSubtotal).toBe(81);
      expect(totals.taxTotal).toBe(9.72);
      expect(totals.roundOff).toBe(0.28);
      expect(totals.grandTotal).toBe(96);
    });

    it("supports a flat bill discount amount", () => {
      const totals = purchaseService.calculateDocumentTotals(
        [
          {
            product_id: "p1",
            product_name: "Line One",
            batch_no: "B1",
            expiry_date: "2028-01-01",
            pack_qty: 1,
            units_per_pack: 1,
            purchase_rate: 100,
            gst_percent: 12,
          },
        ],
        false,
        { bill_discount_type: "amount", bill_discount_value: 10 }
      );

      expect(totals.billDiscountAmount).toBe(10);
      expect(totals.taxableSubtotal).toBe(90);
      expect(totals.roundOff).toBe(0.2);
      expect(totals.grandTotal).toBe(101);
    });

    it("honours a manual round-off instead of auto rounding", () => {
      const totals = purchaseService.calculateDocumentTotals(
        [
          {
            product_id: "p1",
            product_name: "Line One",
            batch_no: "B1",
            expiry_date: "2028-01-01",
            pack_qty: 1,
            units_per_pack: 1,
            purchase_rate: 100,
            gst_percent: 12,
          },
        ],
        false,
        { round_off: 0.28 }
      );

      expect(totals.roundOff).toBe(0.28);
      expect(totals.grandTotal).toBe(112.28);
    });

    it("ignores discount_percent when the line discount type is amount (item 22)", () => {
      const calc = purchaseService.calculateLineTotals({
        product_id: "p2",
        product_name: "Amount Discount Item",
        batch_no: "B2",
        expiry_date: "2028-01-01",
        pack_qty: 2,
        units_per_pack: 1,
        purchase_rate: 100,
        discount_type: "amount",
        discount_percent: 50,
        discount_amount: 20,
        gst_percent: 0,
      });

      expect(calc.discount_amount).toBe(20);
      expect(calc.taxable_amount).toBe(180);
    });
  });
});

describe("purchaseService - inward bills held on the server", () => {
  const serverBill = {
    id: 30,
    external_id: "b8acdb48-99f9-43d3-96d6-01d9125218f4",
    module_key: "purchase",
    invoice_number: "ADH-PB26-27-0008",
    invoice_date: "2026-11-23",
    supplier_id: 4,
    supplier_name: "DEVI PHARMA WELLNESS PVT LTD",
    supplier_invoice_no: "DP-991",
    subtotal: 6518.75,
    tax_total: 782.25,
    grand_total: "7301.00",
    paid_amount: "0.00",
    status: "received",
    created_at: "2026-11-26T10:08:27.000000Z",
    items: [
      {
        id: 44,
        product_id: 12,
        product_name: "Paracetamol 650 Tablet",
        batch_no: "PC-77",
        pack_qty: 5,
        loose_qty: 0,
        units_per_pack: 10,
        purchase_rate: 30,
        gst_percent: 12,
        taxable_amount: 1500,
        total_amount: 1680,
      },
    ],
  };

  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    vi.spyOn(onlineTransactionService, "getEffectiveBaseUrl").mockReturnValue("http://server.test");
    vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({
      "X-Device-Token": "tok-store-7",
      "X-Store-Id": "7",
      "Store-Id": "7",
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const stubFetch = (rows: any[]) => {
    const calls: any[][] = [];
    vi.stubGlobal(
      "fetch",
      withMasters(
        vi.fn(async (...args: any[]) => {
          calls.push(args);
          return { ok: true, json: async () => ({ data: rows }) };
        })
      )
    );
    return calls;
  };

  it("lists a bill this till never recorded, authenticated as this counter", async () => {
    const calls = stubFetch([serverBill]);

    const docs = await purchaseService.getAllPurchaseDocuments();

    expect(String(calls[0][0])).toContain("/api/purchases?");
    expect(String(calls[0][0])).toContain("module=purchases");
    expect(String(calls[0][0])).toContain("store_id=7");
    // Without the token the server answers 401 and the screen cannot tell that from an empty book.
    expect(calls[0][1].headers["X-Device-Token"]).toBe("tok-store-7");

    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({
      id: "b8acdb48-99f9-43d3-96d6-01d9125218f4",
      purchase_number: "ADH-PB26-27-0008",
      supplier_name: "DEVI PHARMA WELLNESS PVT LTD",
      supplier_invoice_no: "DP-991",
      purchase_date: "2026-11-23",
      grand_total: 7301,
      payment_status: "unpaid",
      status: "received",
    });
    expect(docs[0].created_at).toBeGreaterThan(0);
  });

  it("keeps the till's own copy when the server echoes the same bill back", async () => {
    await sqliteStorage.insertRecord("purchase_documents", "pur_local", {
      id: "pur_local",
      external_id: "pur_local",
      purchase_number: "ADH-PB26-27-0008",
      module_key: "purchase",
      supplier_name: "DEVI PHARMA WELLNESS PVT LTD",
      purchase_date: "2026-11-23",
      grand_total: 7301,
      created_at: 1763865600000,
    });
    stubFetch([{ ...serverBill, external_id: "pur_local" }]);

    const docs = await purchaseService.getAllPurchaseDocuments();

    expect(docs).toHaveLength(1);
    expect(docs[0].id).toBe("pur_local");
  });

  it("opens a server-only bill with the lines the server sent", async () => {
    stubFetch([serverBill]);

    const loaded = await purchaseService.getPurchaseBillById("b8acdb48-99f9-43d3-96d6-01d9125218f4");

    expect(loaded).not.toBeNull();
    expect(loaded!.document.purchase_number).toBe("ADH-PB26-27-0008");
    expect(loaded!.items).toHaveLength(1);
    expect(loaded!.items[0].product_name).toBe("Paracetamol 650 Tablet");
    expect(loaded!.charges).toEqual([]);
  });

  it("leaves the local book on screen when the server will not answer", async () => {
    await sqliteStorage.insertRecord("purchase_documents", "pur_off", {
      id: "pur_off",
      purchase_number: "PUR-OFF-1",
      module_key: "purchase",
      supplier_name: "Local Supplier",
      purchase_date: "2026-11-20",
      grand_total: 100,
      created_at: 1763600000000,
    });
    vi.stubGlobal(
      "fetch",
      withMasters(
        vi.fn(async () => {
          throw new Error("network down");
        })
      )
    );

    const docs = await purchaseService.getAllPurchaseDocuments();

    expect(docs.map((d) => d.purchase_number)).toContain("PUR-OFF-1");
  });
});
