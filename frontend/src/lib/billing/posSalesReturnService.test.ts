import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { posSalesReturnService } from "./posSalesReturnService";

/**
 * ONL-001 / T2.5 / T3.3: the store owns the quotation — it draws the number and does the GST math —
 * and since T3.3 the till holds no copy of it either. The row handed back is the store's reply in
 * memory, for the print and the conversion message, and nothing is written to the device database.
 */
describe("Quotations (RET-002) — the store files them and the till keeps no copy", () => {
  const line = (overrides: Record<string, unknown> = {}) => ({
    product_id: "p1",
    product_name: "Thermometer",
    batch_id: "b1",
    batch_no: "TH2601",
    expiry_date: "2028-05",
    qty: 5,
    unit_price: 200,
    gst_percent: 18,
    ...overrides,
  });

  const quotationReply = (overrides: Record<string, unknown> = {}) => ({
    success: true,
    quotation: {
      id: 88,
      external_id: "quotation_seed",
      invoice_number: "QUO/2026-27/0001",
      invoice_date: "2026-12-05",
      customer_name: "Dr. Rajesh",
      status: "issued",
      subtotal: 1000,
      taxable_subtotal: 1000,
      tax_total: 180,
      cgst_total: 90,
      sgst_total: 90,
      igst_total: 0,
      grand_total: 1180,
      items: [
        {
          id: 901,
          product_id: "p1",
          product_name: "Thermometer",
          batch_no: "TH2601",
          expiry_date: "2028-05-31",
          qty: 5,
          loose_qty: 0,
          units_per_pack: 1,
          unit_price: 200,
          gst_percent: 18,
          taxable_amount: 1000,
          total_amount: 1180,
        },
      ],
      ...overrides,
    },
  });

  const stubServer = (reply: unknown = quotationReply(), status = 201) => {
    const calls: Array<{ url: string; init: any }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        calls.push({ url: String(url), init });
        return { ok: status < 400, status, json: async () => reply };
      }),
    );
    return calls;
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("asks the store once and hands back the row the store drew", async () => {
    const calls = stubServer();

    const res = await posSalesReturnService.createQuotation(
      "QUOT-2026-001",
      "Dr. Rajesh",
      [line()],
      "exclusive",
      { customer_phone: "9876543210", place_of_supply: "32-Kerala" }
    );

    expect(res.success).toBe(true);
    expect(res.quotationId).toBe("88");
    expect(res.quotationNumber).toBe("QUO/2026-27/0001");

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/api/quotations");
    expect(calls[0].init.method).toBe("POST");

    const sent = JSON.parse(calls[0].init.body);
    expect(sent.external_id).toMatch(/^quotation_/);
    expect(sent.customer_name).toBe("Dr. Rajesh");
    expect(sent.place_of_supply).toBe("32-Kerala");
    expect(sent.status).toBe("issued");
    expect(sent.invoice_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(sent.items[0]).toMatchObject({
      product_id: "p1",
      batch_no: "TH2601",
      expiry_date: "2028-05",
      qty: 5,
      loose_qty: 0,
      units_per_pack: 1,
      unit_price: 200,
      gst_percent: 18,
    });
  });

  it("returns the store's figures without a book of its own", async () => {
    stubServer();
    const res = await posSalesReturnService.createQuotation(undefined, "Dr. Rajesh", [line()]);
    expect(res.quotationNumber).toBe("QUO/2026-27/0001");

    // The bills screen reads quotations from the store's list, so a save that also wrote a device
    // row would leave a second, unstamped copy of the same bill on the till.
    const source = readFileSync(join(process.cwd(), "src/lib/billing/posSalesReturnService.ts"), "utf8");
    expect(source).not.toContain("sqliteStorage");
    expect(source).not.toContain("invoice_items");
    expect(source).not.toContain("sync_state");
  });

  it("asks the store to convert and shows the status it answers", async () => {
    const createCalls = stubServer();
    const res = await posSalesReturnService.createQuotation(undefined, "Acme Traders", [
      line({ qty: 2, unit_price: 300, discount_percent: 10 }),
    ]);
    expect(createCalls).toHaveLength(1);

    const convertCalls = stubServer(
      quotationReply({
        status: "converted",
        grand_total: 1180,
        external_id: JSON.parse(createCalls[0].init.body).external_id,
      }),
      200
    );

    const convRes = await posSalesReturnService.convertQuotationToInvoice(res.quotationId);

    expect(convRes.success).toBe(true);
    expect(convRes.quotation.status).toBe("converted");
    expect(convRes.quotation.invoice_number).toBe("QUO/2026-27/0001");
    expect(convRes.quotation.grand_total).toBe(1180);
    expect(convertCalls).toHaveLength(1);
    expect(convertCalls[0].url).toContain("/api/quotations/88/convert");
    expect(JSON.parse(convertCalls[0].init.body).id).toBe("88");
  });

  it("refuses an empty quotation before asking the store", async () => {
    const calls = stubServer();

    await expect(posSalesReturnService.createQuotation(undefined, "Nobody", [])).rejects.toThrow(
      /without line items/i
    );

    expect(calls).toHaveLength(0);
  });

  it("passes the store's refusal through and asks once", async () => {
    const calls = stubServer(
      {
        code: "BATCH_QTY_INVALID",
        rule: "pack_units",
        line: 1,
        field: "items.0.qty",
        message: "Qty in batch units (packs) must be at least 1.",
        fix: "Split the line into loose quantities.",
      },
      422
    );

    await expect(posSalesReturnService.createQuotation(undefined, "Dr. Rajesh", [line()])).rejects.toThrow(
      /Line 1: Qty in batch units \(packs\) must be at least 1\./i
    );

    expect(calls).toHaveLength(1);
  });
});
