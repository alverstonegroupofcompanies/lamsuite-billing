import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { companySettingsService } from "../settings/companySettingsService";
import {
  purchaseReturnService,
  type PurchaseReturnInput,
  type PurchaseReturnLineInput,
} from "./purchaseReturnService";
import { isFullyReversed, reversalPolicy, reversibleAmount } from "./chargeReversal";

/**
 * CR-C charge reversal after ONL-001. The debit note is priced by the server — the share of
 * freight, packing and expensed charges the returned line takes with it (PUR-003), derived
 * from the notes the server already holds (PUR-015), and the batch valued back towards the
 * supplier's rate (PUR-011). The till sends the goods going back and mirrors the credit the
 * server answered; it posts no charge reversal, expense credit or landed-cost move of its own.
 */

const lineA: PurchaseReturnLineInput = {
  product_id: "prod_crs_a",
  product_name: "CRS Product A",
  batch_no: "CRS-A",
  expiry_date: "2027-12-31",
  purchased_qty: 100,
  return_qty: 50,
  purchase_rate: 100,
  gst_percent: 12,
  reason: "excess",
};

const BILL_NUMBER = "PUR/2026-27/0001";
const INVOICE_NUMBER = "CRS-SUP-0001";

function returnReply(body: any, overrides: Record<string, unknown> = {}) {
  const items = (body.items ?? []).map((line: any, idx: number) => ({
    id: 900 + idx,
    product_id: line.product_id,
    product_name: line.product_name,
    batch_no: line.batch_no,
    qty: line.qty,
    units_per_pack: line.units_per_pack ?? 1,
    purchase_rate: line.purchase_rate,
    gst_percent: line.gst_percent,
    taxable_amount: 5000,
    cgst_amount: 45,
    sgst_amount: 45,
    igst_amount: 0,
    cess_amount: 0,
    total_amount: 5010,
  }));

  return {
    ok: true,
    status: 201,
    json: async () => ({
      success: true,
      return_number: "DN/2026-27/0001",
      purchase_return: {
        id: 77,
        external_id: body.external_id,
        document_number: "DN/2026-27/0001",
        invoice_number: "DN/2026-27/0001",
        invoice_date: "2026-11-20",
        supplier_name: body.supplier_name,
        supplier_gstin: body.supplier_gstin,
        supplier_invoice_no: body.supplier_invoice_no,
        subtotal: 5000,
        tax_total: 510,
        cgst_total: 255,
        sgst_total: 255,
        igst_total: 0,
        cess_total: 0,
        round_off: 0,
        grand_total: 5010,
        status: "completed",
        items,
        ...overrides,
      },
    }),
  } as any;
}

let server: ReturnType<typeof vi.fn>;

function stubServer(create: (body: any) => any = (body) => returnReply(body)) {
  server = vi.fn(async (input: any, init: any) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/cancel")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          purchase: { id: 77, external_id: body.id, invoice_number: "DN/2026-27/0001", status: "cancelled" },
        }),
      } as any;
    }
    return create(body);
  });
  vi.stubGlobal("fetch", server);
  return server;
}

async function seedBill() {
  // The bill was filed by the server; the till keeps its mirror with the server's id, which is
  // the id a note must return against.
  await sqliteStorage.insertRecord("purchase_documents", "pb_bill_1", {
    id: "pb_bill_1",
    server_id: "601",
    external_id: "pb_bill_1",
    module_key: "purchase",
    purchase_number: BILL_NUMBER,
    supplier_id: "sup_crs",
    supplier_name: "CRS Distributors",
    supplier_invoice_no: INVOICE_NUMBER,
    purchase_date: "2026-11-15",
    status: "received",
    grand_total: 11200,
    created_at: Date.now(),
  });
}

function noteInput(lines: PurchaseReturnLineInput[] = [lineA]): PurchaseReturnInput {
  return {
    original_purchase_id: "pb_bill_1",
    original_purchase_number: BILL_NUMBER,
    supplier_id: "sup_crs",
    supplier_name: "CRS Distributors",
    supplier_gstin: "32AAACA1234B1Z2",
    supplier_invoice_no: INVOICE_NUMBER,
    settlement_type: "credit_adjust",
    lines,
  };
}

