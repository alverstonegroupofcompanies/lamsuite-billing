import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { chargeHeadsStore } from "../masters/chargeHeadsStore";
import { companySettingsService } from "../settings/companySettingsService";
import { memoryCache } from "../data/memoryCache";
import { withMasters } from "../../test/mastersFixture";
import {
  calculateDocumentTaxes,
  type TaxEngineChargeInput,
  type TaxEngineDocumentInput,
  type TaxEngineLineInput,
} from "../tax-engine/taxEngine";
import { purchaseReturnService, type PurchaseReturnInput } from "./purchaseReturnService";
import { purchaseService, type PurchaseLineItemInput } from "./purchaseService";

/**
 * CR-C-11 on the till — the store decides whether a separately-paid charge is money the supplier
 * is owed.
 *
 * The offline bill is the authority for its own payable, so the same two rupees the server moves
 * have to move here: goods 1,000 at 12%, freight 200 at 12% and insurance 50 at 5%, both handed to
 * someone other than the supplier. With the switch off the supplier's bill is 1,120.00 and the 276.50
 * sits in its own block; with it on the bill is 1,396.50. Landed cost, the expense posting and the
 * input tax never move — who was paid is a different fact from what is owed (PUR-013, PUR-016).
 */

const ENGINE_LINE: TaxEngineLineInput = {
  line_id: "L1",
  product_name: "Dolo 650 Tablets",
  hsn_code: "30049090",
  qty: 10,
  loose_qty: 0,
  units_per_pack: 1,
  unit_price: 100,
  rate_basis: "ptr",
  discount_percent: 0,
  discount_amount: 0,
  gst_percent: 12,
  cess_percent: 0,
};

const PAID_APART: TaxEngineChargeInput[] = [
  {
    charge_id: "C1",
    head_code: "FREIGHT",
    head_name: "Freight",
    amount: 200,
    gst_percent: 12,
    treatment: "add_to_cost",
    spread_method: "value",
    itc_eligibility: "eligible",
    paid_separately: true,
    paid_to_label: "Kerala Transports",
  },
  {
    charge_id: "C2",
    head_code: "INSURANCE",
    head_name: "Insurance",
    amount: 50,
    gst_percent: 5,
    treatment: "expense",
    spread_method: "value",
    itc_eligibility: "eligible",
    paid_separately: true,
    paid_to_label: "United Insurance",
  },
];

const engineDoc = (overrides: Partial<TaxEngineDocumentInput> = {}): TaxEngineDocumentInput => ({
  store_state: "32",
  place_of_supply: "32",
  default_tax_mode: "exclusive",
  lines: [{ ...ENGINE_LINE }],
  bill_discount: { type: "amount", value: 0 },
  charges: PAID_APART.map((charge) => ({ ...charge })),
  auto_round_off: false,
  ...overrides,
});

