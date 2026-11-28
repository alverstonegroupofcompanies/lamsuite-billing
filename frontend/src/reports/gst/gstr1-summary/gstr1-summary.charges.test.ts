import { describe, it, expect, beforeEach } from "vitest";
import { sqliteStorage } from "../../../lib/db/sqliteStorage";
import { gstr1SummaryReport } from "./index";

/**
 * EXP-02: GSTR-1 must name the income-ledger supply at its own rate — its tax is
 * already in the invoice header, so a table without the row stops adding up to the
 * invoice value printed beside it.
 */
describe("GSTR-1 summary with income ledgers (EXP-02)", () => {
  const testDate = "2026-10-10";

  const run = (section = "all") =>
    gstr1SummaryReport.runQuery({
      filters: { date_range: { startDate: testDate, endDate: testDate }, section },
      searchQuery: "",
    } as any);

  beforeEach(async () => {
    await sqliteStorage.clearTable("invoices");
    await sqliteStorage.clearTable("invoice_items");
    await sqliteStorage.clearTable("invoice_charges");

    await sqliteStorage.insertRecord("invoices", "inv_g1", {
      id: "inv_g1",
      module_key: "invoice",
      invoice_number: "INV-3001",
      invoice_date: testDate,
      customer_name: "Walk-in Customer",
      customer_gstin: "",
      place_of_supply: "32-Kerala",
      subtotal: 1100,
      taxable_subtotal: 1100,
      tax_total: 198,
      grand_total: 1298,
      payment_mode: "Cash",
      status: "issued",
      created_at: 1700000000000,
    });
    await sqliteStorage.insertRecord("invoice_items", "item_g1", {
      id: "item_g1",
      invoice_id: "inv_g1",
      product_id: "prod_01",
      product_name: "Paracetamol 500mg",
      hsn_code: "30049099",
      qty: 10,
      unit_price: 100,
      gst_percent: 18,
      taxable_amount: 1000,
      cgst_amount: 90,
      sgst_amount: 90,
      igst_amount: 0,
      total_amount: 1180,
    });
    await sqliteStorage.insertRecord("invoice_charges", "chg_g1_own", {
      id: "chg_g1_own",
      external_id: "ext_g1_own",
      store_id: "default",
      invoice_id: "inv_g1",
      seq: 1,
      head_code: "PACKING",
      head_name: "Packing",
      include_in_assessable: 0,
      sac_code: "996812",
      amount: 100,
      gst_percent: 18,
      taxable_amount: 100,
      cgst_amount: 9,
      sgst_amount: 9,
      igst_amount: 0,
      cess_amount: 0,
      total_amount: 118,
      source: "manual",
      created_at: 1700000000000,
      updated_at: 1700000000000,
    });
    await sqliteStorage.insertRecord("invoice_charges", "chg_g1_assessable", {
      id: "chg_g1_assessable",
      external_id: "ext_g1_assessable",
      store_id: "default",
      invoice_id: "inv_g1",
      seq: 2,
      head_code: "FREIGHT",
      head_name: "Freight",
      include_in_assessable: 1,
      sac_code: "9965",
      amount: 50,
      gst_percent: 0,
      taxable_amount: 0,
      cgst_amount: 0,
      sgst_amount: 0,
      igst_amount: 0,
      cess_amount: 0,
      total_amount: 50,
      source: "manual",
      created_at: 1700000000000,
      updated_at: 1700000000000,
    });
  });

  it("adds the own-rate ledger to its rate row and leaves the assessable one out", async () => {
    const result = await run();
    const rows = result.rows as Array<Record<string, any>>;

    const ownRate = rows.filter((r) => r.rate === 18);
    expect(ownRate).toHaveLength(1);
    expect(ownRate[0].taxable_value).toBe(1100);
    expect(ownRate[0].cgst).toBe(99);
    expect(ownRate[0].sgst).toBe(99);
    expect(ownRate[0].total_invoice_value).toBe(1298);

    // The assessable freight is inside the item values above — no 0% supply row.
    expect(rows.find((r) => r.rate === 0)).toBeUndefined();
  });
});