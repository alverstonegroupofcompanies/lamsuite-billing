import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sqliteStorage } from "../db/sqliteStorage";
import {
  salesReturnService,
  toBaseUnits,
  buildReturnableQtyMap,
  type SalesReturnInput,
} from "./salesReturnService";
import { returnKey } from "./salesReturnPricing";
import { onlineTransactionService } from "../sync/onlineTransactionService";
import { storeDeviceService } from "../auth/storeDeviceService";

/**
 * ONL-001: the server files the credit note — its number, its shelf decision, the income
 * ledgers it gives back and the customer's balance. These tests hold the till to that
 * contract: one write, and the local rows are only ever a mirror of the answer.
 */
describe("salesReturnService - the server files the credit note", () => {
  const originalId = "inv_INV-2026-0001";

  const seedOriginal = async (invoiceNumber = "INV-2026-0001") => {
    await sqliteStorage.insertRecord("invoices", originalId, {
      id: originalId,
      external_id: "till-key-INV-2026-0001",
      module_key: "invoice",
      invoice_number: invoiceNumber,
      invoice_date: "2026-11-01",
      customer_name: "Amit Sharma",
      status: "issued",
      subtotal: 107.14,
      taxable_subtotal: 107.14,
      tax_total: 12.86,
      cgst_total: 6.43,
      sgst_total: 6.43,
      grand_total: 120,
      paid_amount: 120,
      place_of_supply: "32-Kerala",
      store_state_code: "32",
    });
    await sqliteStorage.insertRecord("product_batches", "batch_dolo_sr1", {
      id: "batch_dolo_sr1",
      product_id: "prod_dolo_sr",
      batch_no: "DL2601",
      expiry_date: "2027-10",
      stock_qty: 100,
      selling_rate: 30,
    });
  };

  const serverItem = (overrides: Record<string, unknown> = {}) => ({
    id: 9001,
    product_id: "prod_dolo_sr",
    product_name: "Dolo 650 Tablet",
    batch_no: "DL2601",
    expiry_date: "2027-10",
    qty: 1,
    loose_qty: 0,
    units_per_pack: 1,
    unit_price: 30,
    discount_percent: 0,
    discount_amount: 0,
    gst_percent: 12,
    taxable_amount: 26.79,
    cgst_amount: 1.61,
    sgst_amount: 1.6,
    igst_amount: 0,
    total_amount: 30,
    stock_action: "restock",
    ...overrides,
  });

  const returnReply = (overrides: Record<string, unknown> = {}) => ({
    success: true,
    credit_note_number: "SR/2026-27/0007",
    return_id: 512,
    refund_amount: 30,
    invoice: {
      id: 512,
      module_key: "credit_note",
      invoice_number: "SR/2026-27/0007",
      invoice_date: "2026-12-04",
      customer_name: "Amit Sharma",
      customer_phone: "9876543210",
      place_of_supply: "32-Kerala",
      subtotal: 26.79,
      taxable_subtotal: 26.79,
      discount_total: 0,
      tax_total: 3.21,
      cgst_total: 1.61,
      sgst_total: 1.6,
      igst_total: 0,
      cess_total: 0,
      round_off: 0,
      grand_total: 30,
      paid_amount: 30,
      payment_mode: "Cash",
      status: "issued",
      original_invoice_number: "INV-2026-0001",
      original_invoice_id: 77,
      items: [serverItem()],
      charges: [],
    },
    ...overrides,
  });

  const stubServer = (body: unknown = returnReply(), status = 201) => {
    const calls: Array<{ url: string; init: any }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        calls.push({ url: String(url), init });
        return { ok: status < 400, status, json: async () => body };
      }),
    );
    return calls;
  };

  const input = (overrides: Partial<SalesReturnInput> = {}): SalesReturnInput => ({
    original_invoice_id: originalId,
    original_invoice_number: "INV-2026-0001",
    customer_id: "cust_test_sr",
    customer_name: "Amit Sharma",
    refund_mode: "Cash",
    lines: [
      {
        product_id: "prod_dolo_sr",
        product_name: "Dolo 650 Tablet",
        hsn_code: "30049099",
        batch_id: "batch_dolo_sr1",
        batch_no: "DL2601",
        expiry_date: "2027-10",
        sold_qty: 4,
        return_qty: 1,
        unit_price: 30,
        gst_percent: 12,
        reason: "customer_return",
        condition: "restock",
      },
    ],
    ...overrides,
  });

  beforeEach(async () => {
    await sqliteStorage.initDatabase();
    await sqliteStorage.clearTable("sales_returns");
    await sqliteStorage.clearTable("invoices");
    await sqliteStorage.clearTable("invoice_items");
    await sqliteStorage.clearTable("invoice_charges");
    await sqliteStorage.clearTable("stock_transactions");
    await sqliteStorage.clearTable("sync_queue");
    await sqliteStorage.clearTable("product_batches");
    await seedOriginal();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("files the note in one write and mirrors the answer the server gave", async () => {
    const calls = stubServer();

    const res = await salesReturnService.createSalesReturn(input());

    expect(res.success).toBe(true);
    expect(res.returnNumber).toBe("SR/2026-27/0007");
    expect(res.grandTotal).toBe(30);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/api/returns/sales");
    const sent = JSON.parse(calls[0].init.body);
    expect(sent.external_id).toMatch(/^sr_/);
    expect(sent.original_invoice_id).toBe("till-key-INV-2026-0001");
    expect(sent.original_invoice_number).toBe("INV-2026-0001");
    expect(sent.items).toHaveLength(1);
    expect(sent.items[0]).toMatchObject({
      product_id: "prod_dolo_sr",
      batch_no: "DL2601",
      qty: 1,
      loose_qty: 0,
      units_per_pack: 1,
      unit_price: 30,
      gst_percent: 12,
      stock_action: "restock",
    });

    // The till keeps no parallel stock or queue of its own.
    const batch = await sqliteStorage.findById<any>("product_batches", "batch_dolo_sr1");
    expect(batch.stock_qty).toBe(100);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);

    const record = await salesReturnService.getSalesReturnById(res.returnId);
    expect(record).toMatchObject({
      server_id: "512",
      return_number: "SR/2026-27/0007",
      grand_total: 30,
      refund_amount: 30,
      status: "completed",
      original_invoice_number: "INV-2026-0001",
    });
    expect(record?.lines).toHaveLength(1);
    expect(record?.lines[0]).toMatchObject({
      return_qty: 1,
      unit_price: 30,
      condition: "restock",
      reason: "customer_return",
    });

    const mirror = await sqliteStorage.findById<any>("invoices", res.returnId);
    expect(mirror).toMatchObject({
      module_key: "credit_note",
      invoice_number: "SR/2026-27/0007",
      grand_total: 30,
      taxable_subtotal: 26.79,
      paid_amount: 30,
      status: "issued",
    });
    expect(await sqliteStorage.findAll("invoice_items")).toHaveLength(1);
  });

  it("tells the server a discarded line never goes back on the shelf", async () => {
    const calls = stubServer(
      returnReply({
        invoice: {
          ...returnReply().invoice,
          items: [serverItem({ stock_action: "damaged_discard" })],
        },
      }),
    );

    const res = await salesReturnService.createSalesReturn(
      input({
        lines: [
          {
            ...input().lines[0],
            return_qty: 2,
            sold_qty: 2,
            reason: "damaged",
            condition: "damaged_discard",
          },
        ],
      }),
    );

    const sent = JSON.parse(calls[0].init.body);
    expect(sent.items[0].stock_action).toBe("damaged_discard");

    const record = await salesReturnService.getSalesReturnById(res.returnId);
    expect(record?.lines[0].condition).toBe("damaged_discard");
    expect(record?.lines[0].reason).toBe("damaged");

    const batch = await sqliteStorage.findById<any>("product_batches", "batch_dolo_sr1");
    expect(batch.stock_qty).toBe(100);
  });

  it("shows the server's refusal and files nothing", async () => {
    stubServer(
      {
        success: false,
        error: "RETURN_QTY_EXCEEDS",
        message: "Line 1: cannot return 4 units of Dolo 650 Tablet. Only 3 remain returnable.",
      },
      422,
    );

    await expect(
      salesReturnService.createSalesReturn(
        input({ lines: [{ ...input().lines[0], return_qty: 4 }] }),
      ),
    ).rejects.toThrow(/Only 3 remain returnable/);

    expect(await sqliteStorage.findAll("sales_returns")).toHaveLength(0);
    expect(await sqliteStorage.findAll("invoices")).toHaveLength(1);
    expect(await sqliteStorage.findAll("invoice_items")).toHaveLength(0);
  });

  it("refuses an empty return before it reaches the server", async () => {
    const calls = stubServer();

    await expect(
      salesReturnService.createSalesReturn(input({ lines: [] })),
    ).rejects.toThrow(/without any items/);
    await expect(
      salesReturnService.createSalesReturn(input({ lines: [{ ...input().lines[0], return_qty: 0 }] })),
    ).rejects.toThrow(/must be greater than 0/);

    expect(calls).toHaveLength(0);
  });

  it("voids the note through the server and keeps its printed number", async () => {
    const calls = stubServer();
    const created = await salesReturnService.createSalesReturn(input());

    stubServer(
      {
        success: true,
        status: "cancelled",
        message: "Invoice #SR/2026-27/0007 cancelled and batch stock restored.",
        invoice: { ...returnReply().invoice, status: "cancelled" },
      },
      200,
    );

    await salesReturnService.cancelSalesReturn(created.returnId, "Entered in error");

    expect(calls).toHaveLength(1);
    const cancelCall = (globalThis.fetch as any).mock.calls[0];
    expect(String(cancelCall[0])).toContain("/api/invoices/512/cancel");
    expect(JSON.parse(cancelCall[1].body)).toEqual({ id: "512", reason: "Entered in error" });

    const record = await salesReturnService.getSalesReturnById(created.returnId);
    expect(record).toMatchObject({
      status: "cancelled",
      cancellation_reason: "Entered in error",
      return_number: "SR/2026-27/0007",
    });
    const mirror = await sqliteStorage.findById<any>("invoices", created.returnId);
    expect(mirror.status).toBe("cancelled");

    await expect(
      salesReturnService.cancelSalesReturn(created.returnId, "Again"),
    ).rejects.toThrow(/already cancelled/);
  });

  it("refuses a void with no reason before it reaches the server", async () => {
    const calls = stubServer();
    const created = await salesReturnService.createSalesReturn(input());

    await expect(salesReturnService.cancelSalesReturn(created.returnId, "  ")).rejects.toThrow(
      /reason is required/,
    );
    expect(calls).toHaveLength(1);
  });

  it("mirrors the income ledgers the server gave back", async () => {
    const courier = {
      id: 4410,
      external_id: "inv-512-1",
      seq: 1,
      head_code: "COURIER",
      head_name: "Courier Charges Collected",
      sac_code: "996812",
      include_in_assessable: 0,
      place_of_supply: "32-Kerala",
      amount: -50,
      gst_percent: 18,
      taxable_amount: -50,
      cgst_amount: -4.5,
      sgst_amount: -4.5,
      igst_amount: 0,
      cess_amount: 0,
      total_amount: -59,
      allocated_amount: -50,
      source: "return_reversal",
    };
    stubServer(
      returnReply({
        invoice: {
          ...returnReply().invoice,
          taxable_subtotal: 550,
          tax_total: 69,
          cgst_total: 31.5,
          sgst_total: 31.5,
          grand_total: 619,
          paid_amount: 619,
          items: [serverItem({ qty: 5, taxable_amount: 500, cgst_amount: 30, sgst_amount: 30, total_amount: 560 })],
          charges: [courier],
        },
      }),
    );

    const res = await salesReturnService.createSalesReturn(
      input({ lines: [{ ...input().lines[0], sold_qty: 10, return_qty: 5 }] }),
    );

    expect(res.grandTotal).toBe(619);

    const mirror = await sqliteStorage.findById<any>("invoices", res.returnId);
    expect(mirror.grand_total).toBe(619);
    expect(mirror.taxable_subtotal).toBe(550);

    const rows = (await sqliteStorage.findAll<any>("invoice_charges")).filter(
      (row) => row.invoice_id === res.returnId,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      head_code: "COURIER",
      source: "return_reversal",
      amount: -50,
      taxable_amount: -50,
      cgst_amount: -4.5,
      sgst_amount: -4.5,
      total_amount: -59,
    });

    // The sale keeps every rupee it collected.
    const original = await sqliteStorage.findById<any>("invoices", originalId);
    expect(original.grand_total).toBe(120);
  });

  it("converts packs and loose units into base units", () => {
    expect(toBaseUnits(2, 3, 10)).toBe(23);
    expect(toBaseUnits(undefined, undefined, undefined)).toBe(0);
    expect(toBaseUnits(1, 0, 0)).toBe(1);
  });

  it("builds returnable base units per product and batch", () => {
    const items = [
      { product_id: "p1", batch_no: "B1", qty: 3, loose_qty: 2, units_per_pack: 10 },
      { product_id: "p2", batch_no: "B2", qty: 1, loose_qty: 0, units_per_pack: 5 },
    ];
    const returned = new Map([[returnKey("p1", "B1"), 12]]);
    const map = buildReturnableQtyMap(items, returned);
    expect(map.get(returnKey("p1", "B1"))).toBe(20);
    expect(map.get(returnKey("p2", "B2"))).toBe(5);
  });

  it("counts credit notes against the original invoice in base units", async () => {
    await sqliteStorage.insertRecord("invoices", "cn_1", {
      id: "cn_1",
      module_key: "credit_note",
      invoice_number: "CN-100",
      invoice_date: "2026-10-01",
      original_invoice_number: "INV-CN-1",
      status: "issued",
      grand_total: 100,
    });
    await sqliteStorage.insertRecord("invoice_items", "cn_item_1", {
      id: "cn_item_1",
      invoice_id: "cn_1",
      product_id: "prod_dolo_sr",
      product_name: "Dolo 650 Tablet",
      batch_no: "DL2601",
      qty: 1,
      loose_qty: 2,
      units_per_pack: 15,
      unit_price: 30,
    });
    await sqliteStorage.insertRecord("invoices", "cn_cancelled", {
      id: "cn_cancelled",
      module_key: "credit_note",
      invoice_number: "CN-101",
      invoice_date: "2026-10-02",
      original_invoice_number: "INV-CN-1",
      status: "cancelled",
      grand_total: 30,
    });
    await sqliteStorage.insertRecord("invoice_items", "cn_item_cancelled", {
      id: "cn_item_cancelled",
      invoice_id: "cn_cancelled",
      product_id: "prod_dolo_sr",
      product_name: "Dolo 650 Tablet",
      batch_no: "DL2601",
      qty: 1,
      loose_qty: 0,
      units_per_pack: 15,
      unit_price: 30,
    });

    const map = await salesReturnService.getReturnedQtyMapForInvoice("INV-CN-1");
    expect(map.get(returnKey("prod_dolo_sr", "DL2601"))).toBe(17);
  });
});

