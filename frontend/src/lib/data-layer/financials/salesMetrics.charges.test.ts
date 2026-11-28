import { describe, it, expect, beforeEach } from "vitest";
import { sqliteStorage } from "../../db/sqliteStorage";
import { salesMetricsService } from "./salesMetrics";

/**
 * EXP-02: an income ledger taxed at its own rate is reported as its own SAC line and
 * as money on the bill; an assessable one is already inside the item values and must
 * not be counted a second time anywhere.
 */
describe("sales metrics with income ledgers (EXP-02)", () => {
  const testDate = "2026-10-10";

  beforeEach(async () => {
    await sqliteStorage.clearTable("invoices");
    await sqliteStorage.clearTable("invoice_items");
    await sqliteStorage.clearTable("invoice_charges");

    await sqliteStorage.insertRecord("invoices", "inv_chg_rep", {
      id: "inv_chg_rep",
      module_key: "invoice",
      invoice_number: "INV-2001",
      invoice_date: testDate,
      customer_name: "Walk-in Customer",
      customer_gstin: "",
      subtotal: 1100,
      taxable_subtotal: 1100,
      cgst_total: 99,
      sgst_total: 99,
      igst_total: 0,
      tax_total: 198,
      round_off: 0,
      grand_total: 1298,
      paid_amount: 1298,
      payment_mode: "Cash",
      status: "issued",
      created_at: 1700000000000,
    });
    await sqliteStorage.insertRecord("invoice_items", "item_chg_rep", {
      id: "item_chg_rep",
      invoice_id: "inv_chg_rep",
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

    // ₹100 courier at its own 18% — its own SAC line, ₹118 on the bill.
    await sqliteStorage.insertRecord("invoice_charges", "chg_own_rate", {
      id: "chg_own_rate",
      external_id: "ext_own_rate",
      store_id: "default",
      invoice_id: "inv_chg_rep",
      seq: 1,
      head_code: "COURIER",
      head_name: "Courier Charges Collected",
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

    // ₹100 freight spread into the items above — no SAC line, no separate money.
    await sqliteStorage.insertRecord("invoice_charges", "chg_assessable", {
      id: "chg_assessable",
      external_id: "ext_assessable",
      store_id: "default",
      invoice_id: "inv_chg_rep",
      seq: 2,
      head_code: "FREIGHT",
      head_name: "Freight",
      include_in_assessable: 1,
      sac_code: "9965",
      amount: 100,
      gst_percent: 0,
      taxable_amount: 0,
      cgst_amount: 0,
      sgst_amount: 0,
      igst_amount: 0,
      cess_amount: 0,
      total_amount: 100,
      source: "manual",
      created_at: 1700000000000,
      updated_at: 1700000000000,
    });
  });

  it("publishes the own-rate ledger as its own SAC row and leaves the assessable one out", async () => {
    const rows = await salesMetricsService.getHsnSummaryData({
      startDate: testDate,
      endDate: testDate,
    });

    const courier = rows.find((r) => r.hsn_code === "996812");
    expect(courier).toBeDefined();
    expect(courier!.gst_rate).toBe(18);
    expect(courier!.total_qty).toBe(0);
    expect(courier!.taxable_value).toBe(100);
    expect(courier!.central_tax).toBe(9);
    expect(courier!.state_tax).toBe(9);
    expect(courier!.total_value).toBe(118);

    expect(rows.find((r) => r.hsn_code === "9965")).toBeUndefined();
  });

  it("shows the billed charge on the register without touching the goods tax", async () => {
    const result = await salesMetricsService.getSalesRegisterData({
      startDate: testDate,
      endDate: testDate,
    });

    const row = result.rows.find((r) => r.invoice_id === "inv_chg_rep");
    expect(row).toBeDefined();
    expect(row!.charges_amount).toBe(118);
    expect(row!.taxable_subtotal).toBe(1000);
    expect(row!.tax_total).toBe(180);
    expect(row!.grand_total).toBe(1298);
  });
});