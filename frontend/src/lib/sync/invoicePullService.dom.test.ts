import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { storeDeviceService } from "../auth/storeDeviceService";
import { pullServerInvoices } from "./invoicePullService";

/**
 * The invoice list is tenant data behind the device guard. These tests pin the two
 * halves of the fix: the pull asks as the counter that owns the till, and what comes
 * back — lines, tenders and income ledgers — is written into the one local book the
 * reports read. A bill the till has not pushed yet must survive untouched.
 */
const serverBill = (overrides: Record<string, unknown> = {}) => ({
  id: 101,
  store_id: 7,
  invoice_number: "S-101",
  invoice_date: "2026-11-20",
  module_key: "invoice",
  customer_name: "Walk-in Customer",
  subtotal: 100,
  taxable_subtotal: 100,
  tax_total: 12,
  cgst_total: 6,
  sgst_total: 6,
  igst_total: 0,
  grand_total: 112,
  paid_amount: 112,
  payment_mode: "Cash",
  payment_status: "paid",
  status: "issued",
  counter_code: "C02",
  created_at: "2026-11-20T10:00:00.000000Z",
  updated_at: "2026-11-27T09:00:00.000000Z",
  items: [
    {
      id: 501,
      product_id: 3,
      product_name: "Crocin 650",
      qty: 1,
      unit_price: 100,
      gst_percent: 12,
      cgst_amount: 6,
      sgst_amount: 6,
      total_amount: 112,
    },
  ],
  payments: [{ id: 900, invoice_id: 101, payment_mode: "Cash", amount: 112 }],
  charges: [
    {
      id: 1,
      external_id: "chg_courier",
      head_code: "COURIER",
      head_name: "Courier Charges Collected",
      amount: 100,
      gst_percent: 18,
      taxable_amount: 100,
      cgst_amount: 9,
      sgst_amount: 9,
      total_amount: 118,
      source: "manual",
      allocations: [
        { id: 4, invoice_item_id: 501, allocated_amount: 100, basis_amount: 100, basis_share: 1 },
      ],
    },
  ],
  ...overrides,
});

