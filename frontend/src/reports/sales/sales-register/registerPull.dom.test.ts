import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../../../lib/db/sqliteStorage";
import { salesMetricsService } from "../../../lib/data-layer/financials/salesMetrics";
import { invoicePullService } from "../../../lib/sync/invoicePullService";
import { salesRegisterReport } from "./index";

/**
 * The register only read the till's own book, so a bill rung on another counter — or
 * written in the panel — was missing until someone opened it once. Opening the report
 * now asks the server for the window first, and an offline till still answers from
 * what it holds.
 */
const pullResult = (ok: boolean) => ({
  ok,
  status: ok ? 200 : 0,
  invoices: [],
  page: 1,
  lastPage: 1,
  total: 0,
  totalStoreInvoices: 0,
  ingested: 0,
  skipped: 0,
  latestUpdatedAt: null,
});

const params = {
  filters: {
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    paymentMode: "all",
    status: "all",
  },
  searchQuery: "",
  pagination: { page: 1, pageSize: 25 },
} as any;

describe("sales register pulls the store's bills before it renders", () => {
  beforeEach(() => {
    getMockDatabase().reset();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("asks the server for the register's own window before reading the local book", async () => {
    const pull = vi
      .spyOn(invoicePullService, "pullServerInvoices")
      .mockResolvedValue(pullResult(false));
    const local = vi.spyOn(salesMetricsService, "getSalesRegisterData").mockResolvedValue({
      rows: [],
      totalCount: 0,
      summary: { totalTaxable: 0, totalCgst: 0, totalSgst: 0, totalIgst: 0, totalTax: 0, totalGrand: 0 },
    } as any);

    await salesRegisterReport.runQuery(params);

    expect(pull).toHaveBeenCalledWith(
      expect.objectContaining({ startDate: "2026-11-01", endDate: "2026-11-30" })
    );
    expect(pull.mock.invocationCallOrder[0]).toBeLessThan(local.mock.invocationCallOrder[0]);
  });

  it("still answers from the local book when the server cannot be asked", async () => {
    vi.spyOn(invoicePullService, "pullServerInvoices").mockRejectedValue(
      new Error("Network access disabled")
    );
    await sqliteStorage.insertRecord("invoices", "inv_local", {
      id: "inv_local",
      module_key: "invoice",
      invoice_number: "LOCAL-1",
      invoice_date: "2026-11-10",
      customer_name: "Walk-in Customer",
      subtotal: 100,
      tax_total: 12,
      grand_total: 112,
      paid_amount: 112,
      payment_mode: "Cash",
      status: "issued",
      created_at: 1700000000000,
    });
    await sqliteStorage.insertRecord("invoice_items", "item_local", {
      id: "item_local",
      invoice_id: "inv_local",
      product_id: "p_1",
      product_name: "Crocin 650",
      qty: 1,
      unit_price: 100,
      gst_percent: 12,
      cgst_amount: 6,
      sgst_amount: 6,
      total_amount: 112,
    });

    const result = await salesRegisterReport.runQuery(params);

    expect(result.rows).toHaveLength(1);
    expect((result.rows[0] as any).invoice_number).toBe("LOCAL-1");
  });
});