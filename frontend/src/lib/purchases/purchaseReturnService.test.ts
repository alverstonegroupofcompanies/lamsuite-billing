import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { memoryCache } from "../data/memoryCache";
import { purchaseReturnService, type PurchaseReturnInput } from "./purchaseReturnService";
import { purchaseLine, purchaseRow, purchaseServer } from "../../test/purchaseServer";

/**
 * T3.4 / ONL-001: a debit note is the store's document.
 *
 * The till kept its own `purchase_returns` rows and put them in front of the store's book, so the
 * notes a migration imported or another counter posted arrived after them, a note opened from the
 * device's copy of its lines, and a void asked the store about an id the machine remembered. Every
 * read here goes to the store's purchase doors, and the note the screen shows is the row the store
 * filed — its number, its supplier, its money.
 */

const STORE_PARTIES = [{ id: 4, external_id: "sup_apollo_pr", name: "Apollo Pharma Distributors Pvt Ltd" }];
const STORE_PRODUCTS = [
  { id: 12, external_id: "prod_amx_pr", name: "Amoxicillin 500mg Capsule", gst_percent: 12 },
];

/** 20 units @ ₹60 with 12% GST — the bill the store holds, filed under the till's own key. */
function inwardBill(overrides: Record<string, unknown> = {}) {
  return purchaseRow({
    id: 601,
    external_id: "pb_bill_1",
    supplier_id: 4,
    supplier_name: "Apollo Pharma Distributors Pvt Ltd",
    supplier_gstin: "32AAACA1234B1Z2",
    supplier_invoice_no: "AP-9988",
    invoice_number: "AP-9988",
    document_number: "PUR/2026-27/0001",
    invoice_date: "2026-11-15",
    subtotal: 1200,
    tax_total: 144,
    cgst_total: 72,
    sgst_total: 72,
    igst_total: 0,
    grand_total: 1344,
    status: "received",
    items: [
      purchaseLine({
        product_id: 12,
        product_name: "Amoxicillin 500mg Capsule",
        hsn_code: "2901",
        batch_no: "AMX501",
        expiry_date: "2027-12",
        pack_qty: 20,
        loose_qty: 0,
        units_per_pack: 1,
        purchase_rate: 60,
        gst_percent: 12,
      }),
    ],
    ...overrides,
  });
}

/** A note another counter posted: the store drew its number, so the till has never seen this row. */
function postedNote(overrides: Record<string, unknown> = {}) {
  return purchaseRow({
    id: 77,
    external_id: null,
    module_key: "purchase_return",
    supplier_id: 4,
    supplier_name: "Apollo Pharma Distributors Pvt Ltd",
    supplier_gstin: "32AAACA1234B1Z2",
    supplier_invoice_no: "AP-9988",
    invoice_number: "DN/2026-27/0007",
    document_number: "DN/2026-27/0007",
    invoice_date: "2026-11-19",
    subtotal: 500,
    tax_total: 60,
    cgst_total: 30,
    sgst_total: 30,
    igst_total: 0,
    grand_total: 560,
    status: "completed",
    notes: "Return against AP-9988",
    created_at: "2026-11-19T10:15:00.000000Z",
    updated_at: "2026-11-19T10:15:00.000000Z",
    items: [
      purchaseLine({
        id: 301,
        product_id: 12,
        product_name: "Amoxicillin 500mg Capsule",
        hsn_code: "2901",
        batch_no: "AMX501",
        expiry_date: "2027-12",
        pack_qty: 5,
        loose_qty: 0,
        units_per_pack: 1,
        purchase_rate: 100,
        gst_percent: 12,
        taxable_amount: 500,
      }),
    ],
    ...overrides,
  });
}

