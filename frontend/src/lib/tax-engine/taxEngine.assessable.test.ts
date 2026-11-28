import { describe, it, expect } from "vitest";
import {
  calculateDocumentTaxes,
  type TaxEngineDocumentInput,
  type TaxEngineLineInput,
} from "./taxEngine";

const line = (over: Partial<TaxEngineLineInput> & { line_id: string }): TaxEngineLineInput => ({
  product_id: `p-${over.line_id}`,
  product_name: `Item ${over.line_id}`,
  qty: 1,
  unit_price: 1000,
  gst_percent: 18,
  hsn_code: "30049099",
  ...over,
});

const doc = (over: Partial<TaxEngineDocumentInput>): TaxEngineDocumentInput => ({
  store_state: "32",
  place_of_supply: "32",
  default_tax_mode: "exclusive",
  lines: [],
  ...over,
});

describe("EXP-02 assessable-value charges (spread & recompute)", () => {
  it("spreads the charge into each line's taxable value and taxes it at the item rate", () => {
    const result = calculateDocumentTaxes(
      doc({
        lines: [
          line({ line_id: "L1", unit_price: 1000, gst_percent: 18 }),
          line({ line_id: "L2", unit_price: 1000, gst_percent: 12 }),
        ],
        charges: [
          {
            charge_id: "C1",
            head_name: "Freight",
            sac_code: "996731",
            amount: 100,
            gst_percent: 18,
            treatment: "add_to_cost",
            spread_method: "value",
            itc_eligibility: "eligible",
            include_in_assessable: true,
          },
        ],
      })
    );

    expect(result.taxable_subtotal).toBe(2100);
    // Each line grew by 50 and was re-taxed at its own rate — no 18% SAC line appears.
    expect(result.lines[0].taxable_amount).toBe(1050);
    expect(result.lines[0].total_tax).toBe(189);
    expect(result.lines[1].taxable_amount).toBe(1050);
    expect(result.lines[1].total_tax).toBe(126);

    expect(result.cgst_total + result.sgst_total).toBe(315);
    expect(result.charge_taxable_total).toBe(0);
    expect(result.charge_tax_total).toBe(0);
    expect(result.charge_total).toBe(0);
    expect(result.landed_cost_addition).toBe(0);
    expect(result.net_before_round).toBe(2415);
    expect(result.grand_total).toBe(2415);
    expect(result.reconciliation_identity_delta).toBeCloseTo(0, 2);

    // HSN buckets carry the enhanced value; the charge never becomes its own SAC row.
    const hsnCodes = result.hsn_summary.map((h) => h.hsn_code);
    expect(hsnCodes).not.toContain("996731");
    expect(result.hsn_summary.find((h) => h.gst_rate === 18)?.taxable_value).toBe(1050);
    expect(result.hsn_summary.find((h) => h.gst_rate === 12)?.taxable_value).toBe(1050);

    const charge = result.charges[0];
    expect(charge.include_in_assessable).toBe(true);
    expect(charge.treatment).toBe("add_to_cost");
    expect(charge.gst_rate).toBe(0);
    expect(charge.total_amount).toBe(100);
    expect(charge.allocations.map((a) => a.allocated_amount)).toEqual([50, 50]);
  });

  it("re-splits an inclusive line's price at the item rate when the charge is inside it", () => {
    const result = calculateDocumentTaxes(
      doc({
        lines: [line({ line_id: "L1", unit_price: 1180, gst_percent: 18, is_tax_inclusive: true })],
        charges: [
          {
            charge_id: "C1",
            head_name: "Freight",
            amount: 236,
            gst_percent: 18,
            spread_method: "value",
            include_in_assessable: true,
          },
        ],
      })
    );

    expect(result.lines[0].taxable_amount).toBe(1200);
    expect(result.lines[0].total_amount).toBe(1416);
    expect(result.lines[0].cgst_amount).toBe(108);
    expect(result.lines[0].sgst_amount).toBe(108);
    expect(result.taxable_subtotal).toBe(1200);
    expect(result.grand_total).toBe(1416);
    expect(result.charge_total).toBe(0);
    expect(result.reconciliation_identity_delta).toBeCloseTo(0, 2);
  });

  it("splits by quantity when the head says so", () => {
    const result = calculateDocumentTaxes(
      doc({
        lines: [
          line({ line_id: "L1", qty: 1, unit_price: 500, gst_percent: 5 }),
          line({ line_id: "L2", qty: 3, unit_price: 500, gst_percent: 5 }),
        ],
        charges: [
          {
            charge_id: "C1",
            head_name: "Loading",
            amount: 40,
            gst_percent: 0,
            spread_method: "quantity",
            include_in_assessable: true,
          },
        ],
      })
    );

    expect(result.charges[0].allocations.map((a) => a.allocated_amount)).toEqual([10, 30]);
    expect(result.lines[0].taxable_amount).toBe(510);
    expect(result.lines[1].taxable_amount).toBe(1530);
  });

  it("leaves a legacy charge at its own rate beside an assessable one", () => {
    const result = calculateDocumentTaxes(
      doc({
        lines: [line({ line_id: "L1", unit_price: 1000, gst_percent: 18 })],
        charges: [
          {
            charge_id: "C1",
            head_name: "Freight",
            amount: 100,
            gst_percent: 18,
            spread_method: "value",
            include_in_assessable: true,
          },
          {
            charge_id: "C2",
            head_name: "Other",
            amount: 50,
            gst_percent: 18,
            treatment: "add_to_cost",
            spread_method: "value",
          },
        ],
      })
    );

    expect(result.lines[0].taxable_amount).toBe(1100);
    expect(result.lines[0].total_tax).toBe(198);
    // The legacy charge keeps its own taxed line: ₹50 + ₹9 GST.
    expect(result.charge_taxable_total).toBe(50);
    expect(result.charge_total).toBe(59);
    // Landed cost carries the charge value; its creditable GST is claimed back.
    expect(result.landed_cost_addition).toBe(50);
    expect(result.grand_total).toBe(1357);
    expect(result.reconciliation_identity_delta).toBeCloseTo(0, 2);
  });

  it("falls back to its own-rate line when there are no items to spread into", () => {
    const result = calculateDocumentTaxes(
      doc({
        lines: [],
        charges: [
          {
            charge_id: "C1",
            head_name: "Freight",
            amount: 100,
            gst_percent: 18,
            spread_method: "value",
            include_in_assessable: true,
          },
        ],
      })
    );

    expect(result.taxable_subtotal).toBe(0);
    expect(result.charge_taxable_total).toBe(100);
    expect(result.charge_total).toBe(118);
    expect(result.grand_total).toBe(118);
    // The legacy no-line shape (charge unspread) is kept as-is; only the money matters.
  });

  it("keeps the reconciliation identity with a bill discount on the goods", () => {
    const result = calculateDocumentTaxes(
      doc({
        lines: [line({ line_id: "L1", unit_price: 1000, gst_percent: 18 })],
        bill_discount: { type: "percent", value: 10 },
        charges: [
          {
            charge_id: "C1",
            head_name: "Freight",
            amount: 90,
            gst_percent: 18,
            spread_method: "value",
            include_in_assessable: true,
          },
        ],
      })
    );

    // 10% bill discount takes the line to 900; the share lands on 990 at 18%.
    expect(result.lines[0].taxable_amount).toBe(990);
    expect(result.lines[0].total_tax).toBeCloseTo(178.2, 2);
    expect(result.reconciliation_identity_delta).toBeCloseTo(0, 2);
  });
});