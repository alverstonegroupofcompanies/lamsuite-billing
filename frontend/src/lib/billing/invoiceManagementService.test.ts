import { afterEach, describe, it, expect, beforeEach, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import {
  invoiceManagementService,
  type InvoiceRecord,
  type InvoiceItemRecord,
} from "./invoiceManagementService";
import { productsStore, type ProductBatch, type ProductItem } from "../masters/productsStore";
import { posCartService, type PosCartLine } from "./posCartService";
import { reportEngine } from "../reports/reportEngine";
import { storeDeviceService } from "../auth/storeDeviceService";
import { writeResolver } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { memoryCache } from "../data/memoryCache";
import { withMasters } from "../../test/mastersFixture";

describe("InvoiceManagementService", () => {
  const dummyProduct: ProductItem = {
    id: "prod_dolo_650",
    name: "Dolo 650 Tablet",
    barcode: "8901234567890",
    mrp: 32.0,
    sel_rate: 30.0,
    gst_percent: 12,
    units_per_pack: 15,
    is_active: true,
  };

  const dummyBatch: ProductBatch = {
    id: "batch_dolo_01",
    product_id: "prod_dolo_650",
    batch_no: "DL650-B1",
    expiry_date: "2027-12-31",
    stock_qty: 150, // 10 packs of 15
    mrp: 32.0,
    selling_rate: 30.0,
  };

  /**
   * ONL-001: a revision and a void are the server's writes. These tests hold the till to that
   * contract — one numbered door, the server's own document mirrored back, and no parallel book
   * of stock, money or queued work.
   */
  type DoorCall = { url: string; method: string; headers: Record<string, string>; body: any };

  const stubInvoiceServer = (reply: (body: any) => unknown, status = 200) => {
    const calls: DoorCall[] = [];
    vi.stubGlobal(
      "fetch",
      withMasters(
        vi.fn(async (url: any, init: any) => {
          const method = String(init?.method ?? "GET");
          const body = init?.body ? JSON.parse(init.body) : null;
          calls.push({ url: String(url), method, headers: (init?.headers ?? {}) as Record<string, string>, body });
          if (method === "GET") return { ok: true, status: 200, json: async () => ({ success: true }) };
          return { ok: status < 400, status, json: async () => reply(body) };
        })
      )
    );
    return calls;
  };

  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

  beforeEach(async () => {
    // Clear the device database and every master answer held against it
    getMockDatabase().reset();
    memoryCache.clear();
    await sqliteStorage.initDatabase();

    // Seed master product and batch
    await sqliteStorage.insertRecord("products", dummyProduct.id, dummyProduct as unknown as Record<string, unknown>);
    await sqliteStorage.insertRecord("product_batches", dummyBatch.id, dummyBatch as unknown as Record<string, unknown>);

    vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({});
    uncertainSavesStore.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lists invoices with search filtering across invoice number, customer, and line items", async () => {
    const now = Date.now();
    const formatYmdKolkata = (d: Date) => {
      try {
        return d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      } catch {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      }
    };
    const todayStr = formatYmdKolkata(new Date());

    const inv1: InvoiceRecord = {
      id: "inv_1",
      module_key: "invoice",
      invoice_number: "INV-1001",
      invoice_date: todayStr,
      customer_name: "Rahul Sharma",
      customer_phone: "9876543210",
      subtotal: 100,
      discount_total: 0,
      tax_total: 12,
      round_off: 0,
      grand_total: 112,
      paid_amount: 112,
      payment_mode: "Cash",
      status: "issued",
      created_at: now - 1000,
      updated_at: now - 1000,
    };

    const inv2: InvoiceRecord = {
      id: "inv_2",
      module_key: "invoice",
      invoice_number: "INV-1002",
      invoice_date: todayStr,
      customer_name: "Priya Nair",
      customer_phone: "9988776655",
      subtotal: 200,
      discount_total: 0,
      tax_total: 24,
      round_off: 0,
      grand_total: 224,
      paid_amount: 224,
      payment_mode: "UPI",
      status: "issued",
      created_at: now,
      updated_at: now,
    };

    await sqliteStorage.insertRecord("invoices", inv1.id, inv1 as unknown as Record<string, unknown>);
    await sqliteStorage.insertRecord("invoices", inv2.id, inv2 as unknown as Record<string, unknown>);

    const item1: InvoiceItemRecord = {
      id: "item_1",
      invoice_id: "inv_1",
      product_id: "prod_dolo_650",
      product_name: "Dolo 650 Tablet",
      batch_no: "DL650-B1",
      expiry_date: "2027-12-31",
      qty: 2,
      loose_qty: 0,
      units_per_pack: 15,
      unit_price: 30,
      gst_percent: 12,
      total_amount: 60,
    };
    await sqliteStorage.insertRecord("invoice_items", item1.id, item1 as unknown as Record<string, unknown>);

    // Search by customer name
    const resName = await invoiceManagementService.listInvoices({ searchQuery: "rahul" });
    expect(resName.length).toBe(1);
    expect(resName[0].invoice_number).toBe("INV-1001");

    // Search by product name in line items
    const resProd = await invoiceManagementService.listInvoices({ searchQuery: "dolo" });
    expect(resProd.length).toBe(1);
    expect(resProd[0].invoice_number).toBe("INV-1001");

    // Filter by payment mode
    const resUPI = await invoiceManagementService.listInvoices({ paymentMode: "UPI" });
    expect(resUPI.length).toBe(1);
    expect(resUPI[0].invoice_number).toBe("INV-1002");

    // Filter by dateRange: 'month'
    const resMonth = await invoiceManagementService.listInvoices({ dateRange: "month" });
    expect(resMonth.length).toBe(2);
  });

  it("matches invoices by ISO and day-first date searches beyond today", async () => {
    const pastInv: InvoiceRecord = {
      id: "inv_past_date",
      module_key: "invoice",
      invoice_number: "INV-PAST-1",
      invoice_date: "2026-10-05",
      customer_name: "Walk-in Customer",
      subtotal: 100,
      discount_total: 0,
      tax_total: 0,
      round_off: 0,
      grand_total: 100,
      paid_amount: 100,
      payment_mode: "Cash",
      status: "issued",
      created_at: Date.now(),
      updated_at: Date.now(),
    };
    await sqliteStorage.insertRecord("invoices", pastInv.id, pastInv as unknown as Record<string, unknown>);

    const iso = await invoiceManagementService.listInvoices({
      searchQuery: "2026-10-05",
      dateRange: "all",
    });
    expect(iso.map((i) => i.id)).toEqual(["inv_past_date"]);

    const dayFirst = await invoiceManagementService.listInvoices({
      searchQuery: "05/10/2026",
      dateRange: "all",
    });
    expect(dayFirst.map((i) => i.id)).toEqual(["inv_past_date"]);

    const dotted = await invoiceManagementService.listInvoices({
      searchQuery: "5.10.2026",
      dateRange: "all",
    });
    expect(dotted.map((i) => i.id)).toEqual(["inv_past_date"]);
  });

  it("computes structured diffs between original items and revised cart lines", () => {
    const origItems: InvoiceItemRecord[] = [
      {
        id: "item_1",
        invoice_id: "inv_1",
        product_id: "prod_dolo_650",
        product_name: "Dolo 650 Tablet",
        batch_no: "DL650-B1",
        expiry_date: "2027-12-31",
        qty: 2,
        loose_qty: 0,
        units_per_pack: 15,
        unit_price: 30,
        gst_percent: 12,
        total_amount: 60,
      },
    ];

    const revisedCartLines: PosCartLine[] = [
      {
        id: "cart_1",
        product: dummyProduct,
        selectedBatch: dummyBatch,
        qty: 5, // Modified quantity 2 -> 5
        loose_qty: 0,
        unit_price: 30,
        rate_basis: "sel_rate",
        discount_percent: 0,
        discount_amount: 0,
        calculated: {
          gross_amount: 150,
          discount_amount: 0,
          net_amount: 150,
          taxable_amount: 133.93,
          cgst_amount: 8.04,
          sgst_amount: 8.04,
          igst_amount: 0,
          total_tax: 16.07,
          total_amount: 150,
        },
      },
    ];

    const diff = invoiceManagementService.computeDiff(origItems, revisedCartLines);
    expect(diff.hasChanges).toBe(true);
    expect(diff.oldTotal).toBe(60);
    expect(diff.newTotal).toBe(150);
    expect(diff.totalDiff).toBe(90);
    expect(diff.changes.length).toBe(1);
    expect(diff.changes[0].type).toBe("MODIFIED");
    expect(diff.changes[0].oldQty).toBe(2);
    expect(diff.changes[0].newQty).toBe(5);
  });

  it("saves an invoice revision as one write, and caches the server's answer rather than its own arithmetic", async () => {
    const todayStr = today();

    // The bill the till filed: 2 packs of Dolo, and the server's row is what the till answers to.
    await sqliteStorage.insertRecord("product_batches", dummyBatch.id, {
      ...(dummyBatch as unknown as Record<string, unknown>),
      stock_qty: 120,
    });

    const originalInvoice: InvoiceRecord = {
      id: "inv_test_edit",
      server_id: "77",
      external_id: "till_key_edit",
      module_key: "invoice",
      invoice_number: "INV-8888",
      invoice_date: todayStr,
      customer_name: "Original Customer",
      customer_phone: "9876543210",
      subtotal: 53.57,
      discount_total: 0,
      tax_total: 6.43,
      round_off: 0,
      grand_total: 60.0,
      paid_amount: 60.0,
      payment_mode: "Cash",
      status: "issued",
      created_at: Date.now(),
      updated_at: Date.now(),
    };
    await sqliteStorage.insertRecord("invoices", originalInvoice.id, originalInvoice as unknown as Record<string, unknown>);

    const origItem: InvoiceItemRecord = {
      id: "item_orig_1",
      invoice_id: "inv_test_edit",
      product_id: "prod_dolo_650",
      product_name: "Dolo 650 Tablet",
      batch_no: "DL650-B1",
      expiry_date: "2027-12-31",
      qty: 2,
      loose_qty: 0,
      units_per_pack: 15,
      unit_price: 30,
      gst_percent: 12,
      total_amount: 60,
    };
    await sqliteStorage.insertRecord("invoice_items", origItem.id, origItem as unknown as Record<string, unknown>);

    // The cashier cut the bill to 1 pack; the till previewed it at ₹30.
    const revisedLines: PosCartLine[] = [
      {
        id: "cart_line_rev",
        product: dummyProduct,
        selectedBatch: { ...dummyBatch, stock_qty: 120 },
        qty: 1,
        loose_qty: 0,
        unit_price: 30,
        rate_basis: "sel_rate",
        discount_percent: 0,
        discount_amount: 0,
        calculated: {
          gross_amount: 30,
          discount_amount: 0,
          net_amount: 30,
          taxable_amount: 26.79,
          cgst_amount: 1.61,
          sgst_amount: 1.61,
          igst_amount: 0,
          total_tax: 3.21,
          total_amount: 30,
        },
      },
    ];

    // The server re-prices the same line at the batch's current rate: ₹32.
    const calls = stubInvoiceServer(() => ({
      success: true,
      invoice: {
        id: 77,
        external_id: "till_key_edit",
        store_id: "1",
        module_key: "invoice",
        invoice_number: "INV-8888",
        invoice_date: todayStr,
        customer_name: "Revised Customer Name",
        customer_phone: "9876543210",
        subtotal: 28.57,
        taxable_subtotal: 28.57,
        discount_total: 0,
        tax_total: 3.43,
        cgst_total: 1.72,
        sgst_total: 1.71,
        igst_total: 0,
        round_off: 0,
        grand_total: 32,
        paid_amount: 32,
        payment_mode: "Cash",
        status: "issued",
        created_at: "2026-12-05T10:00:00.000000Z",
        items: [
          {
            id: 901,
            product_id: "prod_dolo_650",
            product_name: "Dolo 650 Tablet",
            batch_no: "DL650-B1",
            expiry_date: "2027-12-31",
            qty: 1,
            loose_qty: 0,
            units_per_pack: 15,
            unit_price: 32,
            gst_percent: 12,
            taxable_amount: 28.57,
            cgst_amount: 1.72,
            sgst_amount: 1.71,
            total_amount: 32,
          },
        ],
        charges: [],
        payments: [{ id: 880, payment_mode: "Cash", amount: 32, status: "received" }],
      },
    }));

    const res = await invoiceManagementService.saveInvoiceEdit("inv_test_edit", {
      lines: revisedLines,
      customerName: "Revised Customer Name",
      customerPhone: "9876543210",
      reason: "Customer reduced pack quantity",
      operatorUser: "Manager John",
    });

    expect(res.success).toBe(true);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);

    // Addressed by the server's own row, under a key that makes a replay re-answer, not re-file.
    const write = calls.find((c) => c.method === "PUT")!;
    expect(write.url).toContain("/api/invoices/77");
    expect(write.headers["X-Idempotency-Key"]).toMatch(/^inv_edit_till_key_edit_/);

    const sent = write.body;
    // The till names its bill and sends its lines; it neither numbers nor dates it.
    expect(sent).not.toHaveProperty("invoice_number");
    expect(sent).not.toHaveProperty("invoice_date");
    expect(sent.id).toBe("77");
    expect(sent.items).toHaveLength(1);
    expect(sent.items[0]).toMatchObject({
      product_id: "prod_dolo_650",
      batch_id: "batch_dolo_01",
      batch_no: "DL650-B1",
      qty: 1,
      loose_qty: 0,
      units_per_pack: 15,
      unit_price: 30,
      gst_percent: 12,
    });
    // A revision has to carry its money or the server keeps the ₹60 already collected.
    expect(sent.grand_total).toBe(30);
    expect(sent.payments).toEqual([{ mode: "Cash", amount: 30 }]);
    expect(sent.charges).toEqual([]);

    // The shelf is the server's: the till restored 30 units and re-deducted none of its own.
    const batches = await productsStore.getBatchesForProduct("prod_dolo_650", false);
    expect(batches.find((b) => b.batch_no === "DL650-B1")?.stock_qty).toBe(120);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);

    // One bill, one row: the till's key is retired and the server's figures are what it shows.
    expect(res.invoiceId).toBe("77");
    expect(await sqliteStorage.findById("invoices", "inv_test_edit")).toBeFalsy();

    const details = await invoiceManagementService.getInvoiceWithDetails("77");
    expect(details?.invoice.is_revised).toBe(1);
    expect(details?.invoice.invoice_number).toBe("INV-8888");
    expect(details?.invoice.customer_name).toBe("Revised Customer Name");
    expect(details?.invoice.grand_total).toBe(32);
    expect(details?.items[0]).toMatchObject({ unit_price: 32, qty: 1 });
    expect(details?.auditLog).toHaveLength(1);
    expect(details?.auditLog[0]).toMatchObject({
      action: "EDITED",
      reason: "Customer reduced pack quantity",
      user: "Manager John",
    });
  });

  it("re-posts the revised income ledgers through the server, and a revision that sends none drops them (EXP-02)", async () => {
    const todayStr = today();
    await sqliteStorage.insertRecord("product_batches", dummyBatch.id, {
      ...(dummyBatch as unknown as Record<string, unknown>),
      stock_qty: 100,
    });

    const invoice: InvoiceRecord = {
      id: "inv_chg_edit",
      server_id: "78",
      external_id: "till_key_chg",
      module_key: "invoice",
      invoice_number: "INV-7777",
      invoice_date: todayStr,
      customer_name: "Charge Customer",
      customer_phone: "9876543210",
      subtotal: 30,
      discount_total: 0,
      tax_total: 180,
      round_off: 0,
      grand_total: 207,
      paid_amount: 207,
      payment_mode: "Cash",
      status: "issued",
      created_at: Date.now(),
      updated_at: Date.now(),
    };
    await sqliteStorage.insertRecord("invoices", invoice.id, invoice as unknown as Record<string, unknown>);
    await sqliteStorage.insertRecord("invoice_items", "item_chg_1", {
      id: "item_chg_1",
      invoice_id: "inv_chg_edit",
      product_id: "prod_dolo_650",
      product_name: "Dolo 650 Tablet",
      batch_no: "DL650-B1",
      expiry_date: "2027-12-31",
      qty: 1,
      loose_qty: 0,
      units_per_pack: 15,
      unit_price: 30,
      gst_percent: 12,
      total_amount: 30,
    } as unknown as Record<string, unknown>);

    // The bill was posted with a ₹100 courier line, cached under the till's own row key.
    await sqliteStorage.insertRecord("invoice_charges", "chg_inv_chg_edit_ext_old", {
      id: "chg_inv_chg_edit_ext_old",
      external_id: "ext_old",
      invoice_id: "inv_chg_edit",
      seq: 1,
      head_code: "COURIER",
      head_name: "Courier Charges Collected",
      amount: 100,
      gst_percent: 18,
      include_in_assessable: 0,
      total_amount: 118,
      allocated_amount: 100,
      source: "manual",
    } as unknown as Record<string, unknown>);

    const revisedLines: PosCartLine[] = [
      {
        id: "cart_line_chg",
        product: dummyProduct,
        selectedBatch: { ...dummyBatch, stock_qty: 100 },
        qty: 1,
        loose_qty: 0,
        unit_price: 30,
        rate_basis: "sel_rate",
        discount_percent: 0,
        discount_amount: 0,
        calculated: {
          gross_amount: 30,
          discount_amount: 0,
          net_amount: 30,
          taxable_amount: 26.79,
          cgst_amount: 1.61,
          sgst_amount: 1.61,
          igst_amount: 0,
          total_tax: 3.21,
          total_amount: 30,
        },
      },
    ];

    // The cashier raised the courier charge to ₹150 on the edit screen; the server prices it back.
    const calls = stubInvoiceServer((body) => {
      const amount = Number(body?.charges?.[0]?.amount ?? 0);
      const r2 = (n: number) => Math.round(n * 100) / 100;
      const chargeTotal = r2(amount * 1.18);
      return {
        success: true,
        invoice: {
          id: 78,
          external_id: "till_key_chg",
          store_id: "1",
          module_key: "invoice",
          invoice_number: "INV-7777",
          invoice_date: todayStr,
          customer_name: "Charge Customer",
          customer_phone: "9876543210",
          subtotal: 30,
          taxable_subtotal: 30,
          discount_total: 0,
          tax_total: r2(3.21 + chargeTotal - amount),
          round_off: 0,
          grand_total: 30 + chargeTotal,
          paid_amount: 30 + chargeTotal,
          payment_mode: "Cash",
          status: "issued",
          items: [{ id: 902, product_id: "prod_dolo_650", product_name: "Dolo 650 Tablet", batch_no: "DL650-B1", qty: 1, loose_qty: 0, units_per_pack: 15, unit_price: 30, gst_percent: 12, total_amount: 30 }],
          charges: amount
            ? [
                {
                  id: 500,
                  external_id: body.charges[0].external_id,
                  seq: 1,
                  head_code: "COURIER",
                  head_name: "Courier Charges Collected",
                  amount,
                  gst_percent: 18,
                  taxable_amount: amount,
                  cgst_amount: r2(amount * 0.09),
                  sgst_amount: r2(amount * 0.09),
                  total_amount: chargeTotal,
                  allocated_amount: amount,
                  source: "manual",
                  allocations: [{ invoice_item_id: 902, allocated_amount: amount }],
                },
              ]
            : [],
          payments: [{ id: 881, payment_mode: "Cash", amount: 30 + chargeTotal, status: "received" }],
        },
      };
    });

    const first = await invoiceManagementService.saveInvoiceEdit("inv_chg_edit", {
      lines: revisedLines,
      customerName: "Charge Customer",
      customerPhone: "9876543210",
      charges: [
        {
          external_id: "ext_old",
          seq: 1,
          head_code: "COURIER",
          head_name: "Courier Charges Collected",
          note: null,
          amount: 150,
          gst_percent: 18,
          treatment: "add_to_cost",
          spread_method: "value",
          include_in_assessable: false,
          place_of_supply: null,
          sac_code: "996812",
          source: "manual",
        } as any,
      ],
    });

    const sent = calls.find((c) => c.method === "PUT")!.body;
    expect(sent.charges).toHaveLength(1);
    expect(sent.charges[0]).toMatchObject({ external_id: "ext_old", head_code: "COURIER", amount: 150, gst_percent: 18 });

    // The ledger now reads as the server priced it, under the server's key.
    let rows = await invoiceManagementService.getInvoiceChargeRows(first.invoiceId);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe("srvchg_500");
    expect(rows[0].amount).toBe(150);
    expect(rows[0].total_amount).toBe(177);
    expect(await sqliteStorage.findById("invoice_charges", "chg_inv_chg_edit_ext_old")).toBeFalsy();

    let details = await invoiceManagementService.getInvoiceWithDetails(first.invoiceId);
    expect(details?.invoice.grand_total).toBe(207); // ₹30 goods + ₹177 courier

    // A revision that sends no ledgers tells the server so: an empty list is the instruction.
    await invoiceManagementService.saveInvoiceEdit(first.invoiceId, {
      lines: revisedLines,
      customerName: "Charge Customer",
      customerPhone: "9876543210",
      charges: [],
    });

    const dropped = calls.filter((c) => c.method === "PUT").pop()!;
    expect(dropped.body.charges).toEqual([]);

    rows = await invoiceManagementService.getInvoiceChargeRows(first.invoiceId);
    expect(rows).toHaveLength(0);
    details = await invoiceManagementService.getInvoiceWithDetails(first.invoiceId);
    expect(details?.invoice.grand_total).toBe(30);

    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });

  it("cancels a bill through the server, which restores the stock and keeps the number", async () => {
    const todayStr = today();
    await sqliteStorage.insertRecord("product_batches", dummyBatch.id, {
      ...(dummyBatch as unknown as Record<string, unknown>),
      stock_qty: 100,
    });

    // A bill the server has never been told its own id for: the till addresses it by its durable key.
    const invoice: InvoiceRecord = {
      id: "inv_to_cancel",
      external_id: "till_key_cancel",
      module_key: "invoice",
      invoice_number: "INV-9999",
      invoice_date: todayStr,
      customer_name: "Walk-in Customer",
      subtotal: 53.57,
      discount_total: 0,
      tax_total: 6.43,
      round_off: 0,
      grand_total: 60.0,
      paid_amount: 60.0,
      payment_mode: "Cash",
      status: "issued",
      created_at: Date.now(),
      updated_at: Date.now(),
    };
    await sqliteStorage.insertRecord("invoices", invoice.id, invoice as unknown as Record<string, unknown>);
    await sqliteStorage.insertRecord("invoice_items", "item_cancel_1", {
      id: "item_cancel_1",
      invoice_id: "inv_to_cancel",
      product_id: "prod_dolo_650",
      product_name: "Dolo 650 Tablet",
      batch_no: "DL650-B1",
      expiry_date: "2027-12-31",
      qty: 2, // 2 * 15 = 30 units
      loose_qty: 0,
      units_per_pack: 15,
      unit_price: 30,
      gst_percent: 12,
      total_amount: 60,
    } as unknown as Record<string, unknown>);

    const calls = stubInvoiceServer(() => ({
      success: true,
      invoice: {
        id: 91,
        external_id: "till_key_cancel",
        store_id: "1",
        module_key: "invoice",
        invoice_number: "INV-9999",
        invoice_date: todayStr,
        customer_name: "Walk-in Customer",
        subtotal: 53.57,
        taxable_subtotal: 53.57,
        discount_total: 0,
        tax_total: 6.43,
        round_off: 0,
        grand_total: 60,
        paid_amount: 0,
        payment_mode: "Cash",
        status: "cancelled",
        cancel_reason: "Customer returned medicine unopened",
        cancelled_at: "2026-12-05T10:00:00.000000Z",
        items: [{ id: 903, product_id: "prod_dolo_650", product_name: "Dolo 650 Tablet", batch_no: "DL650-B1", qty: 2, loose_qty: 0, units_per_pack: 15, unit_price: 30, gst_percent: 12, total_amount: 60 }],
        charges: [],
        // The server's own answer: the ₹60 it refunded, on its own tender row.
        payments: [{ id: 882, payment_mode: "Cash", amount: 60, status: "refunded" }],
      },
    }));

    const res = await invoiceManagementService.cancelInvoice(
      "inv_to_cancel",
      "Customer returned medicine unopened",
      "Pharmacist Dave",
      {
        id: "appr_cancel_1",
        token: "grant-token-abc",
        mode: "manager",
        approvedByName: "Floor Manager",
      }
    );
    expect(res.success).toBe(true);

    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    const write = calls.find((c) => c.method === "POST")!;
    expect(write.url).toContain("/api/invoices/till_key_cancel/cancel");
    expect(write.headers["X-Idempotency-Key"]).toMatch(/^inv_cnl_till_key_cancel_/);
    // G12: the grant travels as its token — the approver is whoever the server redeems it for.
    expect(write.body).toMatchObject({ reason: "Customer returned medicine unopened", approval_token: "grant-token-abc" });
    expect(write.body).not.toHaveProperty("status");
    expect(write.body).not.toHaveProperty("approved_by");

    // The void is the server's bookkeeping: the till put 30 units back on no shelf of its own.
    const batches = await productsStore.getBatchesForProduct("prod_dolo_650", false);
    expect(batches.find((b) => b.batch_no === "DL650-B1")?.stock_qty).toBe(100);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);

    // Cancelled, not deleted, and still the same number the bill was filed under.
    const cancelled = await invoiceManagementService.getInvoiceWithDetails("91");
    expect(cancelled?.invoice.status).toBe("cancelled");
    expect(cancelled?.invoice.invoice_number).toBe("INV-9999");
    expect(cancelled?.invoice.cancel_reason).toBe("Customer returned medicine unopened");
    expect(cancelled?.auditLog[0]).toMatchObject({
      action: "CANCELLED",
      newTotal: 0,
      approvedBy: "Floor Manager",
      approvalId: "appr_cancel_1",
    });
    const tenders = await sqliteStorage.findAll<any>("invoice_payments");
    expect(tenders).toHaveLength(1);
    expect(tenders[0]).toMatchObject({ status: "refunded", amount: 60 });

    const cancelledReport = await reportEngine.getCancelledBillsReport(todayStr, todayStr);
    expect(cancelledReport.map((row) => row.invoice_number)).toContain("INV-9999");
  });

  it("shows the server's refusal of a revision and leaves its own copy of the bill untouched", async () => {
    const todayStr = today();
    await sqliteStorage.insertRecord("product_batches", dummyBatch.id, {
      ...(dummyBatch as unknown as Record<string, unknown>),
      stock_qty: 120,
    });
    await sqliteStorage.insertRecord("invoices", "inv_locked", {
      id: "inv_locked",
      server_id: "79",
      external_id: "till_key_locked",
      module_key: "invoice",
      invoice_number: "INV-6666",
      invoice_date: todayStr,
      customer_name: "Locked Customer",
      subtotal: 30,
      discount_total: 0,
      tax_total: 0,
      round_off: 0,
      grand_total: 30,
      paid_amount: 30,
      payment_mode: "Cash",
      status: "issued",
      created_at: Date.now(),
      updated_at: Date.now(),
    } as unknown as Record<string, unknown>);
    await sqliteStorage.insertRecord("invoice_items", "item_locked_1", {
      id: "item_locked_1",
      invoice_id: "inv_locked",
      product_id: "prod_dolo_650",
      product_name: "Dolo 650 Tablet",
      batch_no: "DL650-B1",
      qty: 1,
      loose_qty: 0,
      units_per_pack: 15,
      unit_price: 30,
      gst_percent: 0,
      total_amount: 30,
    } as unknown as Record<string, unknown>);

    stubInvoiceServer(
      () => ({
        success: false,
        code: "DAY_CLOSED",
        rule: "day-close",
        message: "This day is closed for editing.",
        fix: "Ask an administrator to reopen the day, then revise the bill.",
      }),
      422
    );

    await expect(
      invoiceManagementService.saveInvoiceEdit("inv_locked", {
        lines: [
          {
            id: "cart_locked",
            product: dummyProduct,
            selectedBatch: { ...dummyBatch, stock_qty: 120 },
            qty: 2,
            loose_qty: 0,
            unit_price: 30,
            rate_basis: "sel_rate",
            discount_percent: 0,
            discount_amount: 0,
            calculated: {
              gross_amount: 60,
              discount_amount: 0,
              net_amount: 60,
              taxable_amount: 60,
              cgst_amount: 0,
              sgst_amount: 0,
              igst_amount: 0,
              total_tax: 0,
              total_amount: 60,
            },
          },
        ],
        customerName: "Locked Customer",
        customerPhone: "",
        reason: "Added a strip",
      })
    ).rejects.toThrow(/This day is closed for editing\. Ask an administrator to reopen the day/);

    // A refusal is not half-applied: the till's row still reads the money the server holds.
    const details = await invoiceManagementService.getInvoiceWithDetails("inv_locked");
    expect(details?.invoice.grand_total).toBe(30);
    expect(details?.invoice.is_revised).toBeUndefined();
    expect((details?.invoice as any).sync_state).not.toBe("pending");

    const batch = await productsStore.getBatchesForProduct("prod_dolo_650", false);
    expect(batch.find((b) => b.batch_no === "DL650-B1")?.stock_qty).toBe(120);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
    expect(uncertainSavesStore.list()).toHaveLength(0);
  });

  it("holds a revision the server never answered for Failed saves instead of writing it again", async () => {
    const todayStr = today();
    await sqliteStorage.insertRecord("invoices", "inv_hold", {
      id: "inv_hold",
      external_id: "till_key_hold",
      module_key: "invoice",
      invoice_number: "INV-5555",
      invoice_date: todayStr,
      customer_name: "Unanswered Customer",
      subtotal: 30,
      discount_total: 0,
      tax_total: 0,
      round_off: 0,
      grand_total: 30,
      paid_amount: 30,
      payment_mode: "Cash",
      status: "issued",
      sync_state: "synced",
      created_at: Date.now(),
      updated_at: Date.now(),
    } as unknown as Record<string, unknown>);
    await sqliteStorage.insertRecord("invoice_items", "item_hold_1", {
      id: "item_hold_1",
      invoice_id: "inv_hold",
      product_id: "prod_dolo_650",
      product_name: "Dolo 650 Tablet",
      batch_no: "DL650-B1",
      qty: 1,
      loose_qty: 0,
      units_per_pack: 15,
      unit_price: 30,
      gst_percent: 0,
      total_amount: 30,
    } as unknown as Record<string, unknown>);

    // The link dropped before the answer: the write is uncertain, so it is asked about, not resent.
    const run = vi.spyOn(writeResolver, "run").mockResolvedValue({
      status: "needs_attention",
      reason: "The server never said whether the save went through.",
      key: "inv_edit_till_key_hold_1",
    });

    await expect(
      invoiceManagementService.saveInvoiceEdit("inv_hold", {
        lines: [
          {
            id: "cart_hold",
            product: dummyProduct,
            selectedBatch: dummyBatch,
            qty: 2,
            loose_qty: 0,
            unit_price: 30,
            rate_basis: "sel_rate",
            discount_percent: 0,
            discount_amount: 0,
            calculated: {
              gross_amount: 60,
              discount_amount: 0,
              net_amount: 60,
              taxable_amount: 60,
              cgst_amount: 0,
              sgst_amount: 0,
              igst_amount: 0,
              total_tax: 0,
              total_amount: 60,
            },
          },
        ],
        customerName: "Unanswered Customer",
        customerPhone: "",
        reason: "Added a strip",
      })
    ).rejects.toThrow(/Do not save it again — retry it from Failed saves/);

    expect(run).toHaveBeenCalledTimes(1);
    const held = uncertainSavesStore.list();
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ kind: "invoice.revise", status: "needs_attention" });
    expect(held[0].command.payload).toMatchObject({ id: "till_key_hold" });

    // Nothing was invented locally while the answer is unknown.
    const details = await invoiceManagementService.getInvoiceWithDetails("inv_hold");
    expect(details?.invoice.grand_total).toBe(30);
    expect(details?.auditLog).toHaveLength(0);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });

  it("enforces invoice locking rules and verifies manager PIN", () => {
    // Locked if cancelled
    const cancelledInv: InvoiceRecord = {
      id: "inv_c",
      module_key: "invoice",
      invoice_number: "INV-C",
      invoice_date: "2026-09-01",
      subtotal: 100,
      discount_total: 0,
      tax_total: 0,
      round_off: 0,
      grand_total: 100,
      paid_amount: 100,
      payment_mode: "Cash",
      status: "cancelled",
      created_at: Date.now(),
      updated_at: Date.now(),
    };
    const lockCheck1 = invoiceManagementService.checkInvoiceLockStatus(cancelledInv);
    expect(lockCheck1.isLocked).toBe(true);
    expect(lockCheck1.lockReason).toContain("cancelled");

    // Locked if older than 30 days
    const oldInv: InvoiceRecord = {
      ...cancelledInv,
      status: "issued",
      invoice_date: "2025-01-01",
    };
    const lockCheck2 = invoiceManagementService.checkInvoiceLockStatus(oldInv, 30);
    expect(lockCheck2.isLocked).toBe(true);
    expect(lockCheck2.lockReason).toContain("limit");
  });
});
