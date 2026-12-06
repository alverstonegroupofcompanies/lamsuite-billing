import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryCache } from "../data/memoryCache";
import { supplierLedgerService } from "./supplierLedgerService";
import { purchaseServer, type PurchaseServer, type PurchaseServerOptions } from "../../test/purchaseServer";

/**
 * T3.4 / ONL-001 — what the counter owes a supplier is the store's book.
 *
 * The picker, the statement, the ageing and the payment used to be worked out of this machine's
 * copies of `suppliers`, `purchase_documents`, `supplier_payments` and its own `party_ledger_entries`,
 * so a supplier added at the other counter was missing here and every counter ran its own balance for
 * one account. These tests hold each answer to the door that owns it: the directory, the ledger
 * statement, the inward register and the payment that the store numbers and settles.
 */

const MEDLIFE = {
  id: 101,
  external_id: "sup_101",
  type: "supplier",
  name: "MedLife Distributors",
  phone: "9876543210",
  gstin: "32AAAAA0000A1Z5",
  opening_balance: 1000,
  current_balance: 1000,
  meta: { credit_period_days: 30 },
  is_active: true,
};

const ZENITH = {
  id: 102,
  type: "supplier",
  name: "Zenith Agencies",
  opening_balance: 0,
  current_balance: 0,
  is_active: true,
};

function stubServer(options: PurchaseServerOptions = {}): PurchaseServer {
  const store = purchaseServer({ parties: [MEDLIFE, ZENITH], ...options });
  store.install();

  return store;
}

