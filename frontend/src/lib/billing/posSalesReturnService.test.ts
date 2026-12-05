import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { posSalesReturnService } from "./posSalesReturnService";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";

/**
 * ONL-001 / T2.5: the server owns the quotation. It draws the number, it does the
 * GST math, and the till only ever caches the row it is handed back — nothing is
 * previewed or queued locally.
 */
describe("Quotations (RET-002) — the server files them", () => {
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

  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sends one quotation write and keeps the server's number and lines", async () => {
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

    const stored = await sqliteStorage.findById<{
      module_key: string;
      status: string;
      sync_state: string;
      invoice_number: string;
      server_id: string;
      grand_total: number;
    }>("invoices", res.quotationId);
    expect(stored).toMatchObject({
      module_key: "quotation",
      status: "issued",
      sync_state: "synced",
      invoice_number: "QUO/2026-27/0001",
      server_id: "88",
      grand_total: 1180,
    });

    const items = await sqliteStorage.findAll<{ invoice_id: string; batch_no: string; expiry_date: string }>(
      "invoice_items"
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ invoice_id: "88", batch_no: "TH2601", expiry_date: "2028-05-31" });

    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });

  it("asks the server to convert and mirrors the status it returns", async () => {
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
    expect(convRes.quotation.grand_total).toBe(1180);

    expect(convertCalls).toHaveLength(1);
    expect(convertCalls[0].url).toContain("/api/quotations/88/convert");
    expect(JSON.parse(convertCalls[0].init.body).id).toBe("88");

    const storedAfter = await sqliteStorage.findById<{ status: string; sync_state: string }>(
      "invoices",
      res.quotationId
    );
    expect(storedAfter).toMatchObject({ status: "converted", sync_state: "synced" });
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });

  it("refuses an empty quotation before asking the server", async () => {
    const calls = stubServer();

    await expect(
      posSalesReturnService.createQuotation(undefined, "Nobody", [])
    ).rejects.toThrow(/without line items/i);

    expect(calls).toHaveLength(0);
  });

  it("passes the server's refusal through and caches nothing", async () => {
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

    await expect(
      posSalesReturnService.createQuotation(undefined, "Dr. Rajesh", [line()])
    ).rejects.toThrow(/Line 1: Qty in batch units \(packs\) must be at least 1\./i);

    expect(calls).toHaveLength(1);
    expect(await sqliteStorage.findAll("invoices")).toHaveLength(0);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });
});
