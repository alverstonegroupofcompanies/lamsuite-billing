import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { purchaseService, type PurchaseLineItemInput } from "./purchaseService";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { memoryCache } from "../data/memoryCache";
import { onlineTransactionService } from "../sync/onlineTransactionService";
import { storeDeviceService } from "../auth/storeDeviceService";
import { listStorePurchases } from "../data/serverPurchases";
import { purchaseLine, purchaseServer } from "../../test/purchaseServer";

/**
 * The store's book these tests hand over: one pharmacy with two suppliers and one product, so a
 * purchase can be filed, seen, revised and voided without a device database behind it.
 */
const STORE_PARTIES = [
  { id: 4, external_id: "sup_devi", name: "Devi Pharma" },
  { id: 5, external_id: "sup_apex", name: "Apex Healthcare" },
];
const STORE_PRODUCTS = [{ id: 12, external_id: "prod_paracetamol", name: "Paracetamol 650 Tablet" }];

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
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("sees a supplier bill another counter already filed", async () => {
      const server = purchaseServer({
        parties: STORE_PARTIES,
        products: STORE_PRODUCTS,
        purchases: [
          {
            external_id: "pb_other_counter",
            supplier_id: 4,
            supplier_name: "Devi Pharma",
            supplier_invoice_no: "INV-9901",
            document_number: "PUR/2026-27/0007",
            invoice_date: "2026-10-01",
          },
        ],
      });
      server.install();

      const dup = await purchaseService.checkDuplicateInvoice("sup_devi", "inv-9901");

      expect(dup?.purchase_number).toBe("PUR/2026-27/0007");
      // The ask goes to the store's register, naming the supplier by the key this till holds and
      // never a store: the counter's token is the store (R12).
      expect(server.calls[0]).toMatchObject({
        method: "GET",
        path: "/api/purchases",
        query: { module: "purchases", search: "inv-9901", supplier_id: "sup_devi" },
      });
      expect(server.calls[0].query.store_id).toBeUndefined();
    });

    it("does not take the bill being edited for its own duplicate", async () => {
      const server = purchaseServer({
        parties: STORE_PARTIES,
        products: STORE_PRODUCTS,
        purchases: [
          {
            external_id: "pb_self",
            supplier_id: 4,
            supplier_name: "Devi Pharma",
            supplier_invoice_no: "INV-9901",
            document_number: "PUR/2026-27/0007",
          },
        ],
      });
      server.install();

      await expect(purchaseService.checkDuplicateInvoice("sup_devi", "INV-9901", "pb_self")).resolves.toBeNull();
      expect(server.sent("GET", "/api/purchases")).toHaveLength(1);
    });

    it("keeps two suppliers' same invoice number apart", async () => {
      purchaseServer({
        parties: STORE_PARTIES,
        products: STORE_PRODUCTS,
        purchases: [
          {
            external_id: "pb_apex",
            supplier_id: 5,
            supplier_name: "Apex Healthcare",
            supplier_invoice_no: "SHARED-1",
            document_number: "PUR/2026-27/0009",
          },
        ],
      }).install();

      // The register narrows on the supplier, so Devi is free to use the number Apex already filed.
      await expect(purchaseService.checkDuplicateInvoice("sup_devi", "SHARED-1")).resolves.toBeNull();
      const dup = await purchaseService.checkDuplicateInvoice("sup_apex", "SHARED-1");
      expect(dup?.purchase_number).toBe("PUR/2026-27/0009");
    });

    it("lets a voided bill be re-entered", async () => {
      const server = purchaseServer({
        parties: STORE_PARTIES,
        products: STORE_PRODUCTS,
        purchases: [
          {
            external_id: "pb_void",
            supplier_id: 4,
            supplier_name: "Devi Pharma",
            supplier_invoice_no: "INV-9902",
            document_number: "PUR/2026-27/0011",
            status: "cancelled",
          },
        ],
      });
      server.install();

      // The store hands back the void too — the till's own rule is the one that reads `status`.
      await expect(purchaseService.checkDuplicateInvoice("sup_devi", "INV-9902")).resolves.toBeNull();
      expect(server.calls[0].query.status).toBeUndefined();
    });

    it("fails closed when the store will not answer", async () => {
      purchaseServer({
        parties: STORE_PARTIES,
        products: STORE_PRODUCTS,
        refuse: [{ method: "GET", path: "/api/purchases", status: 503 }],
      }).install();

      // A register nobody read is not a register with no duplicate in it.
      await expect(purchaseService.checkDuplicateInvoice("sup_devi", "INV-9901")).rejects.toThrow();
    });
  });

  describe("Server-first inward posting (ONL-001)", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("files the bill on the store and shows the number the store drew", async () => {
      const server = purchaseServer({
        parties: STORE_PARTIES,
        products: STORE_PRODUCTS,
        series: "ADH-PB26-27-",
      });
      server.install();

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
      // The supplier's bill is the supplier's; this store's number is drawn from the store's series.
      expect(res.purchaseNumber).toBe("ADH-PB26-27-0001");

      const [post] = server.sent("POST", "/api/purchases");
      expect(post.body).toMatchObject({
        supplier_name: "Apex Healthcare",
        supplier_id: "sup_apex",
        invoice_number: "SUP-INV-9902",
        supplier_invoice_no: "SUP-INV-9902",
        invoice_date: "2026-10-02",
      });
      expect(post.body?.purchase_number).toBeUndefined();
      expect(post.body?.store_id).toBeUndefined();
      expect(post.body?.external_id).toBe(res.purchaseId);
      expect(post.idempotencyKey).toBe(res.purchaseId);
      expect(post.body?.lines?.[0]).toMatchObject({ product_id: "prod_paracetamol", purchase_rate: 20 });

      // The bill is on the register because the screen reads the store's book — the till kept no copy.
      expect(server.find(res.purchaseId)?.document_number).toBe("ADH-PB26-27-0001");
      expect(await sqliteStorage.findById("purchase_documents", res.purchaseId)).toBeNull();
      expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    });

    it("passes batchless lines and their extended fields through to the store", async () => {
      const server = purchaseServer({
        parties: STORE_PARTIES,
        products: STORE_PRODUCTS,
        series: "ADH-PB26-27-",
      });
      server.install();

      const res = await purchaseService.recordInwardPurchaseBill({
        supplier_id: "sup_devi",
        supplier_name: "Devi Pharma",
        supplier_invoice_no: "EXT-001",
        purchase_date: "2026-11-02",
        lines: [
          {
            product_id: "prod_paracetamol",
            product_name: "Paracetamol 650 Tablet",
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

      expect(res.success).toBe(true);

      const [post] = server.sent("POST", "/api/purchases");
      expect(post.body?.lines?.[0]).toMatchObject({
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
    });

    it("refuses to report success when the store says no", async () => {
      const server = purchaseServer({
        parties: STORE_PARTIES,
        products: STORE_PRODUCTS,
        purchases: [
          {
            external_id: "pb_taken",
            supplier_id: 5,
            supplier_name: "Apex Healthcare",
            supplier_invoice_no: "SUP-INV-9902",
            document_number: "ADH-PB26-27-0004",
          },
        ],
      });
      server.install();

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

      // The store's own duplicate refusal is the reason — the till did not check and then post anyway.
      expect(server.sent("POST", "/api/purchases")).toHaveLength(1);
      expect(server.purchases).toHaveLength(1);
    });

    it("voids through the store, keeps the number, and refuses a second void", async () => {
      const server = purchaseServer({
        parties: STORE_PARTIES,
        products: STORE_PRODUCTS,
        purchases: [
          {
            external_id: "pb_cancel",
            supplier_id: 4,
            supplier_name: "Devi Pharma",
            supplier_invoice_no: "CAN-001",
            document_number: "ADH-PB26-27-0006",
            invoice_date: "2026-10-02",
            grand_total: 105,
          },
        ],
      });
      server.install();

      const res = await purchaseService.cancelPurchaseBill("pb_cancel", "Wrong shipment received");
      expect(res.success).toBe(true);

      const [voidAsk] = server.sent("POST", "/cancel");
      expect(voidAsk.path).toBe("/api/purchases/pb_cancel/cancel");
      expect(voidAsk.body).toMatchObject({ reason: "Wrong shipment received" });
      expect(voidAsk.idempotencyKey).toMatch(/^pc_pb_cancel_/);
      expect(server.find("pb_cancel")).toMatchObject({
        status: "cancelled",
        document_number: "ADH-PB26-27-0006",
      });
      expect(await sqliteStorage.findById("purchase_documents", "pb_cancel")).toBeNull();

      // The guard asks the store, so a bill voided at the other counter is refused here too.
      await expect(purchaseService.cancelPurchaseBill("pb_cancel", "again")).rejects.toThrow(
        "Purchase bill is already cancelled"
      );
    });

    it("has nothing to void when the store has no such bill", async () => {
      const server = purchaseServer({ parties: STORE_PARTIES, products: STORE_PRODUCTS });
      server.install();

      await expect(purchaseService.cancelPurchaseBill("pb_ghost", "Wrong entry")).rejects.toThrow(
        "Purchase bill not found"
      );
      expect(server.sent("POST", "/cancel")).toHaveLength(0);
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


describe("purchaseService - the inward book is the store's", () => {
  const serverBill = {
    external_id: "b8acdb48-99f9-43d3-96d6-01d9125218f4",
    supplier_id: 4,
    supplier_name: "DEVI PHARMA WELLNESS PVT LTD",
    supplier_invoice_no: "DP-991",
    invoice_number: "DP-991",
    document_number: "ADH-PB26-27-0008",
    invoice_date: "2026-11-23",
    subtotal: 6518.75,
    tax_total: 782.25,
    grand_total: "7301.00",
    paid_amount: "0.00",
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
    charges: [
      {
        id: 7,
        seq: 1,
        head_code: "FREIGHT",
        head_name: "Freight",
        treatment: "landed",
        spread_method: "flat",
        amount: "100.00",
        gst_percent: "12.00",
        taxable_amount: "100.00",
        cgst_amount: "6.00",
        sgst_amount: "6.00",
        igst_amount: "0.00",
        total_amount: "112.00",
        allocated_amount: "100.00",
        created_at: "2026-11-26T10:08:27.000000Z",
      },
    ],
  };

  beforeEach(() => {
    getMockDatabase().reset();
    memoryCache.clear();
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

  it("lists a bill this till never recorded, signed as this counter", async () => {
    const server = purchaseServer({
      parties: STORE_PARTIES,
      products: STORE_PRODUCTS,
      purchases: [serverBill],
    });
    server.install();

    const docs = await purchaseService.getAllPurchaseDocuments();

    expect(server.calls[0]).toMatchObject({
      method: "GET",
      path: "/api/purchases",
      query: { module: "purchases", page: "1" },
    });
    // R12: the store is the token, so the ask never names one.
    expect(server.calls[0].query.store_id).toBeUndefined();
    expect((server.fetch.mock.calls[0][1] as any).headers["X-Device-Token"]).toBe("tok-store-7");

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
    // The list is the store's answer, not a copy of it parked on this machine.
    expect(await sqliteStorage.findById("purchase_documents", serverBill.external_id)).toBeNull();
  });

  it("pages the register to its end", async () => {
    const server = purchaseServer({
      parties: STORE_PARTIES,
      products: STORE_PRODUCTS,
      purchases: [
        { external_id: "pb_1", supplier_id: 4, supplier_invoice_no: "P1", document_number: "PB-1" },
        { external_id: "pb_2", supplier_id: 4, supplier_invoice_no: "P2", document_number: "PB-2" },
        { external_id: "pb_3", supplier_id: 4, supplier_invoice_no: "P3", document_number: "PB-3" },
      ],
    });
    server.install();

    const rows = await listStorePurchases({ pageSize: 2 });

    expect(rows.map((row) => row.external_id)).toEqual(["pb_3", "pb_2", "pb_1"]);
    expect(server.calls.map((call) => call.query.page)).toEqual(["1", "2"]);
  });

  it("opens a bill with the lines and the charges the store filed", async () => {
    const server = purchaseServer({
      parties: STORE_PARTIES,
      products: STORE_PRODUCTS,
      purchases: [serverBill],
    });
    server.install();

    const loaded = await purchaseService.getPurchaseBillById("b8acdb48-99f9-43d3-96d6-01d9125218f4");

    expect(loaded).not.toBeNull();
    expect(loaded!.document.purchase_number).toBe("ADH-PB26-27-0008");
    expect(loaded!.items).toHaveLength(1);
    expect(loaded!.items[0].product_name).toBe("Paracetamol 650 Tablet");
    // The store answers money as strings; the charge grid needs numbers.
    expect(loaded!.charges).toHaveLength(1);
    expect(loaded!.charges[0]).toMatchObject({ amount: 100, gst_percent: 12, total_amount: 112 });
    expect(loaded!.charges[0].created_at).toBeGreaterThan(0);
    expect(server.calls[0].path).toBe("/api/purchases/b8acdb48-99f9-43d3-96d6-01d9125218f4");
  });

  it("has no bill to open when the store does not have it", async () => {
    purchaseServer({ parties: STORE_PARTIES, products: STORE_PRODUCTS }).install();

    await expect(purchaseService.getPurchaseBillById("pb_ghost")).resolves.toBeNull();
  });

  it("reports a failed read instead of a store with no purchases", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      })
    );

    // The old screen kept showing this machine's own book here, which is how two counters came to
    // hold different registers.
    await expect(purchaseService.getAllPurchaseDocuments()).rejects.toThrow(/could not be reached/);
  });

  it("takes the last inward price from the store's book", async () => {
    const server = purchaseServer({
      parties: STORE_PARTIES,
      products: STORE_PRODUCTS,
      purchases: [
        {
          external_id: "pb_old",
          supplier_id: 4,
          supplier_name: "Devi Pharma",
          supplier_invoice_no: "DP-OLD",
          document_number: "ADH-PB26-27-0001",
          invoice_date: "2026-10-05",
          items: [purchaseLine({ product_id: 12, purchase_rate: 24, mrp: 30, selling_rate: 28 })],
        },
        {
          external_id: "pb_new",
          supplier_id: 5,
          supplier_name: "Apex Healthcare",
          supplier_invoice_no: "AX-NEW",
          document_number: "ADH-PB26-27-0002",
          invoice_date: "2026-11-05",
          items: [purchaseLine({ product_id: 12, purchase_rate: 34, mrp: 40, selling_rate: 38, discount_percent: 5 })],
        },
      ],
    });
    server.install();

    const hint = await purchaseService.getLastPurchaseForItem("prod_paracetamol");

    expect(hint).toMatchObject({
      rate: 34,
      mrp: 40,
      selling_rate: 38,
      units_per_pack: 10,
      discount_percent: 5,
      gst_percent: 12,
      hsn_code: "30049099",
      purchase_number: "ADH-PB26-27-0002",
      purchase_date: "2026-11-05",
    });

    expect(server.calls[0]).toMatchObject({
      method: "GET",
      path: "/api/till/purchases/last-inward",
      query: { product_id: "prod_paracetamol" },
    });
    expect(server.calls[0].query.store_id).toBeUndefined();
  });

  it("narrows the price hint to the supplier the cashier picked", async () => {
    const server = purchaseServer({
      parties: STORE_PARTIES,
      products: STORE_PRODUCTS,
      purchases: [
        {
          external_id: "pb_devi",
          supplier_id: 4,
          supplier_name: "Devi Pharma",
          supplier_invoice_no: "DP-HINT",
          document_number: "ADH-PB26-27-0003",
          invoice_date: "2026-11-06",
          items: [purchaseLine({ product_id: 12, purchase_rate: 36 })],
        },
        {
          external_id: "pb_apex",
          supplier_id: 5,
          supplier_name: "Apex Healthcare",
          supplier_invoice_no: "AX-HINT",
          document_number: "ADH-PB26-27-0004",
          invoice_date: "2026-11-07",
          items: [purchaseLine({ product_id: 12, purchase_rate: 27 })],
        },
      ],
    });
    server.install();

    const devi = await purchaseService.getLastPurchaseForItem("prod_paracetamol", "sup_devi");

    expect(devi).toMatchObject({ rate: 36, purchase_number: "ADH-PB26-27-0003" });
    expect(server.calls[0].query).toMatchObject({
      product_id: "prod_paracetamol",
      supplier_id: "sup_devi",
    });
  });

  it("gives no price hint for a product this store never bought in", async () => {
    purchaseServer({
      parties: STORE_PARTIES,
      products: STORE_PRODUCTS,
      purchases: [
        {
          external_id: "pb_other",
          supplier_id: 4,
          supplier_name: "Devi Pharma",
          supplier_invoice_no: "DP-OTHER",
          items: [purchaseLine({ product_id: 999, product_name: "Something Else", purchase_rate: 55 })],
        },
      ],
    }).install();

    await expect(purchaseService.getLastPurchaseForItem("prod_paracetamol")).resolves.toBeNull();
  });

  it("revises a bill the store holds and keeps its number", async () => {
    const server = purchaseServer({
      parties: STORE_PARTIES,
      products: STORE_PRODUCTS,
      purchases: [
        {
          external_id: "pb_edit",
          supplier_id: 4,
          supplier_name: "Devi Pharma",
          supplier_invoice_no: "EDIT-1",
          document_number: "ADH-PB26-27-0005",
          invoice_date: "2026-11-10",
          items: [purchaseLine({ product_id: 12, purchase_rate: 30 })],
        },
      ],
    });
    server.install();

    const res = await purchaseService.updatePurchaseBill(
      "pb_edit",
      {
        supplier_id: "sup_devi",
        supplier_name: "Devi Pharma",
        supplier_invoice_no: "EDIT-1",
        purchase_date: "2026-11-10",
        lines: [
          {
            product_id: "prod_paracetamol",
            product_name: "Paracetamol 650 Tablet",
            batch_no: "PC-77",
            expiry_date: "2027-10-31",
            pack_qty: 6,
            units_per_pack: 10,
            purchase_rate: 32,
            gst_percent: 12,
          },
        ],
      },
      "Rate corrected"
    );

    expect(res).toMatchObject({ success: true, purchaseId: "pb_edit", purchaseNumber: "ADH-PB26-27-0005" });

    // The guard reads the store's copy before anything is sent.
    expect(server.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /api/purchases/pb_edit",
      "GET /api/purchases",
      "PUT /api/purchases/pb_edit",
    ]);

    const revise = server.calls[2];
    expect(revise.idempotencyKey).toMatch(/^pe_pb_edit_/);
    expect(revise.body).toMatchObject({ external_id: "pb_edit", id: "pb_edit", invoice_number: "EDIT-1" });
    expect(revise.body?.purchase_number).toBeUndefined();
    expect(revise.body?.lines?.[0]).toMatchObject({ purchase_rate: 32, pack_qty: 6 });
    expect(String(revise.body?.notes)).toContain("Rate corrected");

    // The store's number did not move, and this machine kept no copy of the edit.
    expect(server.find("pb_edit")).toMatchObject({ document_number: "ADH-PB26-27-0005" });
    expect((server.find("pb_edit")?.items as any[])[0].purchase_rate).toBe(32);
    expect(await sqliteStorage.findById("purchase_documents", "pb_edit")).toBeNull();
  });

  it("refuses to revise a bill the store has voided", async () => {
    const server = purchaseServer({
      parties: STORE_PARTIES,
      products: STORE_PRODUCTS,
      purchases: [
        {
          external_id: "pb_void",
          supplier_id: 4,
          supplier_name: "Devi Pharma",
          supplier_invoice_no: "VOID-1",
          document_number: "ADH-PB26-27-0006",
          status: "cancelled",
        },
      ],
    });
    server.install();

    await expect(
      purchaseService.updatePurchaseBill("pb_void", {
        supplier_id: "sup_devi",
        supplier_name: "Devi Pharma",
        supplier_invoice_no: "VOID-1",
        purchase_date: "2026-11-10",
        lines: [
          {
            product_id: "prod_paracetamol",
            product_name: "Paracetamol 650 Tablet",
            batch_no: "PC-77",
            expiry_date: "2027-10-31",
            pack_qty: 1,
            units_per_pack: 10,
            purchase_rate: 32,
            gst_percent: 12,
          },
        ],
      })
    ).rejects.toThrow("Cannot edit a cancelled purchase bill");

    expect(server.sent("PUT", "/api/purchases/pb_void")).toHaveLength(0);
  });

  it("refuses to revise a bill the store does not have", async () => {
    const server = purchaseServer({ parties: STORE_PARTIES, products: STORE_PRODUCTS });
    server.install();

    await expect(
      purchaseService.updatePurchaseBill("pb_ghost", {
        supplier_id: "sup_devi",
        supplier_name: "Devi Pharma",
        supplier_invoice_no: "GHOST-1",
        purchase_date: "2026-11-10",
        lines: [
          {
            product_id: "prod_paracetamol",
            product_name: "Paracetamol 650 Tablet",
            batch_no: "PC-77",
            expiry_date: "2027-10-31",
            pack_qty: 1,
            units_per_pack: 10,
            purchase_rate: 32,
            gst_percent: 12,
          },
        ],
      })
    ).rejects.toThrow("Purchase bill not found");

    expect(server.sent("PUT", "/api/purchases/pb_ghost")).toHaveLength(0);
  });
});
