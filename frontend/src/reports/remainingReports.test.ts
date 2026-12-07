import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expenseRegisterReport } from "./purchase/expense-register";
import { itemWisePurchaseReport } from "./purchase/item-wise-purchase";
import { purchaseRegisterReport } from "./purchase/purchase-register";
import { purchaseReturnRegisterReport } from "./purchase/purchase-return-register";
import { supplierAgeingReport } from "./purchase/supplier-ageing";
import { supplierLedgerReport } from "./supplier/supplier-ledger";
import { customerAgeingReport } from "./customer/customer-ageing";
import { customerLedgerReport } from "./customer/customer-ledger";
import { dailyProfitSummaryReport } from "./profit/daily-profit-summary";
import { grossProfitReport } from "./profit/gross-profit-report";
import { doctorPrescriptionReport } from "./pharmacy/doctor-prescription-report";
import { patientHistoryReport } from "./pharmacy/patient-history";
import { scheduleHReport } from "./pharmacy/schedule-h-register";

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

describe("Purchase, Supplier, Customer, Profit, and Pharmacy reports read from /api/till-reports/{key}", () => {
  it("calls the matching server report door with window and filters for all 13 reports", async () => {
    const calls = stubDoor({
      success: true,
      rows: [{ id: "1" }],
      total_count: 1,
      summary: {},
      page: 1,
      page_size: 50,
      total_pages: 1,
    });

    const dr = { startDate: "2026-11-01", endDate: "2026-11-30" };
    await expenseRegisterReport.runQuery({ filters: { date_range: dr, source: "manual", head: "Freight" } });
    await itemWisePurchaseReport.runQuery({ filters: { date_range: dr } });
    await purchaseRegisterReport.runQuery({ filters: { date_range: dr, paymentStatus: "paid", hasCharges: "with" } });
    await purchaseReturnRegisterReport.runQuery({ filters: { date_range: dr } });
    await supplierAgeingReport.runQuery({ filters: { asOfDate: "2026-11-30" } });
    await supplierLedgerReport.runQuery({ filters: { date_range: dr, supplierName: "Apex" } });
    await customerAgeingReport.runQuery({ filters: { asOfDate: "2026-11-30" } });
    await customerLedgerReport.runQuery({ filters: { date_range: dr, customerName: "Ravi" } });
    await dailyProfitSummaryReport.runQuery({ filters: { date_range: dr } });
    await grossProfitReport.runQuery({ filters: { date_range: dr } });
    await doctorPrescriptionReport.runQuery({ filters: { date_range: dr } });
    await patientHistoryReport.runQuery({ filters: { date_range: dr, patientSearch: "Asha" } });
    await scheduleHReport.runQuery({ filters: { date_range: dr } });

    expect(calls.map((c) => c.path)).toEqual([
      "/api/till-reports/expense-register",
      "/api/till-reports/item-wise-purchase",
      "/api/till-reports/purchase-register",
      "/api/till-reports/purchase-return-register",
      "/api/till-reports/supplier-ageing",
      "/api/till-reports/supplier-ledger",
      "/api/till-reports/customer-ageing",
      "/api/till-reports/customer-ledger",
      "/api/till-reports/daily-profit-summary",
      "/api/till-reports/gross-profit-report",
      "/api/till-reports/doctor-prescription-report",
      "/api/till-reports/patient-history",
      "/api/till-reports/schedule-h-register",
    ]);
    expect(calls[0].query).toMatchObject({ source: "manual", head: "Freight" });
    expect(calls[2].query).toMatchObject({ payment_status: "paid", has_charges: "with" });
    expect(calls[4].query).toMatchObject({ from: "2026-11-30", to: "2026-11-30" });
    expect(calls[7].query.customer_name).toBe("Ravi");
    expect(calls[11].query.patient).toBe("Asha");
  });

  it("none of the 13 reports reference sqliteStorage", () => {
    for (const rel of [
      "src/reports/purchase/expense-register/index.ts",
      "src/reports/purchase/item-wise-purchase/index.ts",
      "src/reports/purchase/purchase-register/index.ts",
      "src/reports/purchase/purchase-return-register/index.ts",
      "src/reports/purchase/supplier-ageing/index.ts",
      "src/reports/supplier/supplier-ledger/index.ts",
      "src/reports/customer/customer-ageing/index.ts",
      "src/reports/customer/customer-ledger/index.ts",
      "src/reports/profit/daily-profit-summary/index.ts",
      "src/reports/profit/gross-profit-report/index.ts",
      "src/reports/pharmacy/doctor-prescription-report/index.ts",
      "src/reports/pharmacy/patient-history/index.ts",
      "src/reports/pharmacy/schedule-h-register/index.ts",
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src).not.toContain("sqliteStorage");
    }
  });
});
