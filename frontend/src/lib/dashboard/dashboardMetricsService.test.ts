import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dashboardMetricsService } from "./dashboardMetricsService";
import { sqliteStorage } from "../db/sqliteStorage";
import { memoryCache } from "../data/memoryCache";
import { mastersServer } from "../../test/mastersServer";

/**
 * T3.6 / ONL-001 — the dashboard is the store's figures.
 *
 * Sales, tenders and GST come from the store's metrics door for the window; the latest
 * documents from its bills register; the near-expiry count from its batch register. The
 * till computes nothing from copies of those tables, so a bill rung up at another
 * counter is in the day's totals and an unreadable book is a failed read, not zeros.
 */

const DAY = "2026-12-07";

const ZERO_SLAB = { cgst_amount: 0, sgst_amount: 0, igst_amount: 0, total_tax: 0, taxable_value: 0 };

function serverMetrics(overrides: Record<string, any> = {}) {
  return {
    date_range: { start_date: DAY, end_date: DAY },
    timezone: "Asia/Kolkata",
    net_sales: 800,
    gross_sales: 1000,
    total_returns: 200,
    bills_count: 1,
    returns_count: 1,
    average_ticket: 1000,
    payments: {
      cash: 0,
      upi: 800,
      card: 0,
      bank_transfer: 0,
      credit: 0,
      other: 0,
      digital_total: 800,
      digital_percent: 100,
      total_collected: 800,
    },
    gst: {
      slabs: [
        { rate: 0, ...ZERO_SLAB },
        { rate: 5, taxable_value: 952.38, cgst_amount: 23.81, sgst_amount: 23.81, igst_amount: 0, total_tax: 47.62 },
        { rate: 12, ...ZERO_SLAB },
        { rate: 18, ...ZERO_SLAB },
        { rate: 28, ...ZERO_SLAB },
      ],
      total_taxable: 952.38,
      total_cgst: 23.81,
      total_sgst: 23.81,
      total_igst: 0,
      total_round_off: 0,
      total_tax_accrued: 47.62,
    },
    ...overrides,
  };
}

function billRow(overrides: Record<string, any> = {}) {
  return {
    id: 51,
    module_key: "invoice",
    invoice_number: "INV-26-27-0001",
    invoice_date: `${DAY} 00:00:00`,
    customer_name: "Walk-in Customer",
    grand_total: 1000,
    paid_amount: 1000,
    payment_mode: "Cash",
    status: "issued",
    created_at: `${DAY}T09:00:00`,
    counter_code: "A",
    ...overrides,
  };
}

function stubStore(
  options: {
    metrics?: Record<string, any>;
    metricsStatus?: number;
    metricsMessage?: string;
    bills?: Record<string, any>[];
    batches?: Record<string, any>[];
  } = {}
) {
  const masters = mastersServer({ batches: options.batches ?? [] });
  const calls: Array<{ path: string; query: Record<string, string> }> = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: any, init: any = {}) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const parsed = new URL(url, "http://localhost");
      const method = String(init?.method ?? "GET").toUpperCase();
      const reply = (body: Record<string, unknown>, status = 200) => ({
        ok: status < 400,
        status,
        json: async () => body,
      });

      if (parsed.pathname === "/api/dashboard/metrics") {
        calls.push({ path: parsed.pathname, query: Object.fromEntries(parsed.searchParams.entries()) });
        const status = options.metricsStatus ?? 200;
        if (status >= 400) return reply({ message: options.metricsMessage ?? "Refused." }, status);
        return reply(options.metrics ?? serverMetrics());
      }

      if (parsed.pathname === "/api/invoices" && method === "GET") {
        calls.push({ path: parsed.pathname, query: Object.fromEntries(parsed.searchParams.entries()) });
        const rows = options.bills ?? [];
        return reply({ success: true, data: rows, total: rows.length, last_page: 1, total_store_invoices: rows.length });
      }

      if (parsed.pathname === "/api/held-bills" && method === "GET") {
        return reply({ success: true, held_bills: [] });
      }

      return masters.fetch(input, init);
    })
  );

  return { calls };
}

