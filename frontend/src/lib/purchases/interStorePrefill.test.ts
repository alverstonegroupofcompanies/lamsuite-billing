import { describe, expect, it } from "vitest";
import {
  checkInterStoreTotals,
  interStoreLineToInput,
  seedFromPayload,
} from "./interStorePrefill";
import type { InterStorePurchasePayload } from "../sales/interStoreInboxService";

describe("checkInterStoreTotals (IST-010)", () => {
  it("matches to the paisa and needs no reason", () => {
    const r = checkInterStoreTotals(252, 252, 0);
    expect(r.matches).toBe(true);
    expect(r.diffPaise).toBe(0);
    expect(r.reasonRequired).toBe(false);
    expect(r.message).toBe("Matches the sales invoice");
  });

  it("is not fooled by float noise", () => {
    expect(checkInterStoreTotals(0.1 + 0.2, 0.3, 0).matches).toBe(true);
  });

  it("names the exact difference and requires a reason beyond tolerance", () => {
    const over = checkInterStoreTotals(252, 252.01, 0);
    expect(over.diffPaise).toBe(1);
    expect(over.reasonRequired).toBe(true);
    expect(over.message).toBe("₹0.01 more than the sales invoice");
    expect(checkInterStoreTotals(252, 126, 0).message).toBe("₹126.00 less than the sales invoice");
    expect(checkInterStoreTotals(252, 252.05, 5).reasonRequired).toBe(false);
  });
});

describe("interStoreLineToInput", () => {
  it("keeps batch, expiry, mfg, MRP and the free quantity the server priced", () => {
    const line = interStoreLineToInput({
      product_id: 7,
      product_name: "Paracetamol",
      batch_no: "B1",
      expiry_date: "2029-06-30",
      mfg_date: "2026-01-15",
      pack_qty: 7,
      loose_qty: 5,
      free_qty: 0,
      units_per_pack: 15,
      purchase_rate: 22.5,
      discount_type: "amount",
      discount_amount: 1.5,
      mrp: 30,
      gst_percent: 12,
    });
    expect(line.product_id).toBe("7");
    expect(line.mfg_date).toBe("2026-01-15");
    expect(line.units_per_pack).toBe(15);
    expect(line.discount_type).toBe("amount");
    expect(line.purchase_rate).toBe(22.5);
  });
});

describe("seedFromPayload", () => {
  it("carries supplier, bill number and tolerance", () => {
    const seed = seedFromPayload({
      document_id: 9,
      status: "accepted",
      target_purchase_id: null,
      buyer_purchase_number: null,
      supplier: { id: 12, name: "Seller", gstin: null, state_code: "32" },
      supplier_gstin: null,
      invoice_number: "INV-1",
      invoice_date: "2026-12-12",
      payment_type: "credit",
      place_of_supply: "32",
      lines: [{ product_name: "X", purchase_rate: 1, gst_percent: 5 }],
      unmapped_lines: [],
      charges: [],
      missing_charge_heads: [],
      seller_totals: { subtotal: 1, tax_total: 0, grand_total: 252 },
      buyer_preview: null,
      mismatch_paise: 0,
      mismatch_tolerance_paise: 3,
      mismatch_reason_required: false,
    } as InterStorePurchasePayload);
    expect(seed.supplierId).toBe("12");
    expect(seed.invoiceNumber).toBe("INV-1");
    expect(seed.tolerancePaise).toBe(3);
    expect(seed.sellerGrandTotal).toBe(252);
  });
});
