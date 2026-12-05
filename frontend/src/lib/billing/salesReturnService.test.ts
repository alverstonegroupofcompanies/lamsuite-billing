import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildReturnableQtyMap,
  salesReturnService,
  toBaseUnits,
  type SalesReturnInput,
} from "./salesReturnService";
import { returnKey } from "./salesReturnPricing";
import { billLine, billRow, billServer, type BillServer, type BillServerOptions } from "../../test/billServer";

/**
 * T3.3 (ONL-001/ONL-002): the store files the credit note.
 *
 * The till used to keep a `sales_returns` book of its own — its own number, its own copy of the
 * server's answer, and its own count of what had already come back. A note raised at another counter
 * was invisible here and a note this device wrote could outlive the store's refusal of it. Every
 * figure in these tests comes from the fake store's doors, and the only write the module makes is
 * the keyed one that files the note.
 */

const ORIGINAL_ID = 70;
const ORIGINAL_KEY = "till-key-INV-2026-0001";
const ORIGINAL_NUMBER = "INV-2026-0001";

function originalBill(overrides: Record<string, unknown> = {}) {
  return billRow({
    id: ORIGINAL_ID,
    external_id: ORIGINAL_KEY,
    invoice_number: ORIGINAL_NUMBER,
    invoice_date: "2026-11-01",
    customer_id: 41,
    customer_name: "Amit Sharma",
    customer_phone: "9876543210",
    subtotal: 100,
    taxable_subtotal: 100,
    discount_total: 0,
    tax_total: 12,
    cgst_total: 6,
    sgst_total: 6,
    grand_total: 112,
    paid_amount: 112,
    place_of_supply: "32-Kerala",
    // Four strips at ₹25, taxed at 12% split in halves — ₹25 of taxable value returns a quarter.
    items: [
      billLine({
        id: 501,
        product_id: "prod_dolo_sr",
        product_name: "Dolo 650 Tablet",
        hsn_code: "30049099",
        batch_no: "DL2601",
        expiry_date: "2027-10",
        qty: 4,
        units_per_pack: 1,
        loose_qty: 0,
        unit_price: 25,
        gst_percent: 12,
        taxable_amount: 100,
        cgst_amount: 6,
        sgst_amount: 6,
        total_amount: 112,
      }),
    ],
    ...overrides,
  });
}

function served(options: BillServerOptions = {}): BillServer {
  const server = billServer({
    ...options,
    bills: options.bills ?? [originalBill()],
    otherwise:
      options.otherwise ??
      (() => new Response(JSON.stringify({ success: true }), { status: 200, headers: { "Content-Type": "application/json" } })),
  });
  server.install();

  return server;
}

function input(overrides: Partial<SalesReturnInput> = {}): SalesReturnInput {
  return {
    original_invoice_id: ORIGINAL_KEY,
    original_invoice_number: ORIGINAL_NUMBER,
    customer_id: "41",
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
        units_per_pack: 1,
        unit_price: 25,
        gst_percent: 12,
        reason: "customer_return",
        condition: "restock",
      },
    ],
    ...overrides,
  };
}