/**
 * A return only ever lived in the table of the till that typed it: a legacy migration, a note
 * raised at another counter or one posted in the admin panel existed in the backend and nowhere
 * in the till. These cover the read that fixed that.
 */
describe("salesReturnService - credit notes held on the server", () => {
  const serverNote = {
    id: 91,
    external_id: null,
    module_key: "credit_note",
    invoice_number: "CN-1-0042",
    invoice_date: "2026-11-20",
    original_invoice_number: "INV-1-0100",
    customer_name: "Ravi Verma",
    customer_phone: "9812300000",
    subtotal: 300,
    discount_total: 0,
    tax_total: 33.9,
    cgst_total: 16.95,
    sgst_total: 16.95,
    igst_total: 0,
    round_off: 0.1,
    grand_total: -334,
    paid_amount: -334,
    payment_mode: "Cash",
    status: "issued",
    created_at: "2026-11-20T09:30:00.000000Z",
    updated_at: "2026-11-20T09:30:00.000000Z",
    items: [
      {
        id: 501,
        product_id: 12,
        product_name: "Dolo 650 Tablet",
        batch_no: "DL2601",
        expiry_date: "2027-10",
        qty: 10,
        unit_price: 30,
        gst_percent: 12,
        taxable_amount: 267.86,
        cgst_amount: 16.07,
        sgst_amount: 16.07,
        total_amount: 300,
        stock_action: "restock",
      },
    ],
  };

  const untypedNote = {
    ...serverNote,
    id: 92,
    module_key: "",
    invoice_number: "MIG-CN-7",
    created_at: "2026-11-18 08:00:00",
    items: [],
  };

  const asked = (calls: any[][], url: string) => calls.some(([target]) => String(target).includes(url));

  beforeEach(async () => {
    await sqliteStorage.initDatabase();
    await sqliteStorage.clearTable("sales_returns");
    vi.spyOn(onlineTransactionService, "getEffectiveBaseUrl").mockReturnValue("http://server.test");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lists the notes this till never held, with their lines", async () => {
    const calls: any[][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (...args: any[]) => {
        calls.push(args);
        return { ok: true, json: async () => ({ data: [serverNote, untypedNote] }) };
      })
    );

    const list = await salesReturnService.getSalesReturns();

    expect(asked(calls, "/api/invoices?")).toBe(true);
    expect(String(calls[0][0])).toContain("module=credit_notes");
    expect(calls[0][1].headers["X-Store-Id"]).toBeTruthy();
    expect(list.map((r) => r.return_number)).toEqual(["CN-1-0042", "MIG-CN-7"]);

    const note = list[0];
    expect(note.customer_name).toBe("Ravi Verma");
    expect(note.original_invoice_number).toBe("INV-1-0100");
    expect(note.refund_mode).toBe("Cash");
    expect(note.refund_status).toBe("paid");
    expect(note.created_at).toBeGreaterThan(0);
    expect(note.lines).toHaveLength(1);
    expect(note.lines[0]).toMatchObject({
      product_name: "Dolo 650 Tablet",
      batch_no: "DL2601",
      return_qty: 10,
      unit_price: 30,
      condition: "restock",
      reason: "customer_return",
    });
  });

  it("authenticates the note read with this workstation's device token", async () => {
    // The till routes answer 401 without it, and a silent 401 is indistinguishable from a store
    // that has no credit notes — which is how the merged list first shipped looking empty.
    vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({
      "X-Device-Token": "tok-store-7",
      "X-Store-Id": "7",
      "Store-Id": "7",
    });
    const calls: any[][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (...args: any[]) => {
        calls.push(args);
        return { ok: true, json: async () => ({ data: [serverNote] }) };
      })
    );

    const list = await salesReturnService.getSalesReturns();

    expect(list.map((r) => r.return_number)).toEqual(["CN-1-0042"]);
    expect(calls[0][1].headers["X-Device-Token"]).toBe("tok-store-7");
    expect(String(calls[0][0])).toContain("store_id=7");
  });

  it("keeps the till's own copy of a note the server also holds", async () => {
    await sqliteStorage.insertRecord("sales_returns", "sret_1", {
      id: "sret_1",
      return_number: "CN-1-0042",
      return_date: "2026-11-20",
      return_time: "09:30:00",
      customer_name: "Ravi Verma",
      lines: [
        {
          id: "sret_1_line",
          return_id: "sret_1",
          product_id: "prod_dolo_sr",
          product_name: "Dolo 650 Tablet",
          batch_id: "batch_dolo_sr1",
          batch_no: "DL2601",
          sold_qty: 10,
          return_qty: 10,
          unit_price: 30,
          gst_percent: 12,
          reason: "damaged",
          condition: "damaged_discard",
          discount_amount: 0,
          taxable_amount: 300,
          cgst_amount: 16.07,
          sgst_amount: 16.07,
          igst_amount: 0,
          total_amount: 334,
        },
      ],
      subtotal: 300,
      discount_total: 0,
      tax_total: 34,
      cgst_total: 17,
      sgst_total: 17,
      igst_total: 0,
      round_off: 0,
      grand_total: 334,
      refund_amount: 334,
      refund_mode: "Cash",
      refund_status: "paid",
      status: "completed",
      created_at: 1763600000000,
      updated_at: 1763600000000,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ data: [{ ...serverNote, external_id: "sret_1" }] }),
      }))
    );

    const list = await salesReturnService.getSalesReturns();

    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("sret_1");
    expect(list[0].lines[0].reason).toBe("damaged");
  });

  it("still answers from the local book when the server will not reply", async () => {
    await sqliteStorage.insertRecord("sales_returns", "sret_offline", {
      id: "sret_offline",
      return_number: "CN-OFF-1",
      return_date: "2026-11-25",
      return_time: "10:00:00",
      customer_name: "Walk-in Customer",
      lines: [],
      subtotal: 0,
      discount_total: 0,
      tax_total: 0,
      cgst_total: 0,
      sgst_total: 0,
      igst_total: 0,
      round_off: 0,
      grand_total: 10,
      refund_amount: 10,
      refund_mode: "Cash",
      refund_status: "paid",
      status: "completed",
      created_at: 1763900000000,
      updated_at: 1763900000000,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      })
    );

    const list = await salesReturnService.getSalesReturns();

    expect(list.map((r) => r.return_number)).toEqual(["CN-OFF-1"]);
  });
});
