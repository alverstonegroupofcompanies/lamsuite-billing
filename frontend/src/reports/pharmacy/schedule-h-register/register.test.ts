import { afterEach, describe, it, expect, vi } from "vitest";
import { scheduleHReport } from "./index";

describe("Schedule H / H1 register (PHM)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks /api/till-reports/schedule-h-register with the date window and returns server rows", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: any) => {
        calls.push(String(input));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            rows: [
              {
                invoice_number: "INV/2627/000012",
                invoice_date: "2026-11-10",
                patient_name: "Asha",
                doctor_name: "Dr. Menon",
                product_name: "Alprazolam 0.5",
                schedule_type: "H1",
                batch_no: "B12",
                qty: 10,
              },
            ],
            total_count: 1,
            summary: { qty: 10 },
            page: 1,
            page_size: 50,
            total_pages: 1,
          }),
        };
      }),
    );

    const res = await scheduleHReport.runQuery({
      filters: { date_range: { startDate: "2026-11-01", endDate: "2026-11-30" } },
    });

    expect(calls[0]).toContain("/api/till-reports/schedule-h-register");
    expect(res.rows).toHaveLength(1);
    expect((res.rows[0] as any).schedule_type).toBe("H1");
  });
});
