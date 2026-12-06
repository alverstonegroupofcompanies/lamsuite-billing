import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * T3.4 / ONL-001 — the charges on a bill are the store's, and this till keeps no charge book.
 *
 * `chargePosting.ts` survives as the one resolver the screen's totals bar, the posted document and
 * the push payload share, so the screen can never price a bill the store then prices differently.
 * What it must not do is write the device's `purchase_charges`, `purchase_charge_allocations`,
 * `product_batches` or `expenses` rows itself: the store books those when it ingests the bill, and
 * a second copy here would let a re-post or a cancelled note leave money behind on this machine.
 *
 * The reversal arithmetic (`chargeReversal.ts`) ran the same way against those device tables. The
 * debit note is priced by the store now (`PurchaseChargeReversalService`), so the till-side copy is
 * gone rather than left to drift.
 */

const source = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("the charge modules keep no device book", () => {
  it("chargePosting.ts resolves and prices, but writes nothing locally", () => {
    const src = source("src/lib/purchases/chargePosting.ts");

    expect(src).not.toContain("sqliteStorage");
    for (const table of [
      "purchase_charges",
      "purchase_charge_allocations",
      "purchase_items",
      "product_batches",
      "expenses",
    ]) {
      expect(src).not.toContain(table);
    }

    // The write half of the module is gone with the local tables; the store posts the bill.
    expect(src).not.toMatch(/export async function (postCharges|removePostedCharges)/);
  });

  it("the till has no reversal book left to keep", () => {
    expect(existsSync(join(process.cwd(), "src/lib/purchases/chargeReversal.ts"))).toBe(false);

    // The modules that price a return read the store's answer; none re-derives the reversal here.
    for (const path of [
      "src/lib/purchases/purchaseReturnService.ts",
      "src/lib/purchases/purchaseService.ts",
      "src/pages/PurchaseReturnPage.tsx",
    ]) {
      expect(source(path)).not.toContain("chargeReversal");
    }
  });
});