describe("Supplier ledger and ageing read from the store", () => {
  beforeEach(() => {
    memoryCache.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    memoryCache.clear();
  });

  it("the supplier picker is the store's party book", async () => {
    const store = stubServer({
      parties: [MEDLIFE, ZENITH, { id: 103, type: "customer", name: "Ravi Kumar" }, { id: 104, type: "supplier", name: "Anand Traders", is_active: false }],
    });

    const suppliers = await supplierLedgerService.getAllSuppliers();

    // Ordered by the store's own name index, with the customer and the withdrawn party left out.
    expect(suppliers.map((s) => s.name)).toEqual(["MedLife Distributors", "Zenith Agencies"]);
    expect(suppliers.map((s) => s.id)).toEqual(["101", "102"]);
    expect(suppliers[0]).toMatchObject({
      name: "MedLife Distributors",
      gstin: "32AAAAA0000A1Z5",
      credit_period_days: 30,
      outstanding_balance: 1000,
      is_active: true,
    });
    // The id is the store's row id, which is what a later bill and the ledger door are named by.
    expect(await supplierLedgerService.getSupplierById("101")).toMatchObject({ name: "MedLife Distributors" });
    expect(await supplierLedgerService.getSupplierById("sup_101")).toBeNull();

    // One read of the directory answers all three questions; the machine's own tables were never opened.
    expect(store.sent("GET", "/api/till/masters/parties")).toHaveLength(1);
    expect(store.calls[0].query).toMatchObject({ type: "supplier" });
  });

  it("a directory the store refuses is a failed read, not a shop with no suppliers", async () => {
    stubServer({
      refuse: [{ path: "/api/till/masters/parties", status: 503, body: { message: "The store is not answering." } }],
    });

    await expect(supplierLedgerService.getAllSuppliers()).rejects.toThrow(/not answering/i);
    await expect(supplierLedgerService.getSupplierById("101")).rejects.toThrow(/not answering/i);
    // The ageing list reads the same directory, so it fails with it rather than showing nobody owing.
    await expect(supplierLedgerService.getSupplierAgeingAnalysis()).rejects.toThrow(/not answering/i);
  });

  it("the statement is the store's ledger, and a window only hides rows", async () => {
    stubServer({
      parties: [
        MEDLIFE,
        ZENITH,
        { id: 106, type: "supplier", name: "Other Store Suppliers", opening_balance: 0, current_balance: 0, is_active: true },
      ],
      purchases: [
        {
          id: 7,
          supplier_id: 101,
          supplier_name: "MedLife Distributors",
          supplier_invoice_no: "SUP-77",
          document_number: "PB-0001",
          invoice_date: "2026-10-05",
          grand_total: 5000,
          paid_amount: 1000,
        },
        {
          id: 8,
          module_key: "purchase_return",
          supplier_id: 101,
          supplier_name: "MedLife Distributors",
          document_number: "DN-0001",
          invoice_date: "2026-11-10",
          grand_total: 500,
          paid_amount: 0,
        },
        {
          id: 9,
          module_key: "purchase_order",
          supplier_id: 101,
          supplier_name: "MedLife Distributors",
          document_number: "PO-0001",
          invoice_date: "2026-11-11",
          grand_total: 999,
          paid_amount: 0,
        },
      ],
      supplierPayments: [
        { id: 41, supplier_id: 101, amount: 2000, payment_date: "2026-11-20", document_number: "PAY/2026-27-0004" },
        // Another supplier's receipt has no business on this account.
        { id: 42, supplier_id: 106, amount: 700, payment_date: "2026-11-21", document_number: "PAY/2026-27-0005" },
      ],
    });

    const full = await supplierLedgerService.getSupplierStatement("101");

    expect(full.supplier).toMatchObject({
      id: "101",
      name: "MedLife Distributors",
      credit_period_days: 30,
      opening_balance: 1000,
      outstanding_balance: 1000,
    });
    expect(
      full.entries.map((e) => [e.entry_date, e.reference_type, e.reference_number, e.debit_amount, e.credit_amount, e.running_balance])
    ).toEqual([
      ["2026-10-05", "PURCHASE_BILL", "SUP-77", 0, 5000, 6000],
      ["2026-10-05", "SUPPLIER_PAYMENT", "PAY-PB-0001", 1000, 0, 5000],
      ["2026-11-10", "PURCHASE_RETURN", "DN-0001", 500, 0, 4500],
      ["2026-11-20", "SUPPLIER_PAYMENT", "PAY/2026-27-0004", 2000, 0, 2500],
    ]);
    expect(full.summary).toEqual({
      openingBalance: 1000,
      totalPurchases: 5000,
      totalPayments: 3000,
      totalReturns: 500,
      closingBalance: 2500,
    });

    // A statement opened from 10 November still starts on the balance the earlier documents left.
    const windowed = await supplierLedgerService.getSupplierStatement("101", "2026-11-10");
    expect(windowed.entries.map((e) => e.reference_number)).toEqual(["DN-0001", "PAY/2026-27-0004"]);
    expect(windowed.summary).toEqual({
      openingBalance: 5000,
      totalPurchases: 0,
      totalPayments: 2000,
      totalReturns: 500,
      closingBalance: 2500,
    });

    // A supplier with no documents has its opening balance and nothing else.
    const quiet = await supplierLedgerService.getSupplierStatement("102");
    expect(quiet.entries).toEqual([]);
    expect(quiet.summary.closingBalance).toBe(0);
  });

  it("a party this store does not have has no statement", async () => {
    stubServer();

    await expect(supplierLedgerService.getSupplierStatement("9999")).rejects.toThrow(/no party "9999"/i);
  });

  it("a ledger the store will not read is shown as a failed read", async () => {
    stubServer({
      refuse: [{ path: /\/ledger$/, status: 503, body: { message: "The ledger door is closed." } }],
    });

    await expect(supplierLedgerService.getSupplierStatement("101")).rejects.toThrow(/ledger door/i);
  });

  it("the payment is filed once, and the store's own ledger shows it when read back", async () => {
    const store = stubServer({
      purchases: [
        {
          id: 7,
          supplier_id: 101,
          supplier_name: "MedLife Distributors",
          supplier_invoice_no: "SUP-77",
          document_number: "PB-0001",
          invoice_date: "2026-10-05",
          grand_total: 5000,
          paid_amount: 0,
        },
      ],
    });

    const paid = await supplierLedgerService.recordSupplierPayment({
      supplier_id: "101",
      supplier_name: "MedLife Distributors",
      payment_date: "2026-10-05",
      amount: 4000,
      payment_mode: "Bank Transfer",
      reference_no: "UTR123456",
      purchase_id: "7",
    });

    const [post] = store.sent("POST", "/api/payments/supplier");
    expect(store.sent("POST", "/api/payments/supplier")).toHaveLength(1);
    expect(post.idempotencyKey).toMatch(/^spay_/);
    expect(post.body).toMatchObject({
      supplier_id: "101",
      amount: 4000,
      payment_mode: "Bank Transfer",
      reference_no: "UTR123456",
      payment_date: "2026-10-05",
      // The bill is settled against the store's own row, which the till read before sending.
      allocations: [{ purchase_id: 7, amount: 4000 }],
    });

    // The number and the settled balance are the store's.
    expect(paid).toMatchObject({ success: true, paymentNumber: "PAY/2026-27-0001", outstandingBalance: -3000 });

    const statement = await supplierLedgerService.getSupplierStatement("101");
    expect(
      statement.entries.map((e) => [e.reference_type, e.reference_number, e.debit_amount, e.running_balance])
    ).toEqual([
      ["PURCHASE_BILL", "SUP-77", 0, 6000],
      ["SUPPLIER_PAYMENT", "PAY/2026-27-0001", 4000, 2000],
    ]);
    expect(statement.summary.closingBalance).toBe(2000);
    // The receipt is not counted twice: the bill's paid figure is now wholly explained by the payment.
    expect(statement.summary.totalPayments).toBe(4000);
  });

  it("a payment only settles what the store says still stands on the bill", async () => {
    const store = stubServer({
      purchases: [
        { id: 7, supplier_id: 101, supplier_name: "MedLife Distributors", invoice_number: "PB-0001", document_number: "PB-0001", invoice_date: "2026-10-05", grand_total: 100, paid_amount: 0 },
      ],
    });

    const paid = await supplierLedgerService.recordSupplierPayment({
      supplier_id: "101",
      supplier_name: "MedLife Distributors",
      payment_date: "2026-10-05",
      amount: 400,
      payment_mode: "Cash",
      purchase_id: "7",
    });

    // The till caps the allocation at the store's own outstanding figure, so the bill settles and the
    // rest of the receipt stays on account rather than being guessed at here.
    const [post] = store.sent("POST", "/api/payments/supplier");
    expect(post.body).toMatchObject({ amount: 400, allocations: [{ purchase_id: 7, amount: 100 }] });
    expect(paid.success).toBe(true);

    const bill = store.find(7);
    expect(bill?.paid_amount).toBe(100);
    const statement = await supplierLedgerService.getSupplierStatement("101");
    expect(statement.entries.map((e) => [e.reference_type, e.debit_amount])).toEqual([
      ["PURCHASE_BILL", 0],
      ["SUPPLIER_PAYMENT", 400],
    ]);
    expect(statement.summary.closingBalance).toBe(700);
  });

  it("a payment the store refuses is not filed on this machine either", async () => {
    const store = stubServer({
      purchases: [
        { id: 7, supplier_id: 101, supplier_name: "MedLife Distributors", document_number: "PB-0001", invoice_date: "2026-10-05", grand_total: 100, paid_amount: 0 },
      ],
      refuse: [
        {
          method: "POST",
          path: "/api/payments/supplier",
          status: 422,
          body: { success: false, message: "Allocation of ₹400.00 exceeds the ₹100.00 still open on PB-0001." },
        },
      ],
    });

    await expect(
      supplierLedgerService.recordSupplierPayment({
        supplier_id: "101",
        supplier_name: "MedLife Distributors",
        payment_date: "2026-10-05",
        amount: 400,
        payment_mode: "Cash",
        purchase_id: "7",
      })
    ).rejects.toThrow(/exceeds the ₹100\.00 still open/i);

    expect(store.payments).toHaveLength(0);
    expect(store.find(7)?.paid_amount).toBe(0);
    const statement = await supplierLedgerService.getSupplierStatement("101");
    expect(statement.entries).toHaveLength(1);
    expect(statement.summary.closingBalance).toBe(1100);
  });

  it("ages what the store is still owed by the credit period the panel set", async () => {
    stubServer({
      parties: [
        MEDLIFE,
        { id: 105, type: "supplier", name: "Long Line Suppliers", opening_balance: 0, current_balance: 0, meta: { credit_period_days: 60 }, is_active: true },
      ],
      purchases: [
        // 47 days old on the 1st, 30 credit days: 17 days past due.
        { id: 1, supplier_id: 101, supplier_name: "MedLife Distributors", document_number: "PB-0001", invoice_date: "2026-08-15", grand_total: 1000, paid_amount: 0 },
        // Half settled, so only what stands is owed.
        { id: 2, supplier_id: 101, supplier_name: "MedLife Distributors", document_number: "PB-0002", invoice_date: "2026-06-15", grand_total: 2000, paid_amount: 500 },
        // Inside the credit period, and inside the account of the 60-day supplier.
        { id: 3, supplier_id: 105, supplier_name: "Long Line Suppliers", document_number: "PB-0003", invoice_date: "2026-09-20", grand_total: 900, paid_amount: 0 },
        // Settled, cancelled and an order: none of these is money owed to anybody.
        { id: 4, supplier_id: 101, supplier_name: "MedLife Distributors", document_number: "PB-0004", invoice_date: "2026-06-01", grand_total: 700, paid_amount: 700 },
        { id: 5, supplier_id: 101, supplier_name: "MedLife Distributors", document_number: "PB-0005", invoice_date: "2026-05-01", grand_total: 4000, paid_amount: 0, status: "cancelled" },
        { id: 6, module_key: "purchase_order", supplier_id: 101, supplier_name: "MedLife Distributors", document_number: "PO-0001", invoice_date: "2026-05-02", grand_total: 3000, paid_amount: 0 },
      ],
    });

    const ageing = await supplierLedgerService.getSupplierAgeingAnalysis("2026-10-01");

    expect(ageing.map((row) => row.supplier_id)).toEqual(["101", "105"]);
    const medlife = ageing[0];
    expect(medlife).toMatchObject({
      supplier_name: "MedLife Distributors",
      credit_period_days: 30,
      total_outstanding: 2500,
      current: 0,
      days_1_30: 1000,
      days_31_60: 0,
      days_61_90: 1500,
      days_90_plus: 0,
    });
    // The 60-day account is not overdue merely because the bill is older than thirty days.
    expect(ageing[1]).toMatchObject({ supplier_name: "Long Line Suppliers", credit_period_days: 60, current: 900, days_1_30: 0 });
  });

  it("a supplier raised at the counter comes back as the store's row", async () => {
    const store = stubServer();

    const saved = await supplierLedgerService.upsertSupplier({
      id: "draft_new_vendor",
      name: "  New Vendor  ",
      phone: "9847000111",
      gstin: "32aaacb5678k1z9",
      address: "Bendore ",
      state_code: "29",
      credit_period_days: 45,
      opening_balance: 500,
      is_active: true,
    });

    const [create] = store.sent("POST", "/api/till/masters/parties");
    expect(create).toBeDefined();
    expect(create.idempotencyKey).toMatch(/^party_/);
    // A key this till invented is not the store's row id, so this is a new party rather than an edit.
    expect(create.body).toMatchObject({
      type: "supplier",
      name: "New Vendor",
      gstin: "32AAACB5678K1Z9",
      state_code: "29",
      opening_balance: 500,
      meta: { credit_period_days: 45 },
    });

    expect(saved.id).toBe("103");
    expect(saved.name).toBe("New Vendor");

    // The next read of the directory shows the account the store authored, with its credit days.
    const listed = await supplierLedgerService.getAllSuppliers();
    expect(listed.map((s) => s.name)).toEqual(["MedLife Distributors", "New Vendor", "Zenith Agencies"]);
    expect(listed[1]).toMatchObject({ id: "103", credit_period_days: 45, outstanding_balance: 500 });

    // With the store's own id, the same call edits that row instead of authoring a second one.
    const edited = await supplierLedgerService.upsertSupplier({ ...saved, credit_period_days: 60 });
    expect(edited.id).toBe("103");
    expect(store.sent("PUT", "/api/till/masters/parties/103")).toHaveLength(1);
    expect(await supplierLedgerService.getSupplierById("103")).toMatchObject({ credit_period_days: 60 });
  });
});