beforeEach(() => {
  memoryCache.clear();
  vi.spyOn(sqliteStorage, "findAll").mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("DashboardMetricsService reads the store", () => {
  it("shows the store's sales, tenders and GST for the window and reads no bill table", async () => {
    const find = vi.spyOn(sqliteStorage, "findAll").mockResolvedValue([]);
    const { calls } = stubStore();

    const res = await dashboardMetricsService.getDashboardMetrics("custom", DAY, DAY);

    expect(res.grossSales).toBe(1000);
    expect(res.totalReturns).toBe(200);
    expect(res.netSales).toBe(800);
    expect(res.billsIssuedCount).toBe(1);
    expect(res.averageTicket).toBe(1000);
    expect(res.payments.upi).toBe(800);
    expect(res.payments.digitalPercent).toBe(100);
    // The store's zero slabs stay out of quick view; the slab that collected tax is shown.
    expect(res.gst.slabs).toHaveLength(1);
    expect(res.gst.slabs[0]).toMatchObject({ rate: 5, taxableValue: 952.38, totalTax: 47.62 });
    expect(res.gst.totalTaxAccrued).toBe(47.62);

    const metricsCall = calls.find((call) => call.path === "/api/dashboard/metrics");
    expect(metricsCall?.query).toMatchObject({ start_date: DAY, end_date: DAY });
    // The day's figures are the store's rows, never this machine's copies of them.
    expect(find).not.toHaveBeenCalledWith("invoices");
    expect(find).not.toHaveBeenCalledWith("invoice_items");
    expect(find).not.toHaveBeenCalledWith("product_batches");
  });

  it("lists the store's latest documents with returns signed negative", async () => {
    stubStore({
      bills: [
        billRow(),
        billRow({
          id: 52,
          module_key: "credit_note",
          invoice_number: "SR-26-27-0042",
          grand_total: 200,
          paid_amount: 200,
          payment_mode: "UPI",
          created_at: `${DAY}T10:00:00`,
        }),
      ],
    });

    const res = await dashboardMetricsService.getDashboardMetrics("custom", DAY, DAY);

    expect(res.recentDocuments).toHaveLength(2);
    expect(res.recentDocuments[0]).toMatchObject({
      documentNumber: "SR-26-27-0042",
      documentType: "credit_note",
      amount: -200,
      paymentStatus: "paid",
    });
    expect(res.recentDocuments[1]).toMatchObject({
      documentNumber: "INV-26-27-0001",
      documentType: "invoice",
      amount: 1000,
    });
  });

  it("counts near-expiry batches from the store's own batch register", async () => {
    const soon = dashboardMetricsService.formatLocalDate(new Date(Date.now() + 40 * 24 * 60 * 60 * 1000));
    const far = dashboardMetricsService.formatLocalDate(new Date(Date.now() + 90 * 24 * 60 * 60 * 1000));
    stubStore({
      batches: [
        { id: 9001, product_id: 1, batch_no: "BN-01", expiry_date: soon, stock_qty: 15, mrp: 100, selling_rate: 90 },
        { id: 9002, product_id: 2, batch_no: "BN-02", expiry_date: far, stock_qty: 20, mrp: 120, selling_rate: 110 },
        { id: 9003, product_id: 3, batch_no: "BN-03", expiry_date: soon, stock_qty: 0, mrp: 50, selling_rate: 45 },
      ],
    });

    const res = await dashboardMetricsService.getDashboardMetrics("custom", DAY, DAY);

    expect(res.nearExpiry).toMatchObject({ thresholdDays: 60, count: 1 });
  });

  it("fails the read when the store will not answer instead of showing zeros", async () => {
    stubStore({ metricsStatus: 503, metricsMessage: "The store is not answering." });

    await expect(dashboardMetricsService.getDashboardMetrics("custom", DAY, DAY)).rejects.toThrow(
      /store is not answering/i
    );
  });

  it("dates the day on the store calendar, not the UTC one", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-14T19:00:00Z"));
    try {
      const range = dashboardMetricsService.getDateRange("today");
      expect(range.startDate).toBe("2026-11-15");
      expect(range.endDate).toBe("2026-11-15");
    } finally {
      vi.useRealTimers();
    }
  });
});