describe("CR-C-11 payable policy in the shared engine (PUR-009, PUR-013, PUR-016)", () => {
  it("keeps a separately-paid charge out of the payable when the store says nothing", () => {
    const result = calculateDocumentTaxes(engineDoc());

    expect(result.grand_total).toBeCloseTo(1120, 2);
    expect(result.total_tax).toBeCloseTo(120, 2);
    expect(result.charge_total).toBe(0);
    expect(result.separate_charge_total).toBeCloseTo(276.5, 2);
    expect(result.charges.map((charge) => charge.in_payable)).toEqual([false, false]);
  });

  it("bills the same money into the payable when the switch is on", () => {
    const result = calculateDocumentTaxes(engineDoc({ separately_paid_in_payable: true }));

    // The whole 276.50 crosses over: nothing is left on the other side of the split.
    expect(result.grand_total).toBeCloseTo(1396.5, 2);
    expect(result.total_tax).toBeCloseTo(146.5, 2);
    expect(result.cgst_total).toBeCloseTo(73.25, 2);
    expect(result.charge_total).toBeCloseTo(276.5, 2);
    expect(result.separate_charge_total).toBe(0);
    expect(result.charges.map((charge) => charge.in_payable)).toEqual([true, true]);
  });

  it("moves only the payable — landed cost, the expense posting and input tax stay", () => {
    const off = calculateDocumentTaxes(engineDoc());
    const on = calculateDocumentTaxes(engineDoc({ separately_paid_in_payable: true }));

    for (const key of [
      "landed_cost_addition",
      "expense_charge_total",
      "creditable_input_tax_total",
      "non_creditable_tax_total",
      "taxable_subtotal",
    ] as const) {
      expect(on[key], key).toBe(off[key]);
    }

    expect(on.landed_cost_addition).toBeCloseTo(200, 2);
    expect(on.expense_charge_total).toBeCloseTo(50, 2);
    expect(on.creditable_input_tax_total).toBeCloseTo(146.5, 2);
    expect(on.lines[0].charge_allocation).toBeCloseTo(200, 2);
    expect(on.lines[0].landed_unit_cost).toBeCloseTo(120, 2);
    // The identity the plan asserts still foots, whichever side the money is on.
    expect(on.reconciliation_identity_delta).toBe(0);
    expect(off.reconciliation_identity_delta).toBe(0);
  });

  it("treats an explicit false and anything that is not true as the default", () => {
    // A settings payload that spells the switch as "1"/"true" is the settings layer's job; by the
    // time a document is priced, the policy is a real flag.
    for (const value of [false, undefined, null, 0, ""]) {
      const result = calculateDocumentTaxes(
        engineDoc({ separately_paid_in_payable: value as unknown as boolean })
      );
      expect(result.charge_total, String(value)).toBe(0);
      expect(result.grand_total, String(value)).toBeCloseTo(1120, 2);
    }
  });

  it("leaves a document with no charge lines alone", () => {
    const plain = engineDoc({ charges: [] });

    expect(calculateDocumentTaxes(plain).grand_total).toBeCloseTo(1120, 2);
    expect(calculateDocumentTaxes({ ...plain, separately_paid_in_payable: true }).grand_total).toBeCloseTo(1120, 2);
  });

  it("lets a charge line state its own membership, which is how a return inherits its bill", () => {
    // A reversal carries the answer the original bill was posted under, so a policy that changed
    // since cannot make a debit note credit money the bill never billed (PUR-016).
    const inherited = calculateDocumentTaxes(
      engineDoc({ charges: [{ ...PAID_APART[0], in_payable: true }] })
    );
    expect(inherited.charge_total).toBeCloseTo(224, 2);
    expect(inherited.grand_total).toBeCloseTo(1344, 2);

    const excluded = calculateDocumentTaxes(
      engineDoc({
        separately_paid_in_payable: true,
        charges: [{ ...PAID_APART[0], paid_separately: false, in_payable: false }],
      })
    );
    expect(excluded.charge_total).toBe(0);
    expect(excluded.separate_charge_total).toBeCloseTo(224, 2);
  });
});

// ------------------------------------------------------------------ the bill and its note on the wire

const goodsLine: PurchaseLineItemInput = {
  product_id: "prod_pps",
  product_name: "Paracetamol 650mg",
  batch_no: "PPS-1",
  expiry_date: "2027-12-31",
  pack_qty: 100,
  units_per_pack: 1,
  purchase_rate: 100,
  gst_percent: 12,
};

const apartFreight = [
  {
    external_id: "chg-pps-freight",
    head_code: "FREIGHT",
    amount: 200,
    gst_percent: 18,
    paid_separately: true,
    paid_to_label: "Ganga Courier",
  },
];

let server: ReturnType<typeof vi.fn>;

function purchaseRecord(body: any, overrides: Record<string, unknown> = {}) {
  return {
    id: 701,
    external_id: body.external_id,
    document_number: "PUR/2026-27/0010",
    invoice_number: body.invoice_number,
    supplier_invoice_no: body.supplier_invoice_no ?? body.invoice_number,
    supplier_name: body.supplier_name,
    invoice_date: body.invoice_date,
    subtotal: 10000,
    tax_total: 1200,
    cgst_total: 600,
    sgst_total: 600,
    igst_total: 0,
    grand_total: 11200,
    status: "received",
    items: (body.lines ?? []).map((line: any, idx: number) => ({ id: 910 + idx, ...line })),
    ...overrides,
  };
}

function purchaseReply(body: any, overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    status: 201,
    json: async () => ({ success: true, purchase: purchaseRecord(body, overrides) }),
  } as any;
}

