import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { supplierLedgerService, type SupplierMaster } from "./supplierLedgerService";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";

/**
 * ONL-001: the server files a supplier payment — its number, the supplier's balance
 * and the bills it settles. These tests hold the till to that contract: one write,
 * and the local rows are only ever a mirror of the answer.
 */
describe("Supplier Ledger & Ageing Service", () => {
  const supplier: SupplierMaster = {
    id: "sup_101",
    name: "MedLife Distributors",
    phone: "9876543210",
    gstin: "32AAAAA0000A1Z5",
    credit_period_days: 30,
    opening_balance: 1000,
    outstanding_balance: 1000,
    is_active: true,
  };

  const paymentReply = (overrides: Record<string, any> = {}) => ({
    success: true,
    payment: {
      id: 501,
      document_number: "PAY/2026-27/0001",
      supplier_id: "sup_101",
      amount: "4000.00",
      payment_mode: "Bank Transfer",
      reference_no: "UTR123456",
      notes: null,
      payment_date: "2026-10-05T00:00:00.000000Z",
      supplier: { id: 101, name: "MedLife Distributors" },
      new_balance: 2000,
      allocations: [],
      unallocated_amount: 4000,
      ...overrides,
    },
  });

  const stubServer = (body: unknown = paymentReply(), status = 201) => {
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

  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    await supplierLedgerService.upsertSupplier(supplier);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("records the payment the server filed and mirrors its balance", async () => {
    await supplierLedgerService.recordPurchaseCredit({
      supplier_id: "sup_101",
      supplier_name: "MedLife Distributors",
      purchase_id: "pb_1",
      purchase_number: "PB-01",
      purchase_date: "2026-10-01",
      amount: 5000,
    });

    const calls = stubServer();

    const payRes = await supplierLedgerService.recordSupplierPayment({
      supplier_id: "sup_101",
      supplier_name: "MedLife Distributors",
      payment_date: "2026-10-05",
      amount: 4000,
      payment_mode: "Bank Transfer",
      reference_no: "UTR123456",
    });
    expect(payRes.success).toBe(true);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/api/payments/supplier");
    const sent = JSON.parse(calls[0].init.body);
    expect(sent).toMatchObject({
      supplier_id: "sup_101",
      amount: 4000,
      payment_mode: "Bank Transfer",
      reference_no: "UTR123456",
      payment_date: "2026-10-05",
    });
    expect(sent.external_id).toMatch(/^spay_/);
    expect(sent.allocations).toBeUndefined();

    // The number, the balance and the row are the server's, not locally numbered.
    const payments = await sqliteStorage.findAll<any>("supplier_payments");
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      id: payRes.paymentId,
      server_id: "501",
      payment_number: "PAY/2026-27/0001",
      amount: 4000,
      payment_date: "2026-10-05",
      sync_state: "synced",
    });

    const storedSupplier = await supplierLedgerService.getSupplierById("sup_101");
    expect(storedSupplier?.outstanding_balance).toBe(2000);

    const stmt = await supplierLedgerService.getSupplierStatement("sup_101");
    expect(stmt.summary.totalPurchases).toBe(5000);
    expect(stmt.summary.totalPayments).toBe(4000);
    expect(stmt.summary.closingBalance).toBe(2000);

    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });

  it("allocates the payment to the bill the server settled", async () => {
    await sqliteStorage.insertRecord("purchase_documents", "pb_1", {
      id: "pb_1",
      server_id: "77",
      supplier_id: "sup_101",
      supplier_name: "MedLife Distributors",
      purchase_number: "PB-01",
      purchase_date: "2026-10-01",
      grand_total: 5000,
      paid_amount: 0,
      payment_status: "unpaid",
      status: "received",
    });

    const calls = stubServer(
      paymentReply({
        new_balance: 6000,
        allocations: [{ id: 9, document_type: "purchase", document_id: 77, document_number: "PB-01", amount: 4000 }],
        unallocated_amount: 0,
      })
    );

    await supplierLedgerService.recordSupplierPayment({
      supplier_id: "sup_101",
      supplier_name: "MedLife Distributors",
      payment_date: "2026-10-05",
      amount: 4000,
      payment_mode: "Bank Transfer",
      purchase_id: "pb_1",
    });

    const sent = JSON.parse(calls[0].init.body);
    expect(sent.allocations).toEqual([{ purchase_id: 77, amount: 4000 }]);

    const doc = await sqliteStorage.findById<any>("purchase_documents", "pb_1");
    expect(doc.paid_amount).toBe(4000);
    expect(doc.payment_status).toBe("partial");

    const storedSupplier = await supplierLedgerService.getSupplierById("sup_101");
    expect(storedSupplier?.outstanding_balance).toBe(6000);
  });

  it("writes nothing when the server refuses the payment", async () => {
    const calls: Array<{ url: string; init: any }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        calls.push({ url: String(url), init });
        return {
          ok: false,
          status: 422,
          json: async () => ({
            success: false,
            error: "VALIDATION_FAILED",
            message: "Allocation of ₹400.00 exceeds the ₹100.00 still open on PB-01.",
          }),
        };
      }),
    );

    await expect(
      supplierLedgerService.recordSupplierPayment({
        supplier_id: "sup_101",
        supplier_name: "MedLife Distributors",
        payment_date: "2026-10-05",
        amount: 400,
        payment_mode: "Cash",
      })
    ).rejects.toThrow(/exceeds/i);

    expect(calls).toHaveLength(1);
    expect(await sqliteStorage.findAll("supplier_payments")).toHaveLength(0);
    expect(await sqliteStorage.findAll("party_ledger_entries")).toHaveLength(0);
    const storedSupplier = await supplierLedgerService.getSupplierById("sup_101");
    expect(storedSupplier?.outstanding_balance).toBe(1000);
  });

  it("calculates ageing buckets accurately", async () => {
    await supplierLedgerService.upsertSupplier({
      id: "sup_ageing",
      name: "Ageing Vendor",
      credit_period_days: 30,
      outstanding_balance: 0,
      is_active: true,
    });

    // Invoice 1: 45 days old (overdue by 15 days -> 1-30 bucket)
    await sqliteStorage.insertRecord("purchase_documents", "doc_1", {
      id: "doc_1",
      purchase_number: "PB-D1",
      supplier_id: "sup_ageing",
      supplier_name: "Ageing Vendor",
      purchase_date: "2026-08-15",
      grand_total: 1000,
      paid_amount: 0,
      payment_status: "unpaid",
      status: "received",
    });

    const ageing = await supplierLedgerService.getSupplierAgeingAnalysis("2026-10-01");
    const supAge = ageing.find((a) => a.supplier_id === "sup_ageing");
    expect(supAge).toBeDefined();
    expect(supAge?.days_1_30).toBe(1000);
    expect(supAge?.total_outstanding).toBe(1000);
  });
});