describe("Purchase charge reversal on the server (PUR-003, PUR-011, PUR-015, ONL-001)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    await companySettingsService.loadSettings();
    await seedBill();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the goods back against the bill's server id and mirrors the server's credit", async () => {
    stubServer();

    const result = await purchaseReturnService.createPurchaseReturn(noteInput());

    expect(server).toHaveBeenCalledTimes(1);
    const [url, init] = server.mock.calls[0] as any[];
    expect(String(url)).toContain("/api/returns/purchase");
    expect(init.method).toBe("POST");

    const sent = JSON.parse(String(init.body));
    expect(sent.original_purchase_id).toBe("601");
    expect(sent.original_purchase_number).toBe(BILL_NUMBER);
    expect(sent.items).toHaveLength(1);
    expect(sent.items[0]).toMatchObject({ batch_no: "CRS-A", qty: 50, purchase_rate: 100, gst_percent: 12 });
    // The credit the note carries is the server's to derive: no charge set, no payable answer.
    expect(sent).not.toHaveProperty("charges");
    expect(sent).not.toHaveProperty("in_payable");

    expect(result.returnNumber).toBe("DN/2026-27/0001");
    expect(result.grandTotal).toBe(5010);

    const mirror = await sqliteStorage.findById<any>("purchase_returns", result.returnId);
    expect(mirror).toMatchObject({
      server_id: "77",
      return_number: "DN/2026-27/0001",
      grand_total: 5010,
      status: "completed",
    });
    expect(mirror.lines).toHaveLength(1);
    expect(mirror.lines[0]).toMatchObject({ return_qty: 50, purchase_rate: 100 });

    // No second reversal book: the till posts no charge rows, allocations, expense credit or
    // landed-cost move — the server moved all of it.
    expect(await sqliteStorage.findAll("purchase_charges")).toHaveLength(0);
    expect(await sqliteStorage.findAll("purchase_charge_allocations")).toHaveLength(0);
    expect(await sqliteStorage.findAll("expenses")).toHaveLength(0);
    expect(await sqliteStorage.findAll("product_batches")).toHaveLength(0);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
  });

  it("mirrors whatever credit the server derived under either store policy", async () => {
    // A sunk store reverses nothing, so the same wire carries a smaller note; the till shows
    // the server's figure rather than computing one from its own policy.
    stubServer((body) => returnReply(body, { subtotal: 5000, tax_total: 600, grand_total: 5600 }));

    const result = await purchaseReturnService.createPurchaseReturn(noteInput());
    expect(result.grandTotal).toBe(5600);

    const mirror = await sqliteStorage.findById<any>("purchase_returns", result.returnId);
    expect(mirror.grand_total).toBe(5600);
    expect(JSON.parse(String(server.mock.calls[0][1].body))).not.toHaveProperty("charges");
  });

  it("voids the note on the server and keeps its number", async () => {
    stubServer();
    const { returnId } = await purchaseReturnService.createPurchaseReturn(noteInput());

    const result = await purchaseReturnService.cancelPurchaseReturn(returnId, "Wrong batch keyed");
    expect(result.success).toBe(true);

    const [url, init] = server.mock.calls[1] as any[];
    expect(String(url)).toContain("/api/returns/purchase/77/cancel");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ id: "77", reason: "Wrong batch keyed" });

    const mirror = await sqliteStorage.findById<any>("purchase_returns", returnId);
    expect(mirror.status).toBe("cancelled");
    expect(mirror.cancellation_reason).toBe("Wrong batch keyed");
    // A cancelled note keeps the number it was filed under.
    expect(mirror.return_number).toBe("DN/2026-27/0001");

    await expect(purchaseReturnService.cancelPurchaseReturn(returnId, "again")).rejects.toThrow(
      /already cancelled/
    );
    expect(server).toHaveBeenCalledTimes(2);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
  });

  it("shows the server's refusal and mirrors nothing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 422,
        json: async () => ({
          message: "Return quantity 120 exceeds the 100 units received on batch CRS-A",
          errors: {},
        }),
      })) as any
    );

    await expect(
      purchaseReturnService.createPurchaseReturn(noteInput([{ ...lineA, return_qty: 120 }]))
    ).rejects.toThrow(/exceeds the 100 units/);

    expect(await sqliteStorage.findAll("purchase_returns")).toHaveLength(0);
    expect(await sqliteStorage.findAll("purchase_charges")).toHaveLength(0);
  });
});

describe("Charge money primitives (PUR-003, PUR-011, PUR-016)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    await companySettingsService.loadSettings();
  });

  it("pays back what a charge put on stock, or the non-creditable cost of an expensed one", () => {
    expect(reversibleAmount({ allocated_amount: 500 })).toBe(500);
    expect(reversibleAmount({ allocated_amount: 0, treatment: "expense", itc_eligibility: "blocked", taxable_amount: 200, cgst_amount: 18, sgst_amount: 18 })).toBe(236);
    expect(reversibleAmount({ allocated_amount: 0, treatment: "expense", itc_eligibility: "eligible", taxable_amount: 200, cgst_amount: 18, sgst_amount: 18 })).toBe(200);
    expect(reversibleAmount({ allocated_amount: 0, treatment: "add_to_cost" })).toBe(0);
  });

  it("calls a charge fully reversed only when its money is all back", () => {
    expect(isFullyReversed({ allocated_amount: 500, reversed_amount: 500 })).toBe(true);
    expect(isFullyReversed({ allocated_amount: 500, reversed_amount: 499.99 })).toBe(false);
    expect(isFullyReversed({ allocated_amount: 0, treatment: "expense", itc_eligibility: "blocked", taxable_amount: 200, cgst_amount: 18, sgst_amount: 18, reversed_amount: 236 })).toBe(true);
  });

  it("reads the store's own reversal rule, defaulting to proportional", async () => {
    expect(await reversalPolicy()).toBe("proportional");
    await companySettingsService.saveLocalSettings({ purchase_charges: { reverse_on_return: "sunk" } });
    expect(await reversalPolicy()).toBe("sunk");
  });
});