function returnReply(body: any, overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    status: 201,
    json: async () => ({
      success: true,
      return_number: "DN/2026-27/0001",
      purchase_return: {
        id: 77,
        document_number: "DN/2026-27/0001",
        invoice_number: "DN/2026-27/0001",
        supplier_name: body.supplier_name,
        supplier_invoice_no: body.supplier_invoice_no,
        invoice_date: "2026-11-16",
        subtotal: 5000,
        tax_total: 600,
        cgst_total: 300,
        sgst_total: 300,
        igst_total: 0,
        grand_total: 5500,
        status: "completed",
        items: (body.items ?? []).map((line: any, idx: number) => ({
          id: 920 + idx,
          ...line,
          taxable_amount: 5000,
          total_amount: 5500,
        })),
        ...overrides,
      },
    }),
  } as any;
}

function stubServer(billTotals: Record<string, unknown> = {}, noteTotals: Record<string, unknown> = {}) {
  // The store's own note book, so a note opened after it is filed is the row the store kept.
  const notes = new Map<string, any>();

  server = vi.fn(async (input: any, init: any) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.includes("/api/returns/purchase")) {
      const reply = returnReply(body, noteTotals);
      const payload = await reply.json();
      notes.set(String(body.external_id), payload.purchase_return);
      notes.set(String(payload.purchase_return.id), payload.purchase_return);

      return { ...reply, json: async () => payload } as any;
    }
    // One bill, opened by the key the till filed it under, answered with the totals this store's
    // policy produced (ONL-001 — the screen reads the store, it keeps no copy).
    const one = url.match(/\/api\/purchases\/([^/?]+)/);
    if (one && (!init?.method || init.method === "GET")) {
      const ref = decodeURIComponent(one[1]);

      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: notes.get(ref) ?? purchaseRecord({ external_id: ref, lines: [] }, billTotals),
        }),
      } as any;
    }
    return purchaseReply(body, billTotals);
  });
  vi.stubGlobal("fetch", withMasters(server));
  return server;
}

function sentBody(callIndex = 0) {
  const call = server.mock.calls[callIndex] as any[];
  return JSON.parse(String(call[1].body));
}

/**
 * The note on the wire. Found by its door rather than by position, because the bill it reverses is
 * read from the store before the note is sent.
 */
function noteBody() {
  const call = server.mock.calls.find(
    ([input, init]) =>
      String(init?.method ?? "").toUpperCase() === "POST" &&
      String(input).includes("/api/returns/purchase")
  ) as any[];

  return JSON.parse(String(call[1].body));
}

describe("CR-C-11 posting through the server (PUR-011, PUR-013, PUR-016, SYNC-007)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    memoryCache.clear();
    await sqliteStorage.initDatabase();
    await chargeHeadsStore.resetToDefaults();
    await companySettingsService.loadSettings();
    // Settings live in localStorage across files, so each test starts from the documented default.
    await companySettingsService.saveLocalSettings({
      purchase_charges: { reverse_on_return: "proportional", separately_paid_in_payable: false },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends who was paid, never what the store's policy says", async () => {
    await companySettingsService.saveLocalSettings({
      purchase_charges: { reverse_on_return: "proportional", separately_paid_in_payable: true },
    });
    stubServer();

    await purchaseService.recordInwardPurchaseBill({
      supplier_id: "sup_pps",
      supplier_name: "PPS Distributors",
      supplier_invoice_no: "PPS-PAYLOAD",
      purchase_date: "2026-11-15",
      lines: [goodsLine],
      charges: apartFreight,
    });

    const charge = sentBody().charges[0];
    expect(charge).toMatchObject({ paid_separately: 1, paid_to_label: "Ganga Courier" });
    // The server derives the membership from its own read of the setting, so a till that has
    // not synced cannot push a payable answer of its own (SYNC-007).
    expect(Object.keys(charge)).not.toContain("in_payable");
  });

  it("shows the payable the store answered, under either policy", async () => {
    stubServer({ grand_total: 11200, tax_total: 1200 });

    const off = await purchaseService.recordInwardPurchaseBill({
      supplier_id: "sup_pps",
      supplier_name: "PPS Distributors",
      supplier_invoice_no: "PPS-OFF",
      purchase_date: "2026-11-15",
      lines: [goodsLine],
      charges: apartFreight,
    });
    const offCharges = sentBody(0).charges;
    const offRead = await purchaseService.getPurchaseBillById(off.purchaseId);

    stubServer({ grand_total: 11436, tax_total: 1236, cgst_total: 618, sgst_total: 618 });

    const on = await purchaseService.recordInwardPurchaseBill({
      supplier_id: "sup_pps",
      supplier_name: "PPS Distributors",
      supplier_invoice_no: "PPS-ON",
      purchase_date: "2026-11-15",
      lines: [goodsLine],
      charges: apartFreight,
    });
    const onWire = sentBody(0).charges;
    const onRead = await purchaseService.getPurchaseBillById(on.purchaseId);

    // The wire is identical; only the store's answer decides where the freight sits, because the
    // figures on the bill are read back from the store instead of being mirrored here.
    expect(onWire).toEqual(offCharges);
    expect(offRead?.document.grand_total).toBe(11200);
    expect(onRead?.document.grand_total).toBe(11436);
    expect(onRead?.document.tax_total).toBe(1236);
    expect(onRead?.document.cgst_total).toBe(618);
    expect(await sqliteStorage.findById("purchase_documents", off.purchaseId)).toBeNull();
    expect(await sqliteStorage.findById("purchase_documents", on.purchaseId)).toBeNull();
  });
});

