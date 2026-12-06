import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { purchaseService, type PurchaseDocumentInput, type PurchaseLineItemInput } from "./purchaseService";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { chargeHeadsStore } from "../masters/chargeHeadsStore";
import { withMasters } from "../../test/mastersFixture";

/**
 * CR-C on the till after ONL-001. The bill's charge lines are still keyed here, but the
 * server is the one that prices them, books the expense register, spreads the landed cost
 * and posts the supplier's balance. What the till owes the server is the charge set exactly
 * as the operator entered it — who was paid, how it lands, and how it spreads (SYNC-007) —
 * and what it owes the operator is the server's answer, mirrored, never a second book.
 */

const line = (overrides: Partial<PurchaseLineItemInput> = {}): PurchaseLineItemInput => ({
  product_id: "prod_amox",
  product_name: "Amoxicillin 500mg",
  batch_no: "AMX-101",
  expiry_date: "2027-12-31",
  pack_qty: 100,
  units_per_pack: 1,
  purchase_rate: 100,
  gst_percent: 12,
  ...overrides,
});

const doc = (overrides: Partial<PurchaseDocumentInput> = {}): PurchaseDocumentInput => ({
  supplier_id: "sup_cdc",
  supplier_name: "CDC Pharma",
  supplier_invoice_no: "INV-1",
  purchase_date: "2026-11-15",
  lines: [line()],
  ...overrides,
});

function purchaseRecord(body: any, overrides: Record<string, unknown> = {}) {
  const items = (body.lines ?? []).map((line: any, idx: number) => ({
    id: 900 + idx,
    product_id: line.product_id,
    product_name: line.product_name,
    batch_no: line.batch_no,
    qty: line.qty ?? line.pack_qty ?? 0,
    pack_qty: line.pack_qty ?? line.qty ?? 0,
    units_per_pack: line.units_per_pack ?? 1,
    purchase_rate: line.purchase_rate,
    gst_percent: line.gst_percent,
    taxable_amount: 10000,
    total_amount: 11200,
  }));

  return {
    id: 601,
    external_id: body.external_id,
    document_number: "PUR/2026-27/0001",
    invoice_number: body.invoice_number,
    supplier_invoice_no: body.supplier_invoice_no ?? body.invoice_number,
    supplier_name: body.supplier_name,
    supplier_id: 44,
    invoice_date: body.invoice_date,
    subtotal: 10000,
    bill_discount: 0,
    freight_charges: 0,
    tax_total: 1200,
    cgst_total: 600,
    sgst_total: 600,
    igst_total: 0,
    cess_total: 0,
    round_off: 0,
    grand_total: 11200,
    paid_amount: 0,
    status: "received",
    items,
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

let server: ReturnType<typeof vi.fn>;

function stubServer(overrides: Record<string, unknown> = {}) {
  server = vi.fn(async (input: any, init: any) => {
    const url = String(input);
    const isRead = !init?.method || init.method === "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    // One bill, opened by the key the till filed it under: the screen reads what the server filed.
    const one = url.match(/\/api\/purchases\/([^/?]+)/);
    if (one && isRead) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: purchaseRecord({ external_id: decodeURIComponent(one[1]) }, overrides) }),
      } as any;
    }
    if (url.includes("?") || isRead) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) } as any;
    }
    return purchaseReply(body, overrides);
  });
  vi.stubGlobal("fetch", withMasters(server));
  return server;
}

function sentBody(callIndex = 0) {
  const call = server.mock.calls[callIndex] as any[];
  return JSON.parse(String(call[1].body));
}