describe("invoicePullService.pullServerInvoices", () => {
  const originalFetch = globalThis.fetch;
  let requests: { url: string; headers: Record<string, string> }[] = [];

  const respondWith = (body: unknown, status = 200) => {
    globalThis.fetch = (async (url: any, init: any) => {
      requests.push({ url: String(url), headers: (init?.headers || {}) as Record<string, string> });
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      } as any;
    }) as any;
  };

  const page = (rows: unknown[], overrides: Record<string, unknown> = {}) => ({
    data: rows,
    total: rows.length,
    last_page: 1,
    total_store_invoices: rows.length,
    ...overrides,
  });

  beforeEach(() => {
    getMockDatabase().reset();
    getMockDatabase().setStore("7");
    window.localStorage.clear();
    window.localStorage.setItem("lamsuite_active_store_id", "7");
    requests = [];
    vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({
      "X-Device-Token": "tok_counter_c01",
      "X-Device-UUID": "uuid_c01",
      "X-Store-Id": "7",
      "Store-Id": "7",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    window.localStorage.clear();
  });

  it("asks as the counter, mirroring the bill's lines, tenders and income ledgers", async () => {
    respondWith(page([serverBill()]));

    const result = await pullServerInvoices({
      storeId: "7",
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      perPage: 100,
      force: true,
    });

    expect(result.ok).toBe(true);
    expect(result.ingested).toBe(1);
    expect(requests).toHaveLength(1);
    expect(requests[0].headers["X-Device-Token"]).toBe("tok_counter_c01");
    expect(requests[0].url).toContain("/api/invoices?");
    expect(requests[0].url).toContain("store_id=7");
    expect(requests[0].url).toContain("start_date=2026-11-01");

    const invoice = await sqliteStorage.findById<Record<string, any>>("invoices", "101");
    expect(invoice).toMatchObject({
      id: "101",
      invoice_number: "S-101",
      grand_total: 112,
      sync_state: "synced",
      status: "issued",
    });

    const items = (await sqliteStorage.findAll<Record<string, any>>("invoice_items")).filter(
      (row) => String(row.invoice_id) === "101"
    );
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("item_501");

    const payments = (await sqliteStorage.findAll<Record<string, any>>("invoice_payments")).filter(
      (row) => String(row.invoice_id) === "101"
    );
    expect(payments).toHaveLength(1);
    expect(payments[0].amount).toBe(112);

    const charges = (await sqliteStorage.findAll<Record<string, any>>("invoice_charges")).filter(
      (row) => String(row.invoice_id) === "101"
    );
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({ head_code: "COURIER", total_amount: 118, source: "manual" });

    const allocations = (
      await sqliteStorage.findAll<Record<string, any>>("invoice_charge_allocations")
    ).filter((row) => String(row.invoice_charge_id) === String(charges[0].id));
    expect(allocations).toHaveLength(1);
    expect(allocations[0].invoice_item_id).toBe("item_501");
  });

  it("reports the guard's refusal instead of pretending the book is empty", async () => {
    respondWith({ message: "Device authentication token is required." }, 401);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await pullServerInvoices({ storeId: "7", force: true });

    expect(result).toMatchObject({ ok: false, status: 401, ingested: 0 });
    expect(result.invoices).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    expect(await sqliteStorage.findAll("invoices")).toHaveLength(0);
  });

  it("never overwrites a bill this till has not pushed yet", async () => {
    await sqliteStorage.insertRecord("invoices", "ext_9", {
      id: "ext_9",
      external_id: "ext_9",
      store_id: "7",
      invoice_number: "S-101",
      invoice_date: "2026-11-20",
      grand_total: 90,
      sync_state: "pending",
      status: "issued",
    });
    respondWith(page([serverBill()]));

    const result = await pullServerInvoices({ storeId: "7", force: true });

    expect(result).toMatchObject({ ok: true, ingested: 0, skipped: 1 });
    const rows = await sqliteStorage.findAll<Record<string, any>>("invoices");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "ext_9", grand_total: 90, sync_state: "pending" });
  });

  it("walks every page of the window", async () => {
    globalThis.fetch = (async (url: any) => {
      requests.push({ url: String(url), headers: {} });
      const isFirst = /[&?]page=1(&|$)/.test(String(url));
      return {
        ok: true,
        status: 200,
        json: async () =>
          page([serverBill({ id: isFirst ? 101 : 102, invoice_number: isFirst ? "S-101" : "S-102" })], {
            last_page: 2,
            total: 2,
            total_store_invoices: 2,
          }),
      } as any;
    }) as any;

    const result = await pullServerInvoices({ storeId: "7", perPage: 100, maxPages: 10, force: true });

    expect(result.ok).toBe(true);
    expect(requests.map((r) => r.url)).toEqual([
      expect.stringMatching(/[&?]page=1&/),
      expect.stringMatching(/[&?]page=2&/),
    ]);
    expect(await sqliteStorage.findById("invoices", "101")).toBeTruthy();
    expect(await sqliteStorage.findById("invoices", "102")).toBeTruthy();
  });

  it("asks only for what moved since the watermark and reports the newest stamp", async () => {
    respondWith(page([serverBill()]));

    const result = await pullServerInvoices({
      storeId: "7",
      updatedSince: "2026-11-27T00:00:00.000Z",
      force: true,
    });

    expect(requests[0].url).toContain("updated_since=");
    expect(result.latestUpdatedAt).toBe("2026-11-27T09:00:00.000Z");
  });

  it("does nothing at all when the till has no server store open", async () => {
    window.localStorage.removeItem("lamsuite_active_store_id");
    respondWith(page([serverBill()]));

    const result = await pullServerInvoices({});

    expect(result.ok).toBe(false);
    expect(requests).toHaveLength(0);
  });
});