function noteInput(overrides: Partial<PurchaseReturnInput> = {}): PurchaseReturnInput {
  return {
    original_purchase_id: "pb_bill_1",
    original_purchase_number: "PUR/2026-27/0001",
    supplier_id: "sup_apollo_pr",
    supplier_name: "Apollo Pharma Distributors Pvt Ltd",
    supplier_gstin: "32AAACA1234B1Z2",
    supplier_invoice_no: "AP-9988",
    settlement_type: "credit_adjust",
    lines: [
      {
        product_id: "prod_amx_pr",
        product_name: "Amoxicillin 500mg Capsule",
        hsn_code: "2901",
        batch_id: "batch_amx_pr1",
        batch_no: "AMX501",
        expiry_date: "2027-12",
        purchased_qty: 20,
        return_qty: 10,
        purchase_rate: 60,
        gst_percent: 12,
        reason: "near_expiry",
      },
    ],
    ...overrides,
  };
}

function stubStore(options: Parameters<typeof purchaseServer>[0] = {}) {
  const store = purchaseServer({
    parties: STORE_PARTIES,
    products: STORE_PRODUCTS,
    series: "PUR/2026-27/",
    dnSeries: "DN/2026-27/",
    purchases: [inwardBill()],
    ...options,
  });
  store.install();

  return store;
}

async function deviceRows(table: string) {
  return await sqliteStorage.findAll(table);
}