// ------------------------------------------------------------------ returns follow the bill

describe("CR-C-11 returns follow the bill at the server (PUR-013, PUR-015, PUR-016)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    memoryCache.clear();
    await sqliteStorage.initDatabase();
    await chargeHeadsStore.resetToDefaults();
    await companySettingsService.loadSettings();
    await companySettingsService.saveLocalSettings({
      purchase_charges: { reverse_on_return: "proportional", separately_paid_in_payable: false },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function halfReturn(billKey: string) {
    const input: PurchaseReturnInput = {
      original_purchase_id: "701",
      original_purchase_number: `PUR-PPS-${billKey}`,
      supplier_id: "sup_pps",
      supplier_name: "PPS Distributors",
      supplier_gstin: "32AAACA1234B1Z2",
      supplier_invoice_no: `PPS-${billKey}`,
      settlement_type: "credit_adjust",
      lines: [
        {
          product_id: goodsLine.product_id,
          product_name: goodsLine.product_name,
          batch_id: `batch_${goodsLine.product_id}_PPS-1`,
          batch_no: goodsLine.batch_no,
          expiry_date: goodsLine.expiry_date,
          purchased_qty: goodsLine.pack_qty,
          return_qty: 50,
          purchase_rate: goodsLine.purchase_rate,
          gst_percent: goodsLine.gst_percent,
          reason: "excess",
        },
      ],
    };

    return purchaseReturnService.createPurchaseReturn(input);
  }

  it("never sends a payable answer or a charge credit of its own", async () => {
    // The two bills differ only in the policy that was on when they were filed. The till has
    // no way to know that, so the note it sends is the same goods and units either way.
    stubServer();
    await halfReturn("ON-BILL");
    const onWire = noteBody();

    stubServer();
    await halfReturn("OFF-BILL");
    const offWire = noteBody();

    for (const sent of [onWire, offWire]) {
      expect(Object.keys(sent)).not.toContain("in_payable");
      expect(sent).not.toHaveProperty("charges");
      expect(sent.items).toEqual([
        expect.objectContaining({
          product_id: goodsLine.product_id,
          batch_no: goodsLine.batch_no,
          qty: 50,
          purchase_rate: 100,
          gst_percent: 12,
        }),
      ]);
    }
  });

  it("prints the credit the server derived from the bill it returns", async () => {
    stubServer({}, { subtotal: 5000, tax_total: 510, grand_total: 5010 });

    const res = await halfReturn("CREDIT-BILL");

    // Half the freight came back on the note: the server's 5,010, not a locally priced 5,600.
    expect(res.grandTotal).toBe(5010);
    expect(res.returnNumber).toBe("DN/2026-27/0001");

    const note = await purchaseReturnService.getPurchaseReturnById(res.returnId);
    expect(note).toMatchObject({
      server_id: "77",
      return_number: "DN/2026-27/0001",
      subtotal: 5000,
      tax_total: 510,
      grand_total: 5010,
      status: "completed",
    });
  });
});