describe("salesReturnService - the store files the credit note", () => {
  let server: BillServer;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("files one keyed write and hands back the number and figures the store filed", async () => {
    server = served();

    const res = await salesReturnService.createSalesReturn(input());

    const writes = server.sent("POST", "/api/returns/sales");
    expect(writes).toHaveLength(1);
    expect(writes[0].idempotencyKey).toMatch(/^sr_/);
    expect(writes[0].body).toMatchObject({
      external_id: writes[0].idempotencyKey,
      original_invoice_id: ORIGINAL_KEY,
      original_invoice_number: ORIGINAL_NUMBER,
      refund_mode: "Cash",
      items: [
        {
          product_id: "prod_dolo_sr",
          batch_no: "DL2601",
          qty: 1,
          units_per_pack: 1,
          // What the screen typed is only a request: the store prices the credit off its own line.
          stock_action: "restock",
        },
      ],
    });
    // DOC-001: the series is drawn by the store when the write commits.
    expect(res.returnNumber).toMatch(/^SR\/2627\/\d{4}$/);
    expect(res.grandTotal).toBe(28);
    const filed = server.find(res.returnNumber)!;
    expect(filed.module_key).toBe("credit_note");
    expect(filed.taxable_subtotal).toBe(25);
    expect(filed.tax_total).toBe(3);
    expect(filed.customer_name).toBe("Amit Sharma");
    expect(filed.original_invoice_number).toBe(ORIGINAL_NUMBER);
    // The note is the store's row read back, so a second screen sees the same thing.
    const read = server.sent("GET", `/api/invoices/${filed.id}`);
    expect(read.length + server.sent("GET", `/api/invoices/${res.returnNumber}`).length).toBeLessThanOrEqual(1);
    // Nothing was written on the device: no mirror row, no tender, no second door.
    expect(server.calls.filter((c) => c.method === "PUT" || c.method === "DELETE")).toHaveLength(0);
    expect(res.syncState).toBe("synced");
  });

  it("tells the store which lines the operator kept off the shelf", async () => {
    server = served();

    await salesReturnService.createSalesReturn(
      input({
        lines: [{ ...input().lines[0], condition: "damaged_discard", reason: "expired" }],
      })
    );

    const note = server.bills.find((row) => row.module_key === "credit_note")!;
    expect(note.items[0].stock_action).toBe("damaged_discard");
    // A discard still credits the money; the store decides the shelf, not the refund.
    expect(note.grand_total).toBe(28);
  });

  it("credits the income ledgers the sale charged, as the store files them", async () => {
    server = served({
      bills: [
        originalBill({
          charges: [
            { id: 12, seq: 1, head_code: "COURIER", head_name: "Courier", amount: 20, taxable_amount: 20, gst_percent: 5, cgst_amount: 1, sgst_amount: 1, total_amount: 22, include_in_assessable: 1 },
          ],
          subtotal: 120,
          grand_total: 134,
          tax_total: 14,
        }),
      ],
    });

    const res = await salesReturnService.createSalesReturn(input());

    const note = server.find(res.returnNumber)!;
    // A quarter of the bill went back, so a quarter of the ₹20 courier does, GST on it included.
    expect(note.charges).toHaveLength(1);
    expect(note.charges[0]).toMatchObject({ head_code: "COURIER", amount: -5, taxable_amount: -5, cgst_amount: -0.25, total_amount: -5.5 });
    expect(res.grandTotal).toBe(22.5);
  });

  it("shows the store's refusal and files nothing", async () => {
    server = served({
      refuse: [
        {
          method: "POST",
          path: "/api/returns/sales",
          status: 422,
          body: { error: "BILL_LOCKED", message: "This bill is being edited at Counter C02." },
        },
      ],
    });

    await expect(salesReturnService.createSalesReturn(input())).rejects.toThrow(
      "This bill is being edited at Counter C02."
    );
    expect(server.bills.filter((row) => row.module_key === "credit_note")).toHaveLength(0);
  });

  it("accepts only what the store says is still returnable", async () => {
    server = served();
    await salesReturnService.createSalesReturn(input());

    // Four more strips: the store has already given credit for one of the four.
    await expect(
      salesReturnService.createSalesReturn(
        input({ lines: [{ ...input().lines[0], return_qty: 4 }] })
      )
    ).rejects.toThrow(/cannot return 4 units of Dolo 650 Tablet\. Only 3 remain returnable/);

    const notes = server.bills.filter((row) => row.module_key === "credit_note");
    expect(notes).toHaveLength(1);
    expect(server.sent("POST", "/api/returns/sales")).toHaveLength(2);
  });

  it("refuses an empty return before it reaches the store", async () => {
    server = served();

    await expect(salesReturnService.createSalesReturn(input({ lines: [] }))).rejects.toThrow(
      "Cannot create sales return without any items"
    );
    expect(server.sent("POST")).toHaveLength(0);
  });

  it("voids the note through the store and keeps its printed number", async () => {
    server = served();
    const { returnId, returnNumber } = await salesReturnService.createSalesReturn(input());

    await salesReturnService.cancelSalesReturn(returnId, "Customer changed their mind");

    const voided = server.find(returnNumber)!;
    const cancel = server.sent("POST", `/api/invoices/${voided.id}/cancel`);
    expect(cancel).toHaveLength(1);
    expect(cancel[0].idempotencyKey).toMatch(/^src_/);
    expect(cancel[0].body).toMatchObject({ reason: "Customer changed their mind" });
    expect(voided.status).toBe("cancelled");
    expect(voided.invoice_number).toBe(returnNumber);
    expect(voided.history.at(-1)).toMatchObject({ action: "cancelled", reason: "Customer changed their mind" });
  });

  it("refuses a void with no reason, and one the store has already cancelled", async () => {
    server = served();
    const { returnId } = await salesReturnService.createSalesReturn(input());

    await expect(salesReturnService.cancelSalesReturn(returnId, "  ")).rejects.toThrow(
      "A cancellation reason is required to cancel a sales return"
    );
    expect(server.sent("POST", "/cancel")).toHaveLength(0);

    await salesReturnService.cancelSalesReturn(returnId, "Entered in error");
    await expect(salesReturnService.cancelSalesReturn(returnId, "Entered in error")).rejects.toThrow(
      "Sales return is already cancelled"
    );
    expect(server.sent("POST", "/cancel")).toHaveLength(1);
  });

  it("says so when the store has no such note, instead of cancelling a local row", async () => {
    server = served();

    await expect(salesReturnService.cancelSalesReturn("sr_never_filed", "Wrong entry")).rejects.toThrow(
      "Sales return not found"
    );
    expect(server.sent("POST", "/cancel")).toHaveLength(0);
  });

  it("converts packs and loose units into base units", () => {
    expect(toBaseUnits(2, 3, 10)).toBe(23);
    expect(toBaseUnits(undefined, undefined, undefined)).toBe(0);
  });

  it("builds returnable base units per product and batch", () => {
    const map = buildReturnableQtyMap(
      [{ product_id: "p1", batch_no: "B1", qty: 2, loose_qty: 0, units_per_pack: 10 }],
      new Map([[returnKey("p1", "B1"), 5]])
    );

    expect(map.get(returnKey("p1", "B1"))).toBe(15);
  });
});