describe("purchaseReturnService - the debit note is the store's", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    memoryCache.clear();
    await sqliteStorage.initDatabase();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("files the note on the store and shows the number the store drew", async () => {
    const store = stubStore();

    const res = await purchaseReturnService.createPurchaseReturn(noteInput());

    expect(res.success).toBe(true);
    expect(res.returnNumber).toBe("DN/2026-27/0001");
    expect(res.grandTotal).toBe(672);
    expect(store.find(res.returnId)?.document_number).toBe("DN/2026-27/0001");

    const filed = store.sent("POST", "/api/returns/purchase");
    expect(filed).toHaveLength(1);
    expect(filed[0].idempotencyKey).toMatch(/^pr_/);
    expect(filed[0].body?.external_id).toBe(filed[0].idempotencyKey);
    expect(filed[0].body?.items[0]).toMatchObject({ batch_no: "AMX501", qty: 10, purchase_rate: 60, gst_percent: 12 });

    // The note exists once, on the store. Nothing about it is kept here — no second book for a
    // later counter to disagree with, and no shelf for the till to reverse on its own copy.
    expect(await deviceRows("purchase_returns")).toHaveLength(0);
    expect(await deviceRows("purchase_documents")).toHaveLength(0);
    expect(await deviceRows("stock_transactions")).toHaveLength(0);
  });

  it("names the bill by the row the store answered, not by the key this till holds", async () => {
    // The bill was never on this machine, so the only id the note can carry is the store's.
    expect(await sqliteStorage.findById("purchase_documents", "pb_bill_1")).toBeNull();
    const store = stubStore({ purchases: [inwardBill()] });

    await purchaseReturnService.createPurchaseReturn(noteInput());

    const asked = store.sent("GET", "/api/purchases/pb_bill_1");
    expect(asked).toHaveLength(1);
    expect(asked[0].query).not.toHaveProperty("store_id");

    const sent = store.sent("POST", "/api/returns/purchase")[0].body;
    expect(sent?.original_purchase_id).toBe(601);
    expect(sent?.original_purchase_number).toBe("PUR/2026-27/0001");
  });

  it("shows the supplier and the money the store put on the note", async () => {
    const store = stubStore();

    const res = await purchaseReturnService.createPurchaseReturn(
      noteInput({ supplier_name: "Typed at the counter", supplier_gstin: "00XXXXX0000X0Z0" })
    );

    const opened = await purchaseReturnService.getPurchaseReturnById(res.returnId);
    expect(opened).not.toBeNull();
    // The store takes the party from the bill it reverses, so the screen shows that one.
    expect(opened?.supplier_name).toBe("Apollo Pharma Distributors Pvt Ltd");
    expect(store.find(res.returnId)?.supplier_gstin).toBe("32AAACA1234B1Z2");
    expect(opened?.server_id).toBe(String(store.find(res.returnId)?.id));
    expect(opened?.return_date).toBe(new Date().toISOString().slice(0, 10));
    expect(opened?.lines[0]).toMatchObject({
      product_id: "12",
      batch_no: "AMX501",
      return_qty: 10,
      purchased_qty: 10,
      purchase_rate: 60,
      taxable_amount: 600,
      total_amount: 672,
    });
    expect(opened?.status).toBe("completed");
  });

  it("refuses a note with no goods going back before asking the store", async () => {
    const store = stubStore();

    await expect(
      purchaseReturnService.createPurchaseReturn(
        noteInput({ lines: [{ ...noteInput().lines[0], return_qty: 0 }] })
      )
    ).rejects.toThrow(/must be greater than 0/);
    expect(store.calls).toHaveLength(0);
  });

  it("shows the store's refusal and files nothing", async () => {
    const store = stubStore({ purchases: [inwardBill({ status: "cancelled" })] });

    await expect(purchaseReturnService.createPurchaseReturn(noteInput())).rejects.toThrow(
      /A cancelled inward bill cannot be returned against/
    );
    expect(store.sent("POST", "/api/returns/purchase")).toHaveLength(1);
    expect(store.purchases).toHaveLength(1);
    expect(await deviceRows("purchase_returns")).toHaveLength(0);
  });

  it("asks the store about a bill it does not have rather than inventing an answer", async () => {
    const store = stubStore({ purchases: [] });

    // The store is the one that knows whether a bill exists here; its sentence is what the
    // operator reads, and the till keeps no local bill to fall back to.
    await expect(purchaseReturnService.createPurchaseReturn(noteInput())).rejects.toThrow(
      /could not be found in this store/
    );
    expect(store.sent("POST", "/api/returns/purchase")).toHaveLength(1);
    expect(await deviceRows("purchase_returns")).toHaveLength(0);
  });

  it("voids the note on the store and keeps its number", async () => {
    const store = stubStore();
    const res = await purchaseReturnService.createPurchaseReturn(noteInput());
    const note = store.find(res.returnId);

    const cancelRes = await purchaseReturnService.cancelPurchaseReturn(res.returnId, "Supplier rejected return note");
    expect(cancelRes.success).toBe(true);

    const voided = store.sent("POST", "/api/returns/purchase/");
    expect(voided).toHaveLength(1);
    expect(voided[0].path).toBe(`/api/returns/purchase/${note?.id}/cancel`);
    expect(voided[0].idempotencyKey).toMatch(/^prc_/);
    expect(voided[0].body).toMatchObject({ id: String(note?.id), reason: "Supplier rejected return note" });

    const opened = await purchaseReturnService.getPurchaseReturnById(res.returnId);
    expect(opened?.status).toBe("cancelled");
    expect(opened?.cancellation_reason).toBe("Supplier rejected return note");
    expect(opened?.return_number).toBe("DN/2026-27/0001");
    expect(await deviceRows("purchase_returns")).toHaveLength(0);

    // The second void is refused from the store's row, which is why it costs a read and no write.
    await expect(purchaseReturnService.cancelPurchaseReturn(res.returnId, "again")).rejects.toThrow(
      /already cancelled/
    );
    expect(store.sent("POST", "/api/returns/purchase/")).toHaveLength(1);
  });

  it("refuses to void a note the store has never seen", async () => {
    const store = stubStore();

    await expect(purchaseReturnService.cancelPurchaseReturn("pr_never_posted", "Wrong key")).rejects.toThrow(
      /not found/i
    );
    expect(store.sent("POST", "/api/returns/purchase/")).toHaveLength(0);
  });

  it("requires a cancellation reason before asking the store", async () => {
    const store = stubStore();
    const res = await purchaseReturnService.createPurchaseReturn(noteInput());
    const before = store.calls.length;

    await expect(purchaseReturnService.cancelPurchaseReturn(res.returnId, "  ")).rejects.toThrow(
      /reason is required/
    );
    expect(store.calls).toHaveLength(before);
  });
});

