import { afterEach, describe, expect, it, vi } from "vitest";
import { readTillReport, reportWindow, runServerReport } from "./serverTillReports";

/**
 * T3.7 / ONL-001 — one door for the counter's reports: the window, the tab's
 * filters and paging go to `GET /api/till-reports/{key}`, and the store's answer
 * comes back in the report framework's shape.
 */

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
        json: async () => (status >= 400 ? body : body),
      };
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the till-reports door", () => {
  it("asks the store for the named report with the window, filters and page", async () => {
    const calls = stubDoor({
      success: true,
      report: "sales-register",
      rows: [{ invoice_number: "INV-1" }],
      total_count: 41,
      summary: { taxable_subtotal: "1000.00", grand_total: 1180 },
      page: 2,
      page_size: 25,
      total_pages: 2,
    });

    const page = await readTillReport("sales-register", {
      from: "2026-11-01",
      to: "2026-11-30",
      q: "dolo",
      sort: "invoice_date",
      dir: "desc",
      page: 2,
      pageSize: 25,
      filters: { status: "issued", payment_mode: "cash" },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe("/api/till-reports/sales-register");
    expect(calls[0].query).toMatchObject({
      from: "2026-11-01",
      to: "2026-11-30",
      q: "dolo",
      sort: "invoice_date",
      dir: "desc",
      page: "2",
      page_size: "25",
      status: "issued",
      payment_mode: "cash",
    });

    expect(page.rows).toEqual([{ invoice_number: "INV-1" }]);
    expect(page.totalCount).toBe(41);
    expect(page.summary).toEqual({ taxable_subtotal: 1000, grand_total: 1180 });
    expect(page.totalPages).toBe(2);
  });

  it("hands a module's runQuery the store's page in the framework's shape", async () => {
    stubDoor({
      success: true,
      rows: [{ invoice_number: "INV-2" }],
      total_count: 1,
      summary: { grand_total: 500 },
      page: 1,
      page_size: 50,
      total_pages: 1,
    });

    const result = await runServerReport(
      "sales-register",
      {
        filters: { date_range: { startDate: "2026-11-01", endDate: "2026-11-30" }, status: "all" },
        pagination: { page: 1, pageSize: 50 },
        sort: { column: "grand_total", direction: "asc" },
        searchQuery: "",
      },
      { status: "all" },
    );

    expect(result.rows).toEqual([{ invoice_number: "INV-2" }]);
    expect(result.totalCount).toBe(1);
    expect(result.summary).toEqual({ grand_total: 500 });
    expect(result.page).toBe(1);
    expect(result.pageSize).toBe(50);
    expect(result.totalPages).toBe(1);
  });

  it("reads both window shapes the modules use", () => {
    expect(reportWindow({ startDate: "2026-01-01", endDate: "2026-01-31" })).toEqual({
      from: "2026-01-01",
      to: "2026-01-31",
    });
    expect(reportWindow({ date_range: { startDate: "2026-02-01", endDate: "2026-02-28" } })).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });
    expect(reportWindow({}, { from: "2026-03-01", to: "2026-03-31" })).toEqual({
      from: "2026-03-01",
      to: "2026-03-31",
    });
  });

  it("fails the report when the store will not answer instead of showing an empty page", async () => {
    stubDoor({ message: "The reports desk is closed." }, 503);

    await expect(
      readTillReport("sales-register", { from: "2026-11-01", to: "2026-11-30" }),
    ).rejects.toThrow(/reports desk is closed/i);
  });
});