describe("salesReturnService - the note register is the store's list", () => {
  let server: BillServer;

  const filedNote = (overrides: Record<string, unknown> = {}) =>
    billRow({
      id: 88,
      external_id: "sr_other_counter",
      module_key: "credit_note",
      invoice_number: "SR/2627/0005",
      invoice_date: "2026-11-20",
      customer_id: 41,
      customer_name: "Amit Sharma",
      grand_total: 28,
      taxable_subtotal: 25,
      tax_total: 3,
      paid_amount: 28,
      payment_mode: "UPI",
      original_invoice_number: ORIGINAL_NUMBER,
      items: [
        billLine({
          id: 9101,
          product_id: "prod_dolo_sr",
          product_name: "Dolo 650 Tablet",
          batch_no: "DL2601",
          qty: 1,
          units_per_pack: 1,
          total_amount: 28,
          stock_action: "restock",
        }),
      ],
      ...overrides,
    });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists the notes this counter never held, with their lines", async () => {
    server = served({ bills: [originalBill(), filedNote()] });

    const notes = await salesReturnService.getSalesReturns();

    expect(notes.map((n) => n.return_number)).toEqual(["SR/2627/0005"]);
    expect(notes[0].lines[0]).toMatchObject({ product_name: "Dolo 650 Tablet", return_qty: 1, condition: "restock" });
    // The one door, asked as the store's credit-note register.
    const list = server.sent("GET", "/api/invoices");
    expect(list).toHaveLength(1);
    expect(list[0].query).toMatchObject({ module: "credit_notes", per_page: "200", page: "1" });
    expect(list[0].query.store_id).toBeUndefined();
  });

  it("carries the cashier's filters on the request the store answers", async () => {
    server = served({ bills: [originalBill(), filedNote(), filedNote({ id: 89, invoice_number: "SR/2627/0006", status: "cancelled" })] });

    const cancelled = await salesReturnService.getSalesReturns({ status: "cancelled" });
    expect(cancelled.map((n) => n.return_number)).toEqual(["SR/2627/0006"]);
    expect(server.calls.at(-1)!.query).toMatchObject({ module: "credit_notes", status: "cancelled" });

    const upi = await salesReturnService.getSalesReturns({ refundMode: "UPI" });
    expect(upi.length).toBeGreaterThan(0);
    expect(server.calls.at(-1)!.query.payment_mode).toBe("UPI");

    const settled = await salesReturnService.getSalesReturns({ status: "completed" });
    expect(settled.map((n) => n.return_number)).toEqual(["SR/2627/0005"]);
    expect(server.calls.at(-1)!.query.status).toBeUndefined();
  });

  it("pages the register until the store runs out", async () => {
    const many = Array.from({ length: 250 }, (_, index) =>
      filedNote({
        id: 200 + index,
        invoice_number: `SR/2627/${String(index).padStart(4, "0")}`,
        created_at: `2026-11-${String((index % 28) + 1).padStart(2, "0")}T10:00:00.000000Z`,
      })
    );
    server = served({ bills: [originalBill(), ...many] });

    const notes = await salesReturnService.getSalesReturns();

    expect(notes).toHaveLength(250);
    expect(server.sent("GET", "/api/invoices").map((call) => call.query.page)).toEqual(["1", "2"]);
  });

  it("reports a store that will not answer instead of an empty book", async () => {
    server = served({
      bills: [originalBill(), filedNote()],
      refuse: [{ method: "GET", path: "/api/invoices", status: 503, body: { message: "The register is closed for a stock take." } }],
    });

    await expect(salesReturnService.getSalesReturns()).rejects.toThrow("The register is closed for a stock take.");
  });

  it("counts what the store already credited when the screen asks what is left", async () => {
    server = served({ bills: [originalBill(), filedNote(), filedNote({ id: 90, status: "cancelled", invoice_number: "SR/2627/0004" })] });

    const map = await salesReturnService.getReturnedQtyMapForInvoice(ORIGINAL_NUMBER);

    // The cancelled note gave nothing back, so only the live credit reduces the bill.
    expect(map.get(returnKey("prod_dolo_sr", "DL2601"))).toBe(1);
    // The store searches a note by the bill it credits, so the till asks once, narrowly.
    const list = server.sent("GET", "/api/invoices");
    expect(list).toHaveLength(1);
    expect(list[0].query.search).toBe(ORIGINAL_NUMBER);
  });

  it("reads one note back by the key it was filed under, its number, or not at all", async () => {
    server = served({ bills: [originalBill(), filedNote()] });

    expect((await salesReturnService.getSalesReturnById("sr_other_counter"))?.return_number).toBe("SR/2627/0005");
    expect((await salesReturnService.getSalesReturnById("SR/2627/0005"))?.server_id).toBe("88");
    // A goods bill is not a note, and a number the store does not hold is not an error.
    expect(await salesReturnService.getSalesReturnById(ORIGINAL_NUMBER)).toBeNull();
    expect(await salesReturnService.getSalesReturnById("SR-NOPE")).toBeNull();
  });

  it("throws when the store will not say, rather than calling a note missing", async () => {
    server = served({
      bills: [originalBill(), filedNote()],
      refuse: [{ method: "GET", path: /^\/api\/invoices\//, status: 502, body: { message: "The store is not answering." } }],
    });

    await expect(salesReturnService.getSalesReturnById("SR/2627/0005")).rejects.toThrow("The store is not answering.");
  });
});