describe("purchaseReturnService - the note register is the store's book", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    memoryCache.clear();
    await sqliteStorage.initDatabase();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lists a note the backend holds and this till never saw", async () => {
    const store = stubStore({ purchases: [inwardBill(), postedNote()] });

    const list = await purchaseReturnService.getPurchaseReturns();

    expect(list.map((r) => r.return_number)).toEqual(["DN/2026-27/0007"]);
    expect(list[0].id).toBe("77");
    expect(list[0].supplier_name).toBe("Apollo Pharma Distributors Pvt Ltd");
    // The store points a note at its bill through the supplier invoice of the bill it reverses.
    expect(list[0].original_purchase_number).toBe("AP-9988");
    expect(list[0].settlement_type).toBe("credit_adjust");
    expect(list[0].created_at).toBeGreaterThan(0);
    // A note line is filed in base units, so the screen cannot read it as a pack.
    expect(list[0].lines[0]).toMatchObject({
      product_name: "Amoxicillin 500mg Capsule",
      batch_no: "AMX501",
      purchased_qty: 5,
      return_qty: 5,
      purchase_rate: 100,
    });

    const asked = store.sent("GET", "/api/purchases");
    expect(asked).toHaveLength(1);
    expect(asked[0].query.module).toBe("purchase_returns");
    expect(asked[0].query).not.toHaveProperty("store_id");
    expect(await deviceRows("purchase_returns")).toHaveLength(0);
  });

  it("shows a note this till posted beside another counter's, newest first", async () => {
    const store = stubStore({ purchases: [inwardBill(), postedNote({ invoice_date: "2026-11-19" })] });

    const filed = await purchaseReturnService.createPurchaseReturn(noteInput());
    const list = await purchaseReturnService.getPurchaseReturns();

    expect(list.map((r) => r.return_number)).toEqual(["DN/2026-27/0001", "DN/2026-27/0007"]);
    expect(list[0].id).toBe(filed.returnId);
    expect(list[0].lines[0].return_qty).toBe(10);
    expect(store.purchases.filter((row) => row.module_key === "purchase_return")).toHaveLength(2);
  });

  it("narrows the register by the supplier the cashier picked", async () => {
    const store = stubStore({
      parties: [...STORE_PARTIES, { id: 9, external_id: "sup_other", name: "Sun Pharma Traders" }],
      purchases: [
        inwardBill(),
        postedNote(),
        postedNote({ id: 78, supplier_id: 9, supplier_name: "Sun Pharma Traders" }),
      ],
    });

    const list = await purchaseReturnService.getPurchaseReturns({ supplierId: "sup_other" });

    // The store resolves the party by the key this till holds, so the note of a supplier the device
    // knows by another id still answers — and no key comparison happens back here.
    const asked = store.sent("GET", "/api/purchases");
    expect(asked[0].query.supplier_id).toBe("sup_other");
    expect(list.map((r) => r.supplier_name)).toEqual(["Sun Pharma Traders"]);

    const stranger = await purchaseReturnService.getPurchaseReturns({ supplierId: "sup_nobody" });
    expect(stranger).toEqual([]);
  });

  it("narrows the register on the screen without asking the store again", async () => {
    const store = stubStore({
      purchases: [
        inwardBill(),
        postedNote(),
        postedNote({ id: 78, invoice_number: "DN/2026-27/0011", document_number: "DN/2026-27/0011" }),
      ],
    });

    const byNumber = await purchaseReturnService.getPurchaseReturns({ searchQuery: "0011" });
    expect(byNumber.map((r) => r.return_number)).toEqual(["DN/2026-27/0011"]);

    // A product name lives on the note's lines, which the store's search column list does not read,
    // so the register is asked whole and filtered here.
    const byProduct = await purchaseReturnService.getPurchaseReturns({ searchQuery: "amoxicillin" });
    expect(byProduct.map((r) => r.return_number)).toEqual(["DN/2026-27/0011", "DN/2026-27/0007"]);
    expect(store.sent("GET", "/api/purchases").every((call) => !call.query.search)).toBe(true);
  });

  it("keeps a cancelled note out of the completed register", async () => {
    stubStore({ purchases: [inwardBill(), postedNote({ status: "cancelled", cancel_reason: "Keyed twice" })] });

    const list = await purchaseReturnService.getPurchaseReturns({ status: "completed" });
    expect(list).toHaveLength(0);

    const voided = await purchaseReturnService.getPurchaseReturns({ status: "cancelled" });
    expect(voided.map((r) => r.return_number)).toEqual(["DN/2026-27/0007"]);
    expect(voided[0].cancellation_reason).toBe("Keyed twice");
  });

  it("filters the notes the store answered by the period on screen", async () => {
    stubStore({
      purchases: [
        inwardBill(),
        postedNote({ invoice_date: "2026-10-05", created_at: "2026-10-05T10:00:00.000000Z" }),
        postedNote({ id: 44, invoice_number: "DN/2026-27/0008", document_number: "DN/2026-27/0008", invoice_date: "2026-11-25", created_at: "2026-11-25T10:00:00.000000Z" }),
      ],
    });

    const list = await purchaseReturnService.getPurchaseReturns({ startDate: "2026-11-01", endDate: "2026-11-30" });

    expect(list.map((r) => r.return_number)).toEqual(["DN/2026-27/0008"]);
    expect(list[0].return_date).toBe("2026-11-25");
  });

  it("fails closed when the store will not answer the register", async () => {
    stubStore({ refuse: [{ method: "GET", path: "/api/purchases", status: 503 }] });

    // A register nobody read is not a register with no notes in it.
    await expect(purchaseReturnService.getPurchaseReturns()).rejects.toThrow();
    expect(await deviceRows("purchase_returns")).toHaveLength(0);
  });

  it("rejects when the store cannot be reached at all", async () => {
    stubStore({ purchases: [inwardBill(), postedNote()] });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      })
    );

    await expect(purchaseReturnService.getPurchaseReturns()).rejects.toThrow(/could not be reached/);
    await expect(purchaseReturnService.getOriginalBills()).rejects.toThrow(/could not be reached/);
  });

  it("opens a note by the store's row id as well as by the key this till filed it under", async () => {
    const store = stubStore({ purchases: [inwardBill(), postedNote({ id: 77, external_id: "prat_import" })] });

    const byKey = await purchaseReturnService.getPurchaseReturnById("prat_import");
    const byId = await purchaseReturnService.getPurchaseReturnById("77");

    expect(byKey?.return_number).toBe("DN/2026-27/0007");
    expect(byId?.id).toBe("prat_import");
    expect(store.sent("GET", "/api/purchases/prat_import")).toHaveLength(1);
    expect(store.sent("GET", "/api/purchases/77")).toHaveLength(1);
    expect(await purchaseReturnService.getPurchaseReturnById("prat_ghost")).toBeNull();
  });

  it("offers the store's inward bills as bills to return against", async () => {
    const store = stubStore({ purchases: [inwardBill(), postedNote()] });

    const bills = await purchaseReturnService.getOriginalBills();

    // The note is a debit, not a bill goods came in on, so it cannot be returned against.
    expect(bills.map((b) => b.purchase_number)).toEqual(["PUR/2026-27/0001"]);
    expect(bills[0].supplier_invoice_no).toBe("AP-9988");
    expect(bills[0].lines).toHaveLength(1);
    expect(bills[0].lines[0]).toMatchObject({ pack_qty: 20, units_per_pack: 1, loose_qty: 0, purchase_rate: 60 });
    expect(store.sent("GET", "/api/purchases")[0].query.module).toBe("purchases");
    expect(await deviceRows("purchase_documents")).toHaveLength(0);
  });

  it("writes no device table from this module", async () => {
    const source = readFileSync(join(process.cwd(), "src/lib/purchases/purchaseReturnService.ts"), "utf8");

    expect(source).not.toContain("sqliteStorage");
    expect(source).not.toContain("../db/");
    expect(source).not.toContain("insertRecord");
    expect(source).not.toContain("updateRecord");
    expect(source).not.toContain("sync_state");
    expect(source).not.toContain("serverActionsBlocked");
  });
});
