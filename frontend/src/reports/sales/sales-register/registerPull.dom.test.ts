import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { salesRegisterReport } from "./index";
import { dailyCollectionReport } from "../daily-collection";
import { cancelledBillsReport } from "../cancelled-bills";

function stubDoor(body: Record<string, any>, status = 200) {
  const calls: Array<{ path: string; query: Record<string, string> }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: any) => {
      const url = new URL(String(input), "http://localhost");
      calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams.entries()) });
      return {
        ok: status < 400,
        status,
        json: async () => body,
      };
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("sales reports read from /api/till-reports/{key}", () => {
  it("salesRegisterReport sends window, status, payment_mode, search, sort, and paging", async () => {
    const calls = stubDoor({
      success: true,
      report: "sales-register",
      rows: [{ invoice_number: "INV/2627/000001", grand_total: 1180 }],
      total_count: 1,
      summary: { grand_total: 1180 },
      page: 1,
      page_size: 25,
      total_pages: 1,
    });

    const result = await salesRegisterReport.runQuery({
      filters: {
        startDate: "2026-11-01",
        endDate: "2026-11-30",
        paymentMode: "upi",
        status: "issued",
      },
      searchQuery: "INV",
      sort: { column: "invoice_date", direction: "desc" },
      pagination: { page: 1, pageSize: 25 },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe("/api/till-reports/sales-register");
    expect(calls[0].query).toMatchObject({
      from: "2026-11-01",
      to: "2026-11-30",
      payment_mode: "upi",
      status: "issued",
      q: "INV",
      sort: "invoice_date",
      dir: "desc",
      page: "1",
      page_size: "25",
    });
    expect(result.rows).toHaveLength(1);
    expect((result.rows[0] as any).invoice_number).toBe("INV/2627/000001");
  });

  it("salesRegisterReport fails closed when the server rejects", async () => {
    stubDoor({ message: "Server down" }, 503);
    await expect(
      salesRegisterReport.runQuery({
        filters: { startDate: "2026-11-01", endDate: "2026-11-30" },
      }),
    ).rejects.toThrow();
  });

  it("dailyCollectionReport and cancelledBillsReport ask their store doors", async () => {
    const calls = stubDoor({
      success: true,
      rows: [{ category: "Gross Retail Sales", amount: 500 }],
      total_count: 1,
      summary: {},
      page: 1,
      page_size: 50,
      total_pages: 1,
    });

    await dailyCollectionReport.runQuery({
      filters: { startDate: "2026-11-01", endDate: "2026-11-01" },
    });
    await cancelledBillsReport.runQuery({
      filters: { startDate: "2026-11-01", endDate: "2026-11-30" },
    });

    expect(calls.map((c) => c.path)).toEqual([
      "/api/till-reports/daily-collection",
      "/api/till-reports/cancelled-bills",
    ]);
  });

  it("none of the three sales reports reference sqliteStorage, salesMetrics, or invoicePullService", () => {
    for (const rel of [
      "src/reports/sales/sales-register/index.ts",
      "src/reports/sales/daily-collection/index.ts",
      "src/reports/sales/cancelled-bills/index.ts",
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src).not.toContain("sqliteStorage");
      expect(src).not.toContain("salesMetrics");
      expect(src).not.toContain("invoicePullService");
    }
  });
});
