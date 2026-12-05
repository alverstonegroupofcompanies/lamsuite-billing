import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { purchaseReturnService, type PurchaseReturnInput } from "./purchaseReturnService";
import { onlineTransactionService } from "../sync/onlineTransactionService";
import { storeDeviceService } from "../auth/storeDeviceService";
import { memoryCache } from "../data/memoryCache";
import { withMasters } from "../../test/mastersFixture";

describe("purchaseReturnService - Debit Notes & Purchase Returns", () => {
  const dummyProduct = {
    id: "prod_amx_pr",
    name: "Amoxicillin 500mg Capsule",
    barcode: "8901234000222",
    mrp: 100.0,
    sel_rate: 90.0,
    gst_percent: 12,
    units_per_pack: 10,
    is_active: true,
  };

  const dummyBatch = {
    id: "batch_amx_pr1",
    product_id: "prod_amx_pr",
    batch_no: "AMX501",
    expiry_date: "2027-12",
    stock_qty: 50,
    purchase_rate: 60.0,
    selling_rate: 90.0,
  };

  function returnReply(body: any, overrides: Record<string, unknown> = {}) {
    const items = (body.items ?? []).map((line: any, idx: number) => ({
      id: 900 + idx,
      product_id: line.product_id,
      product_name: line.product_name,
      hsn_code: line.hsn_code,
      batch_no: line.batch_no,
      expiry_date: line.expiry_date,
      qty: line.qty,
      loose_qty: line.loose_qty ?? 0,
      units_per_pack: line.units_per_pack ?? 1,
      purchase_rate: line.purchase_rate,
      gst_percent: line.gst_percent,
      taxable_amount: 600,
      cgst_amount: 36,
      sgst_amount: 36,
      igst_amount: 0,
      cess_amount: 0,
      total_amount: 672,
    }));

    return {
      ok: true,
      status: 201,
      json: async () => ({
        success: true,
        return_number: "DN/2026-27/0001",
        purchase_return: {
          id: 77,
          external_id: body.external_id,
          document_number: "DN/2026-27/0001",
          invoice_number: "DN/2026-27/0001",
          invoice_date: "2026-11-20",
          supplier_name: body.supplier_name,
          supplier_gstin: body.supplier_gstin,
          supplier_invoice_no: body.supplier_invoice_no,
          subtotal: 600,
          tax_total: 72,
          cgst_total: 36,
          sgst_total: 36,
          igst_total: 0,
          cess_total: 0,
          round_off: 0,
          grand_total: 672,
          status: "completed",
          items,
          ...overrides,
        },
      }),
    } as any;
  }

  let server: ReturnType<typeof vi.fn>;

  function stubServer(overrides: Record<string, unknown> = {}) {
    server = vi.fn(async (input: any, init: any) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (url.endsWith("/cancel")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            purchase: { id: 77, external_id: body.id, invoice_number: "DN/2026-27/0001", status: "cancelled" },
          }),
        } as any;
      }
      return returnReply(body, overrides);
    });
    vi.stubGlobal("fetch", withMasters(server));
    return server;
  }

  const noteInput = (overrides: Partial<PurchaseReturnInput> = {}): PurchaseReturnInput => ({
    original_purchase_number: "PUR-2026-001",
    supplier_id: "supp_apollo_pr",
    supplier_name: "Apollo Pharma Distributors Pvt Ltd",
    supplier_gstin: "32AAACA1234B1Z2",
    supplier_invoice_no: "AP-9988",
    settlement_type: "credit_adjust",
    lines: [
      {
        product_id: "prod_amx_pr",
        product_name: "Amoxicillin 500mg Capsule",
        batch_id: "batch_amx_pr1",
        batch_no: "AMX501",
        expiry_date: "2027-12",
        purchased_qty: 20,
        return_qty: 10,
        purchase_rate: 60.0,
        gst_percent: 12,
        reason: "near_expiry",
      },
    ],
    ...overrides,
  });

  beforeEach(async () => {
    getMockDatabase().reset();
    memoryCache.clear();
    await sqliteStorage.initDatabase();

    await sqliteStorage.insertRecord("products", dummyProduct.id, dummyProduct);
    await sqliteStorage.insertRecord("product_batches", dummyBatch.id, dummyBatch);

    await sqliteStorage.insertRecord("suppliers", "supp_apollo_pr", {
      id: "supp_apollo_pr",
      name: "Apollo Pharma Distributors Pvt Ltd",
      phone: "9847012345",
      gstin: "32AAACA1234B1Z2",
      address: "Cochin Hub",
      credit_period_days: 30,
      is_active: true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("files the debit note on the server and mirrors the server's answer", async () => {
    stubServer();

    const res = await purchaseReturnService.createPurchaseReturn(noteInput());
    expect(res.success).toBe(true);
    expect(res.returnNumber).toBe("DN/2026-27/0001");
    expect(res.grandTotal).toBe(672);

    expect(server).toHaveBeenCalledTimes(1);
    const [url, init] = server.mock.calls[0] as any[];
    expect(String(url)).toContain("/api/returns/purchase");
    expect(init.method).toBe("POST");
    const sent = JSON.parse(String(init.body));
    expect(sent).toMatchObject({
      supplier_id: "supp_apollo_pr",
      supplier_invoice_no: "AP-9988",
      settlement_type: "credit_adjust",
      original_purchase_number: "PUR-2026-001",
    });
    expect(sent.items[0]).toMatchObject({ batch_no: "AMX501", qty: 10, purchase_rate: 60, gst_percent: 12 });

    // The shelf is the server's: the till's batch mirror is untouched by the note.
    expect((await sqliteStorage.findById<any>("product_batches", "batch_amx_pr1")).stock_qty).toBe(50);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);

    const saved = await purchaseReturnService.getPurchaseReturnById(res.returnId);
    expect(saved).not.toBeNull();
    expect(saved).toMatchObject({
      server_id: "77",
      return_number: "DN/2026-27/0001",
      status: "completed",
      grand_total: 672,
    });
    expect(saved?.lines[0]).toMatchObject({ return_qty: 10, purchase_rate: 60, total_amount: 672 });
  });

  it("sends the bill's server id when the note is raised from the till's mirror", async () => {
    await sqliteStorage.insertRecord("purchase_documents", "pb_local_1", {
      id: "pb_local_1",
      server_id: "601",
      external_id: "pb_local_1",
      module_key: "purchase",
      purchase_number: "PUR/2026-27/0001",
      supplier_id: "supp_apollo_pr",
      supplier_name: "Apollo Pharma Distributors Pvt Ltd",
      supplier_invoice_no: "AP-9988",
      purchase_date: "2026-11-15",
      status: "received",
      grand_total: 672,
      created_at: Date.now(),
    });
    stubServer();

    await purchaseReturnService.createPurchaseReturn(
      noteInput({ original_purchase_id: "pb_local_1", original_purchase_number: "PUR/2026-27/0001" })
    );

    const sent = JSON.parse(String(server.mock.calls[0][1].body));
    expect(sent.original_purchase_id).toBe("601");
    expect(sent.original_purchase_number).toBe("PUR/2026-27/0001");
  });

  it("refuses a note with no goods going back before asking the server", async () => {
    stubServer();

    await expect(
      purchaseReturnService.createPurchaseReturn(noteInput({ lines: [{ ...noteInput().lines[0], return_qty: 0 }] }))
    ).rejects.toThrow(/must be greater than 0/);
    expect(server).not.toHaveBeenCalled();
  });

  it("shows the server's over-return refusal and files nothing", async () => {
    vi.stubGlobal(
      "fetch",
      withMasters(
        vi.fn(async () => ({
          ok: false,
          status: 422,
          json: async () => ({ message: "Maximum bill allowance is 5 units on batch AMX501", errors: {} }),
        })) as any
      )
    );

    await expect(
      purchaseReturnService.createPurchaseReturn(noteInput({ lines: [{ ...noteInput().lines[0], return_qty: 10 }] }))
    ).rejects.toThrow(/Maximum bill allowance is 5/);

    expect(await sqliteStorage.findAll("purchase_returns")).toHaveLength(0);
    expect((await sqliteStorage.findById<any>("product_batches", "batch_amx_pr1")).stock_qty).toBe(50);
  });

  it("voids the note on the server and keeps its number", async () => {
    stubServer();
    const res = await purchaseReturnService.createPurchaseReturn(noteInput());

    const cancelRes = await purchaseReturnService.cancelPurchaseReturn(res.returnId, "Supplier rejected return note");
    expect(cancelRes.success).toBe(true);

    const [url, init] = server.mock.calls[1] as any[];
    expect(String(url)).toContain("/api/returns/purchase/77/cancel");
    expect(JSON.parse(String(init.body))).toEqual({ id: "77", reason: "Supplier rejected return note" });

    const saved = await purchaseReturnService.getPurchaseReturnById(res.returnId);
    expect(saved?.status).toBe("cancelled");
    expect(saved?.cancellation_reason).toBe("Supplier rejected return note");
    expect(saved?.return_number).toBe("DN/2026-27/0001");

    // The till never reversed a shelf it does not keep, and a second void is refused locally.
    expect((await sqliteStorage.findById<any>("product_batches", "batch_amx_pr1")).stock_qty).toBe(50);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    await expect(purchaseReturnService.cancelPurchaseReturn(res.returnId, "again")).rejects.toThrow(
      /already cancelled/
    );
    expect(server).toHaveBeenCalledTimes(2);
  });

  it("requires a cancellation reason", async () => {
    stubServer();
    const res = await purchaseReturnService.createPurchaseReturn(noteInput());

    await expect(purchaseReturnService.cancelPurchaseReturn(res.returnId, "  ")).rejects.toThrow(
      /reason is required/
    );
    expect(server).toHaveBeenCalledTimes(1);
  });
});

/**
 * A debit note only ever lived on the till that typed it, so the notes a migration imported or
 * another counter posted were invisible here even though the backend held them.
 */
describe("purchaseReturnService - documents held on the server", () => {
  const serverDebitNote = {
    id: 77,
    external_id: null,
    module_key: "purchase_return",
    invoice_number: "PR-1-0007",
    invoice_date: "2026-11-19",
    supplier_id: 4,
    supplier_name: "ACME Distributors",
    supplier_gstin: "32AAACA1234B1Z2",
    supplier_invoice_no: "ACME-INV-55",
    subtotal: -500,
    tax_total: -60,
    cgst_total: -30,
    sgst_total: -30,
    igst_total: 0,
    round_off: 0,
    grand_total: -560,
    status: "completed",
    created_at: "2026-11-19T10:15:00.000000Z",
    updated_at: "2026-11-19T10:15:00.000000Z",
    items: [
      {
        id: 301,
        product_id: 12,
        product_name: "Amoxicillin 500mg Capsule",
        hsn_code: "2901",
        batch_no: "AMX501",
        expiry_date: "2027-12",
        pack_qty: 5,
        loose_qty: 0,
        units_per_pack: 10,
        qty: 5,
        purchase_rate: 60,
        gst_percent: 12,
        taxable_amount: 500,
        cgst_amount: 30,
        sgst_amount: 30,
        total_amount: 560,
      },
    ],
  };

  const serverPurchaseBill = {
    id: 60,
    external_id: null,
    module_key: "purchase",
    invoice_number: "PUR-1-0031",
    invoice_date: "2026-11-10",
    supplier_id: 4,
    supplier_name: "ACME Distributors",
    supplier_invoice_no: "ACME-INV-55",
    subtotal: 1000,
    tax_total: 120,
    grand_total: 1120,
    status: "received",
    items: [
      {
        id: 401,
        product_id: 12,
        product_name: "Amoxicillin 500mg Capsule",
        batch_no: "AMX501",
        expiry_date: "2027-12",
        pack_qty: 10,
        loose_qty: 3,
        units_per_pack: 10,
        qty: 10,
        purchase_rate: 60,
        taxable_amount: 600,
        gst_percent: 12,
      },
    ],
  };

  beforeEach(async () => {
    getMockDatabase().reset();
    memoryCache.clear();
    await sqliteStorage.initDatabase();
    vi.spyOn(onlineTransactionService, "getEffectiveBaseUrl").mockReturnValue("http://server.test");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const stubLists = (purchases: any[], bills: any[]) => {
    const calls: any[][] = [];
    vi.stubGlobal(
      "fetch",
      withMasters(
        vi.fn(async (...args: any[]) => {
          calls.push(args);
          const url = String(args[0]);
          return {
            ok: true,
            json: async () => ({ data: url.includes("module=purchase_returns") ? purchases : bills }),
          };
        })
      )
    );
    return calls;
  };

  it("lists a debit note the backend holds and this till never saw", async () => {
    const calls = stubLists([serverDebitNote], []);

    const list = await purchaseReturnService.getPurchaseReturns();

    expect(String(calls[0][0])).toContain("/api/purchases?");
    expect(String(calls[0][0])).toContain("module=purchase_returns");
    expect(list.map((r) => r.return_number)).toEqual(["PR-1-0007"]);
    expect(list[0].supplier_name).toBe("ACME Distributors");
    expect(list[0].original_purchase_number).toBe("ACME-INV-55");
    expect(list[0].settlement_type).toBe("credit_adjust");
    expect(list[0].created_at).toBeGreaterThan(0);
    // The server bills a line in packs, so the return line has to be in base units.
    expect(list[0].lines[0]).toMatchObject({
      product_name: "Amoxicillin 500mg Capsule",
      batch_no: "AMX501",
      purchased_qty: 50,
      return_qty: 50,
      purchase_rate: 60,
    });
  });

  it("authenticates the server read with this workstation's device token", async () => {
    // The till routes answer 401 without it, and a silent 401 is indistinguishable from a store
    // that has no debit notes — which is how the merged lists first shipped looking empty.
    vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({
      "X-Device-Token": "tok-store-7",
      "X-Store-Id": "7",
      "Store-Id": "7",
    });
    const calls = stubLists([serverDebitNote], []);

    const list = await purchaseReturnService.getPurchaseReturns();

    expect(list.map((r) => r.return_number)).toEqual(["PR-1-0007"]);
    expect(calls[0][1].headers["X-Device-Token"]).toBe("tok-store-7");
    expect(String(calls[0][0])).toContain("store_id=7");
  });

  it("keeps the till's own note when the server echoes it back", async () => {
    await sqliteStorage.insertRecord("purchase_returns", "prat_1", {
      id: "prat_1",
      return_number: "PR-1-0007",
      return_date: "2026-11-19",
      return_time: "10:15:00",
      original_purchase_number: "PUR-1-0031",
      supplier_id: "supp_apollo_pr",
      supplier_name: "Apollo Pharma Distributors Pvt Ltd",
      lines: [
        {
          id: "prat_1_line",
          return_id: "prat_1",
          product_id: "prod_amx_pr",
          product_name: "Amoxicillin 500mg Capsule",
          batch_id: "batch_amx_pr1",
          batch_no: "AMX501",
          purchased_qty: 50,
          return_qty: 50,
          purchase_rate: 60,
          gst_percent: 12,
          reason: "expired",
          taxable_amount: 500,
          cgst_amount: 30,
          sgst_amount: 30,
          igst_amount: 0,
          total_amount: 560,
        },
      ],
      subtotal: 500,
      tax_total: 60,
      cgst_total: 30,
      sgst_total: 30,
      igst_total: 0,
      round_off: 0,
      grand_total: 560,
      settlement_type: "credit_adjust",
      status: "completed",
      created_at: 1763777700000,
      updated_at: 1763777700000,
    });

    stubLists([{ ...serverDebitNote, external_id: "prat_1" }], []);

    const list = await purchaseReturnService.getPurchaseReturns();

    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("prat_1");
    expect(list[0].lines[0].reason).toBe("expired");
  });

  it("offers a server purchase bill as a bill to return against", async () => {
    await sqliteStorage.insertRecord("purchase_documents", "pur_local", {
      id: "pur_local",
      purchase_number: "PUR-LOCAL-1",
      module_key: "purchase",
      supplier_name: "Apollo Pharma Distributors Pvt Ltd",
      supplier_invoice_no: "LOCAL-1",
      purchase_date: "2026-11-21",
      grand_total: 900,
      sync_state: "pending",
    });

    stubLists([], [serverPurchaseBill, { ...serverPurchaseBill, id: 61, external_id: "pur_local" }]);

    const bills = await purchaseReturnService.getOriginalBills();

    expect(bills.map((b) => b.purchase_number)).toEqual(["PUR-LOCAL-1", "PUR-1-0031"]);
    const serverBill = bills.find((b) => b.purchase_number === "PUR-1-0031");
    expect(serverBill.lines).toHaveLength(1);
    expect(serverBill.lines[0]).toMatchObject({ pack_qty: 10, units_per_pack: 10, loose_qty: 3 });
  });

  it("still answers from the local book when the server will not reply", async () => {
    await sqliteStorage.insertRecord("purchase_returns", "prat_off", {
      id: "prat_off",
      return_number: "PR-OFF-1",
      return_date: "2026-11-25",
      return_time: "09:00:00",
      supplier_id: "supp_apollo_pr",
      supplier_name: "Apollo Pharma Distributors Pvt Ltd",
      lines: [],
      subtotal: 0,
      tax_total: 0,
      cgst_total: 0,
      sgst_total: 0,
      igst_total: 0,
      round_off: 0,
      grand_total: 100,
      settlement_type: "refund",
      refund_mode: "Cash",
      status: "completed",
      created_at: 1763900000000,
      updated_at: 1763900000000,
    });

    await sqliteStorage.insertRecord("purchase_documents", "pur_off", {
      id: "pur_off",
      purchase_number: "PUR-OFF-1",
      module_key: "purchase",
      supplier_name: "Apollo Pharma Distributors Pvt Ltd",
      purchase_date: "2026-11-24",
      grand_total: 400,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      })
    );

    const list = await purchaseReturnService.getPurchaseReturns();
    const bills = await purchaseReturnService.getOriginalBills();

    expect(list.map((r) => r.return_number)).toEqual(["PR-OFF-1"]);
    expect(bills.map((b) => b.purchase_number)).toContain("PUR-OFF-1");
  });
});
