import { describe, it, expect, beforeEach } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { chargeHeadsStore } from "../masters/chargeHeadsStore";
import { calculateInvoiceTotals, type BillingLineInput } from "./billingCalculations";
import {
  chargesFromPayload,
  invoiceChargePayload,
  resolveInvoiceChargesWith,
} from "./invoiceCharges";

/**
 * EXP-02 on the till: an income ledger keyed below a sale is priced by the shared engine, so the
 * cart's payable and the server's row agree to the paisa (SYNC-007). The till sends the ledger
 * with the bill and keeps no priced copy — the server's rows are what an edit reads back.
 */

const goodsLine = (overrides: Partial<BillingLineInput> = {}): BillingLineInput => ({
  qty: 10,
  loose_qty: 0,
  units_per_pack: 1,
  unit_price: 100,
  mrp: 150,
  discount_percent: 0,
  discount_amount: 0,
  gst_percent: 12,
  rate_basis: "sel_rate",
  ...overrides,
});

describe("Sales invoice income charges on the till (EXP-02)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    await chargeHeadsStore.resetToDefaults();
  });

  it("resolves an income head with its own SAC and rate, and refuses an expense ledger", async () => {
    const heads = await chargeHeadsStore.getAllHeads();

    const resolved = resolveInvoiceChargesWith(
      heads,
      [{ external_id: "chg_courier_1", head_code: "COURIER", amount: 100 }],
      "A"
    );

    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({
      external_id: "chg_courier_1",
      seq: 1,
      head_code: "COURIER",
      head_name: "Courier Charges Collected",
      amount: 100,
      gst_percent: 18,
      sac_code: "996812",
      treatment: "add_to_cost",
      include_in_assessable: false,
    });

    expect(() =>
      resolveInvoiceChargesWith(heads, [{ head_code: "FREIGHT", amount: 50 }], "A")
    ).toThrow(/expense ledger and cannot be charged on a sale/);

    expect(() => resolveInvoiceChargesWith(heads, [{ head_code: "NOPE", amount: 50 }], "A")).toThrow(
      /does not exist in this store/
    );
  });

  it("prices a courier charge at its own SAC rate into the payable", () => {
    const heads = [
      ...resolveInvoiceChargesWith(
        [
          {
            id: "h1",
            type: "charge_head",
            name: "Courier Charges Collected",
            code: "COURIER",
            sac_code: "996812",
            ledger_type: "income",
            gst_percent: 18,
            include_in_assessable: false,
            default_treatment: "expense",
            default_spread_method: "value",
            default_itc_eligibility: "eligible",
            allowed_sign: "both",
            is_active: true,
          } as any,
        ],
        [{ head_code: "COURIER", amount: 100 }],
        "A"
      ),
    ];

    const totals = calculateInvoiceTotals(
      [goodsLine()],
      { type: "amount", value: 0 },
      { companyTaxMode: "exclusive", storeState: "32", placeOfSupply: "A" },
      false,
      false,
      undefined,
      undefined,
      undefined,
      heads
    );

    // Goods 1,000 + 120 GST; courier 100 + 9 + 9.
    expect(totals.taxable_subtotal).toBe(1000);
    expect(totals.charge_taxable_total).toBe(100);
    expect(totals.charge_total).toBe(118);
    expect(totals.total_tax).toBe(138);
    expect(totals.grand_total).toBe(1238);
    expect(totals.charges?.[0]).toMatchObject({
      head_code: "COURIER",
      gst_rate: 18,
      cgst_amount: 9,
      sgst_amount: 9,
      total_amount: 118,
      in_payable: true,
    });
  });

  it("spreads an assessable income ledger into the items and taxes it at their rate", () => {
    const resolved = resolveInvoiceChargesWith(
      [
        {
          id: "h2",
          type: "charge_head",
          name: "Other Income",
          code: "OTHERINC",
          ledger_type: "income",
          gst_percent: 18,
          include_in_assessable: true,
          default_treatment: "add_to_cost",
          default_spread_method: "value",
          default_itc_eligibility: "eligible",
          allowed_sign: "both",
          is_active: true,
        } as any,
      ],
      [{ head_code: "OTHERINC", amount: 50 }],
      "A"
    );

    const totals = calculateInvoiceTotals(
      [goodsLine()],
      { type: "amount", value: 0 },
      { companyTaxMode: "exclusive", storeState: "32", placeOfSupply: "A" },
      false,
      false,
      undefined,
      undefined,
      undefined,
      resolved
    );

    // The 50 joins the line: taxable 1,050 at the item's 12% = 126 GST, no own SAC row.
    expect(totals.taxable_subtotal).toBe(1050);
    expect(totals.total_tax).toBe(126);
    expect(totals.charge_total).toBe(0);
    expect(totals.grand_total).toBe(1176);
    expect(totals.lines?.[0].total_amount).toBe(1176);
  });

  it("prices the ledger and its per-line spread into the bill, and keeps no row of its own", async () => {
    const heads = await chargeHeadsStore.getAllHeads();
    const resolved = resolveInvoiceChargesWith(
      heads,
      [{ external_id: "chg_courier_9", head_code: "COURIER", amount: 100 }],
      "A"
    );

    const totals = calculateInvoiceTotals(
      [goodsLine({ unit_price: 100 }), goodsLine({ unit_price: 300 })],
      { type: "amount", value: 0 },
      { companyTaxMode: "exclusive", storeState: "32", placeOfSupply: "A" },
      false,
      false,
      undefined,
      undefined,
      undefined,
      resolved
    );

    const charge = (totals as any).charges[0];
    expect(charge).toMatchObject({ amount: 100, gst_rate: 18, cgst_amount: 9, sgst_amount: 9, total_amount: 118 });
    // Value spread: 1,000 and 3,000 of 4,000.
    expect(charge.allocations.map((a: any) => a.allocated_amount).sort((a: number, b: number) => a - b)).toEqual([25, 75]);

    // The priced result is sent with the bill; the row the server writes is the record.
    expect(invoiceChargePayload(resolved)[0]).toMatchObject({ external_id: "chg_courier_9", amount: 100 });
    expect(getMockDatabase().count("invoice_charges")).toBe(0);
    expect(getMockDatabase().count("invoice_charge_allocations")).toBe(0);
  });

  it("gives the billing module no way to write the charge tables", async () => {
    const module = await import("./invoiceCharges");

    expect((module as any).postInvoiceCharges).toBeUndefined();
    expect((module as any).cacheServerInvoiceCharges).toBeUndefined();
    expect((module as any).removeInvoiceCharges).toBeUndefined();
  });

  it("keeps the payload identity through a round trip", () => {
    const resolved = chargesFromPayload([
      { external_id: "chg_x", seq: 1, head_code: "COURIER", amount: 100, gst_percent: 18 },
    ]);
    const payload = invoiceChargePayload(resolved);

    expect(payload[0]).toMatchObject({
      external_id: "chg_x",
      seq: 1,
      head_code: "COURIER",
      amount: 100,
      gst_percent: 18,
      treatment: "add_to_cost",
      include_in_assessable: 0,
    });
  });
});