import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fastMovingStockReport } from "./fast-moving-stock";
import { lowStockReorderReport } from "./low-stock-reorder";
import { nearExpiryReport } from "./near-expiry";
import { slowDeadStockReport } from "./slow-dead-stock";
import { stockMovementLedgerReport } from "./stock-movement-ledger";
import { stockSummaryReport } from "./stock-summary";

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

describe("Inventory reports read from /api/till-reports/{key}", () => {
  it("forwards window (with today default for snapshots) and filters for all 6 reports", async () => {
    const calls = stubDoor({
      success: true,
      rows: [{ product_name: "Crocin" }],
      total_count: 1,
      summary: {},
      page: 1,
      page_size: 50,
      total_pages: 1,
    });

    await fastMovingStockReport.runQuery({
      filters: { date_range: { startDate: "2026-11-01", endDate: "2026-11-30" } },
    });
    await lowStockReorderReport.runQuery({ filters: { urgency: "critical" } });
    await nearExpiryReport.runQuery({ filters: { thresholdDays: "30" } });
    await slowDeadStockReport.runQuery({ filters: { dormancyPeriod: "90" } });
    await stockMovementLedgerReport.runQuery({
      filters: { date_range: { startDate: "2026-11-01", endDate: "2026-11-30" }, movementType: "SALE" },
    });
    await stockSummaryReport.runQuery({ filters: { stockFilter: "positive" } });

    expect(calls.map((c) => c.path)).toEqual([
      "/api/till-reports/fast-moving-stock",
      "/api/till-reports/low-stock-reorder",
      "/api/till-reports/near-expiry",
      "/api/till-reports/slow-dead-stock",
      "/api/till-reports/stock-movement-ledger",
      "/api/till-reports/stock-summary",
    ]);
    expect(calls[1].query.urgency).toBe("critical");
    expect(calls[1].query.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(calls[2].query.threshold_days).toBe("30");
    expect(calls[3].query.dormancy_days).toBe("90");
    expect(calls[4].query.movement_type).toBe("SALE");
    expect(calls[5].query.stock_filter).toBe("positive");
  });

  it("none of the 6 inventory reports reference sqliteStorage", () => {
    for (const rel of [
      "src/reports/inventory/fast-moving-stock/index.ts",
      "src/reports/inventory/low-stock-reorder/index.ts",
      "src/reports/inventory/near-expiry/index.ts",
      "src/reports/inventory/slow-dead-stock/index.ts",
      "src/reports/inventory/stock-movement-ledger/index.ts",
      "src/reports/inventory/stock-summary/index.ts",
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src).not.toContain("sqliteStorage");
    }
  });
});