describe("Purchase bill charges sent to the server (PUR-010..PUR-017, ONL-001, SYNC-007)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    await chargeHeadsStore.resetToDefaults();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends every charge line with the facts the server prices it on", async () => {
    stubServer();

    await purchaseService.recordInwardPurchaseBill(
      doc({
        charges: [
          { external_id: "chg-FREIGHT-200", head_code: "FREIGHT", amount: 200, gst_percent: 18 },
          { external_id: "chg-PACKING-100", head_code: "PACKING", amount: 100, gst_percent: 18 },
        ],
      })
    );

    const sent = sentBody();
    expect(sent.charges).toHaveLength(2);
    expect(sent.charges[0]).toMatchObject({
      external_id: "chg-FREIGHT-200",
      head_code: "FREIGHT",
      amount: 200,
      gst_percent: 18,
      treatment: "add_to_cost",
      spread_method: "value",
      itc_eligibility: "eligible",
      include_in_assessable: 0,
      paid_separately: 0,
    });
    expect(sent.charges[1]).toMatchObject({ head_code: "PACKING", amount: 100 });
  });

  it("sends an expensed and a blocked input charge exactly as keyed", async () => {
    stubServer();

    await purchaseService.recordInwardPurchaseBill(
      doc({
        charges: [
          { external_id: "chg-OTHER-100", head_code: "OTHER", amount: 100, gst_percent: 18, treatment: "expense" },
          {
            external_id: "chg-INS-BLOCKED",
            head_code: "INSURANCE",
            amount: 200,
            gst_percent: 18,
            treatment: "expense",
            itc_eligibility: "blocked",
          },
        ],
      })
    );

    const sent = sentBody();
    expect(sent.charges[0]).toMatchObject({ head_code: "OTHER", treatment: "expense" });
    expect(sent.charges[1]).toMatchObject({
      head_code: "INSURANCE",
      treatment: "expense",
      itc_eligibility: "blocked",
    });
  });

  it("sends who was paid, never what the store's policy says", async () => {
    stubServer();

    await purchaseService.recordInwardPurchaseBill(
      doc({
        charges: [
          {
            external_id: "chg-COURIER",
            head_code: "FREIGHT",
            amount: 200,
            gst_percent: 18,
            paid_separately: true,
            paid_to_label: "Ganga Courier",
          },
        ],
      })
    );

    const charge = sentBody().charges[0];
    expect(charge).toMatchObject({
      external_id: "chg-COURIER",
      paid_separately: 1,
      paid_to_label: "Ganga Courier",
    });
    // The server derives the payable membership from its own read of the setting.
    expect(Object.keys(charge)).not.toContain("in_payable");
  });

  it("carries legacy freight as one Freight charge instead of a scalar", async () => {
    stubServer();

    await purchaseService.recordInwardPurchaseBill(
      doc({ lines: [line({ pack_qty: 1, discount_percent: 10 })], freight_charges: 4 })
    );

    const sent = sentBody();
    expect(sent.charges).toHaveLength(1);
    expect(sent.charges[0]).toMatchObject({ head_code: "FREIGHT", amount: 4 });
  });

  it("keeps a credit charge negative on the wire", async () => {
    stubServer();

    await purchaseService.recordInwardPurchaseBill(
      doc({
        charges: [{ external_id: "chg-OTHER--100", head_code: "OTHER", amount: -100, gst_percent: 18 }],
      })
    );

    expect(sentBody().charges[0]).toMatchObject({ head_code: "OTHER", amount: -100 });
  });

  it("leaves stock, landed cost, expenses and charge rows to the server", async () => {
    stubServer();

    await purchaseService.recordInwardPurchaseBill(
      doc({
        charges: [
          { external_id: "chg-FREIGHT-200", head_code: "FREIGHT", amount: 200, gst_percent: 18 },
          { external_id: "chg-OTHER-100", head_code: "OTHER", amount: 100, gst_percent: 18, treatment: "expense" },
        ],
      })
    );

    expect(await sqliteStorage.findAll("purchase_charges")).toHaveLength(0);
    expect(await sqliteStorage.findAll("purchase_charge_allocations")).toHaveLength(0);
    expect(await sqliteStorage.findAll("expenses")).toHaveLength(0);
    expect(await sqliteStorage.findAll("product_batches")).toHaveLength(0);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    // The till keeps no book of its own: the register, the drawer and the print re-read the server.
    expect(await sqliteStorage.findAll("purchase_documents")).toHaveLength(0);
  });

  it("shows the number and totals the server filed, not the screen's preview", async () => {
    stubServer({
      subtotal: 10000,
      tax_total: 1254,
      cgst_total: 627,
      sgst_total: 627,
      grand_total: 11554,
    });

    const res = await purchaseService.recordInwardPurchaseBill(
      doc({
        charges: [{ external_id: "chg-FREIGHT-200", head_code: "FREIGHT", amount: 200, gst_percent: 18 }],
      })
    );

    expect(res.purchaseNumber).toBe("PUR/2026-27/0001");

    // What the screen shows afterwards is a fresh read of the store's row, so the figures are the
    // server's — the charge split it chose included, not what this till priced on the way out.
    const opened = await purchaseService.getPurchaseBillById(res.purchaseId);
    expect(opened?.document.purchase_number).toBe("PUR/2026-27/0001");
    expect(opened?.document.grand_total).toBe(11554);
    expect(opened?.document.tax_total).toBe(1254);
    expect(opened?.document.sync_state).toBe("synced");
    expect(await sqliteStorage.findById("purchase_documents", res.purchaseId)).toBeNull();
  });

  it("refuses a head this store does not have before anything is sent", async () => {
    stubServer();

    await expect(
      purchaseService.recordInwardPurchaseBill(
        doc({ charges: [{ head_code: "SOME_OTHER_STORE_HEAD", amount: 100, gst_percent: 18 }] })
      )
    ).rejects.toThrow(/rule R12/);

    expect(server).not.toHaveBeenCalled();
    expect(await sqliteStorage.findAll("purchase_documents")).toHaveLength(0);
  });

  it("refuses a bill whose charges would take the payable below zero, before sending", async () => {
    stubServer();

    await expect(
      purchaseService.recordInwardPurchaseBill(
        doc({ charges: [{ external_id: "chg-OTHER-big", head_code: "OTHER", amount: -20000, gst_percent: 18 }] })
      )
    ).rejects.toThrow(/below zero/);

    expect(server).not.toHaveBeenCalled();
  });

  it("a revise sends the corrected charge set to the same bill and never renumbers", async () => {
    stubServer();
    const created = await purchaseService.recordInwardPurchaseBill(
      doc({
        charges: [
          { external_id: "chg-FREIGHT-200", head_code: "FREIGHT", amount: 200, gst_percent: 18 },
          { external_id: "chg-OTHER-100", head_code: "OTHER", amount: 100, gst_percent: 18, treatment: "expense" },
        ],
      })
    );

    stubServer({ grand_total: 11254, tax_total: 1204, cgst_total: 602, sgst_total: 602 });
    const revised = await purchaseService.updatePurchaseBill(
      created.purchaseId,
      doc({ charges: [{ external_id: "chg-INSURANCE-50", head_code: "INSURANCE", amount: 50, gst_percent: 18 }] }),
      "charge corrected"
    );

    const putCall = server.mock.calls.find(([, init]: any[]) => init?.method === "PUT") as any[];
    expect(String(putCall[0])).toContain(`/api/purchases/${encodeURIComponent(created.purchaseId)}`);
    const sent = JSON.parse(String(putCall[1].body));
    expect(sent.charges).toHaveLength(1);
    expect(sent.charges[0]).toMatchObject({ head_code: "INSURANCE", amount: 50 });

    // The store's number did not move, and the totals on screen are the store's answer (ONL-001).
    expect(revised.purchaseNumber).toBe("PUR/2026-27/0001");
    const opened = await purchaseService.getPurchaseBillById(created.purchaseId);
    expect(opened?.document.purchase_number).toBe("PUR/2026-27/0001");
    expect(opened?.document.grand_total).toBe(11254);
    expect(await sqliteStorage.findById("purchase_documents", created.purchaseId)).toBeNull();
  });

  it("leaves an untouched bill priced exactly as it was before charges existed", () => {
    const totals = purchaseService.calculateDocumentTotals([line()], false, { freight_charges: 50 });
    expect(totals.grandTotal).toBe(11250);
    expect(totals.taxTotal).toBe(1200);
    expect(totals.roundOff).toBe(0);
  });
});
