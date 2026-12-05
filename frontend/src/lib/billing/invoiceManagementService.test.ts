import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { billLine, billRow, billServer, type BillServer, type BillServerOptions } from "../../test/billServer";
import {
  invoiceManagementService,
  type InvoiceItemRecord,
} from "./invoiceManagementService";
import type { PosCartLine } from "./posCartService";
import { storeDeviceService } from "../auth/storeDeviceService";
import { writeResolver } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";

/**
 * ONL-002: the bill is the store's. These tests hold the till to that contract — the register, the
 * detail drawer, the trail, the ledgers, the void and the receipt are all answered by
 * `billServer`, and the only thing this machine writes is the door it asked.
 */

const dummyProduct = {
  id: "prod_dolo_650",
  name: "Dolo 650 Tablet",
  barcode: "8901234567890",
  mrp: 32.0,
  sel_rate: 30.0,
  gst_percent: 12,
  units_per_pack: 15,
  is_active: true,
} as any;

const dummyBatch = {
  id: "batch_dolo_01",
  product_id: "prod_dolo_650",
  batch_no: "DL650-B1",
  expiry_date: "2027-12-31",
  stock_qty: 150,
  mrp: 32.0,
  selling_rate: 30.0,
} as any;

const todayStr = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** The line the cashier is left with after cutting one strip: the till previewed it at ₹30. */
function revisedLine(): PosCartLine {
  return {
    id: "cart_line_rev",
    product: dummyProduct,
    selectedBatch: dummyBatch,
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
  } as PosCartLine;
}

describe("InvoiceManagementService", () => {
  let server: BillServer;

  beforeEach(() => {
    vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({});
    uncertainSavesStore.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A store holding one 2-pack bill of ₹60, which is what most of these tests revise. */
  function servedBill(overrides: Record<string, unknown> = {}, options: BillServerOptions = {}): BillServer {
    server = billServer({
      ...options,
      bills: [
        billRow({
          id: 77,
          external_id: "till_key_edit",
          invoice_number: "INV-8888",
          invoice_date: todayStr(),
          customer_name: "Original Customer",
          customer_phone: "9876543210",
          subtotal: 53.57,
          taxable_subtotal: 53.57,
          tax_total: 6.43,
          grand_total: 60,
          paid_amount: 60,
          payment_status: "paid",
          items: [billLine({ id: 901, qty: 2, unit_price: 30, total_amount: 60 })],
          payments: [{ id: 880, payment_mode: "Cash", amount: 60, status: "received" }],
          ...overrides,
        }),
      ],
    });
    server.install();
    return server;
  }

  it("asks the store for the register, with the window and filters the cashier set", async () => {
    server = billServer({
      bills: [
        billRow({
          id: 1001,
          invoice_number: "INV-1001",
          invoice_date: todayStr(),
          customer_name: "Rahul Sharma",
          customer_phone: "9876543210",
          grand_total: 112,
          paid_amount: 112,
          payment_mode: "Cash",
          items: [billLine({ id: 1, total_amount: 112 })],
        }),
        billRow({
          id: 1002,
          invoice_number: "INV-1002",
          invoice_date: todayStr(),
          customer_name: "Priya Nair",
          customer_phone: "9988776655",
          grand_total: 224,
          paid_amount: 224,
          payment_mode: "UPI",
        }),
      ],
    });
    server.install();

    const byName = await invoiceManagementService.listInvoices({ searchQuery: "rahul" });
    expect(byName.map((b) => b.invoice_number)).toEqual(["INV-1001"]);

    // Line-item search is the store's own: the till has no copy of the goods to look in.
    const byProduct = await invoiceManagementService.listInvoices({ searchQuery: "dolo" });
    expect(byProduct.map((b) => b.invoice_number)).toEqual(["INV-1001"]);
    expect(server.calls.at(-1)?.query.search).toBe("dolo");

    const byMode = await invoiceManagementService.listInvoices({ paymentMode: "UPI" });
    expect(byMode.map((b) => b.invoice_number)).toEqual(["INV-1002"]);
    expect(server.calls.at(-1)?.query.payment_mode).toBe("UPI");

    const month = await invoiceManagementService.listInvoices({ dateRange: "month" });
    expect(month).toHaveLength(2);
    const asked = server.calls.at(-1)!.query;
    // "This month" is the whole month on the store's clock, not the days gone by.
    expect(asked.start_date).toBe(`${todayStr().slice(0, 7)}-01`);
    expect(asked.end_date).toBe(
      new Date(Date.UTC(Number(todayStr().slice(0, 4)), Number(todayStr().slice(5, 7)), 0)).toISOString().slice(0, 10)
    );

    // The register asks by page and keeps asking until the store runs out; it is never assembled
    // from what this machine happened to keep.
    expect(asked.per_page).toBe("200");
    expect(asked.page).toBe("1");
    expect(server.calls.filter((c) => c.method === "GET").every((c) => c.path === "/api/invoices")).toBe(true);
  });

  it("pages the register until the store has no more bills", async () => {
    const bills = Array.from({ length: 260 }, (_, i) =>
      billRow({
        id: 1000 + i,
        invoice_number: `INV-${1000 + i}`,
        invoice_date: todayStr(),
        grand_total: 10,
        paid_amount: 10,
      })
    );
    server = billServer({ bills });
    server.install();

    const list = await invoiceManagementService.listInvoices();

    expect(list).toHaveLength(260);
    expect(server.sent("GET").map((c) => c.query.page)).toEqual(["1", "2"]);
  });

  it("turns a date typed in the search box into the store's own day window", async () => {
    server = billServer({
      bills: [
        billRow({ id: 2000, invoice_number: "INV-PAST-1", invoice_date: "2026-10-05", customer_name: "Walk-in Customer" }),
        billRow({ id: 2001, invoice_number: "INV-TODAY", invoice_date: todayStr() }),
      ],
    });
    server.install();

    for (const typed of ["2026-10-05", "05/10/2026", "5.10.2026"]) {
      const found = await invoiceManagementService.listInvoices({ searchQuery: typed, dateRange: "all" });
      expect(found.map((b) => b.invoice_number)).toEqual(["INV-PAST-1"]);

      // The store's search matches numbers, names and goods — never a date — so the till must ask
      // with a window instead.
      const asked = server.calls.at(-1)!.query;
      expect(asked.start_date).toBe("2026-10-05");
      expect(asked.end_date).toBe("2026-10-05");
      expect(asked.search).toBeUndefined();
    }
  });

  it("fails the register when the store will not answer, rather than showing its own cache", async () => {
    server = billServer({
      bills: [billRow({ id: 1, invoice_number: "INV-CACHED" })],
      refuse: [{ method: "GET", path: "/api/invoices", status: 503, body: { message: "Store unreachable" } }],
    });
    server.install();

    await expect(invoiceManagementService.listInvoices({ dateRange: "all" })).rejects.toThrow(/Store unreachable/);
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
        ...revisedLine(),
        qty: 5,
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
      } as PosCartLine,
    ];

    const diff = invoiceManagementService.computeDiff(origItems, revisedCartLines);
    expect(diff.hasChanges).toBe(true);
    expect(diff.oldTotal).toBe(60);
    expect(diff.newTotal).toBe(150);
    expect(diff.totalDiff).toBe(90);
    expect(diff.changes).toHaveLength(1);
    expect(diff.changes[0]).toMatchObject({ type: "MODIFIED", oldQty: 2, newQty: 5 });
  });

  it("saves a revision as one write and then shows the store's figures, not its own", async () => {
    servedBill(
      {},
      {
        // The server re-prices the same line at the batch's current rate: ₹32.
        revise: (body: Record<string, any>) => ({
          customer_name: body.customer_name,
          taxable_subtotal: 28.57,
          tax_total: 3.43,
          grand_total: 32,
          paid_amount: 32,
          items: [billLine({ id: 901, qty: 1, unit_price: 32, total_amount: 32 })],
          payments: [{ id: 880, payment_mode: "Cash", amount: 32, status: "received" }],
          charges: [],
        }),
      }
    );

    const res = await invoiceManagementService.saveInvoiceEdit("INV-8888", {
      lines: [revisedLine()],
      customerName: "Revised Customer Name",
      customerPhone: "9876543210",
      reason: "Customer reduced pack quantity",
      operatorUser: "Manager John",
    });

    expect(res.success).toBe(true);
    expect(res.invoiceId).toBe("77");

    // One door, one write, addressed by the row the store named — under a key that makes a replay
    // re-answer rather than re-file.
    const writes = server.calls.filter((c) => c.method !== "GET");
    expect(writes).toHaveLength(1);
    const write = writes[0];
    expect(write.path).toBe("/api/invoices/77");
    expect(write.idempotencyKey).toMatch(/^inv_edit_till_key_edit_/);

    // The bill was read from the store before it was written, so the ledgers it carries are the
    // store's rows and not a cached copy.
    expect(server.calls[0]).toMatchObject({ method: "GET", path: "/api/invoices/INV-8888" });

    const sent = write.body!;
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
    // A revision has to carry its money or the store keeps the ₹60 already collected.
    expect(sent.grand_total).toBe(30);
    expect(sent.payments).toEqual([{ mode: "Cash", amount: 30 }]);
    expect(sent.charges).toEqual([]);
    // T3.3: the trail is the store's book, so the reason and the person at the keyboard travel with
    // the write instead of being notes in the till's own history.
    expect(sent.reason).toBe("Customer reduced pack quantity");
    expect(sent.operator).toBe("Manager John");

    const details = await invoiceManagementService.getInvoiceWithDetails("77");
    expect(details?.invoice.invoice_number).toBe("INV-8888");
    expect(details?.invoice.customer_name).toBe("Revised Customer Name");
    expect(details?.invoice.grand_total).toBe(32);
    expect(details?.items[0]).toMatchObject({ unit_price: 32, qty: 1 });
    // The store's own trail is what makes a bill revised.
    expect(details?.invoice.is_revised).toBe(true);
    expect(details?.auditLog).toHaveLength(1);
    expect(details?.auditLog[0]).toMatchObject({
      action: "EDITED",
      reason: "Customer reduced pack quantity",
      user: "Manager John",
      oldTotal: 60,
      newTotal: 32,
    });
    expect(details?.auditLog[0].diffSummary).toContain("1 line(s) filed");
  });

  it("re-posts the store's income ledgers with a revision, and an empty list drops them (EXP-02)", async () => {
    const courier = {
      id: 500,
      external_id: "ext_old",
      invoice_id: 78,
      seq: 1,
      head_code: "COURIER",
      head_name: "Courier Charges Collected",
      note: null,
      amount: 100,
      gst_percent: 18,
      cess_percent: 0,
      taxable_amount: 100,
      total_amount: 118,
      spread_method: "value",
      include_in_assessable: false,
      place_of_supply: null,
      sac_code: "996812",
      source: "manual",
      allocations: [{ invoice_item_id: 902, basis_amount: 30, basis_share: 1, allocated_amount: 100, is_remainder_paisa: false }],
    };

    server = billServer({
      bills: [
        billRow({
          id: 78,
          external_id: "till_key_chg",
          invoice_number: "INV-7777",
          invoice_date: todayStr(),
          customer_name: "Charge Customer",
          customer_phone: "9876543210",
          subtotal: 30,
          taxable_subtotal: 30,
          tax_total: 180,
          grand_total: 207,
          paid_amount: 207,
          items: [billLine({ id: 902, qty: 1, total_amount: 30 })],
          charges: [courier],
          payments: [{ id: 881, payment_mode: "Cash", amount: 207, status: "received" }],
        }),
      ],
      // The server prices the ledgers it is sent: ₹30 goods + the courier line at 18%.
      revise: (body: Record<string, any>) => {
        const r2 = (n: number) => Math.round(n * 100) / 100;
        const amount = Number(body.charges?.[0]?.amount ?? 0);
        const chargeTotal = r2(amount * 1.18);
        return {
          charges: amount
            ? [{ ...courier, amount, total_amount: chargeTotal, external_id: body.charges[0].external_id }]
            : [],
          taxable_subtotal: 30 + amount,
          tax_total: r2(3.21 + chargeTotal - amount),
          grand_total: 30 + chargeTotal,
          paid_amount: 30 + chargeTotal,
          items: [billLine({ id: 902, qty: 1, total_amount: 30 })],
          payments: [{ id: 881, payment_mode: "Cash", amount: 30 + chargeTotal, status: "received" }],
        };
      },
    });
    server.install();

    const first = await invoiceManagementService.saveInvoiceEdit("INV-7777", {
      lines: [revisedLine()],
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

    const sent = server.sent("PUT")[0].body!;
    expect(sent.charges).toHaveLength(1);
    expect(sent.charges[0]).toMatchObject({ external_id: "ext_old", head_code: "COURIER", amount: 150, gst_percent: 18 });

    // The ledger now reads as the store priced it, under the store's own row id.
    const rows = await invoiceManagementService.getInvoiceChargeRows(first.invoiceId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "500", external_id: "ext_old", amount: 150, total_amount: 177 });

    const billed = await invoiceManagementService.getInvoiceWithDetails(first.invoiceId);
    expect(billed?.invoice.grand_total).toBe(207); // ₹30 goods + ₹177 courier

    // A revision that sends no ledgers tells the store so: an empty list is the instruction.
    await invoiceManagementService.saveInvoiceEdit(first.invoiceId, {
      lines: [revisedLine()],
      customerName: "Charge Customer",
      customerPhone: "9876543210",
      charges: [],
    });

    expect(server.sent("PUT").at(-1)!.body!.charges).toEqual([]);
    expect(await invoiceManagementService.getInvoiceChargeRows(first.invoiceId)).toHaveLength(0);
    const dropped = await invoiceManagementService.getInvoiceWithDetails(first.invoiceId);
    expect(dropped?.invoice.grand_total).toBe(30);
  });

  it("reloads the store's ledgers for a revision that sends none, so money already billed survives (EXP-02)", async () => {
    servedBill({
      charges: [
        {
          id: 501,
          external_id: "ext_held",
          seq: 1,
          head_code: "COURIER",
          head_name: "Courier Charges Collected",
          amount: 100,
          gst_percent: 18,
          total_amount: 118,
          spread_method: "value",
          include_in_assessable: false,
          source: "manual",
        },
      ],
    });

    await invoiceManagementService.saveInvoiceEdit("77", {
      lines: [revisedLine()],
      customerName: "Original Customer",
      customerPhone: "9876543210",
    });

    const sent = server.sent("PUT")[0].body!;
    expect(sent.charges).toHaveLength(1);
    expect(sent.charges[0]).toMatchObject({ external_id: "ext_held", head_code: "COURIER", amount: 100 });
    // ₹30 of goods plus the ₹118 the customer was already charged.
    expect(sent.grand_total).toBeCloseTo(148, 2);
  });

  it("cancels a bill through the store, which keeps the number and files the void in the trail", async () => {
    servedBill({
      id: 91,
      external_id: "till_key_cancel",
      invoice_number: "INV-9999",
      customer_id: null,
    });

    const res = await invoiceManagementService.cancelInvoice("INV-9999", "Customer returned medicine unopened", "Pharmacist Dave", {
      id: "appr_cancel_1",
      token: "grant-token-abc",
      mode: "manager",
      approvedByName: "Floor Manager",
    });
    expect(res.success).toBe(true);

    const writes = server.calls.filter((c) => c.method !== "GET");
    expect(writes).toHaveLength(1);
    expect(writes[0].path).toBe("/api/invoices/91/cancel");
    expect(writes[0].idempotencyKey).toMatch(/^inv_cnl_till_key_cancel_/);
    // G12: the grant travels as its token — the approver is whoever the store redeems it for.
    expect(writes[0].body).toMatchObject({
      reason: "Customer returned medicine unopened",
      approval_token: "grant-token-abc",
      operator: "Pharmacist Dave",
    });
    expect(writes[0].body).not.toHaveProperty("status");
    expect(writes[0].body).not.toHaveProperty("approved_by");

    // Cancelled, not deleted, and still the number it was filed under.
    const cancelled = await invoiceManagementService.getInvoiceWithDetails("91");
    expect(cancelled?.invoice.status).toBe("cancelled");
    expect(cancelled?.invoice.invoice_number).toBe("INV-9999");
    expect(cancelled?.invoice.cancel_reason).toBe("Customer returned medicine unopened");
    expect(cancelled?.invoice.payments?.[0]).toMatchObject({ status: "refunded", amount: 60 });
    expect(cancelled?.auditLog).toHaveLength(1);
    expect(cancelled?.auditLog[0]).toMatchObject({
      action: "CANCELLED",
      user: "Pharmacist Dave",
      oldTotal: 60,
      newTotal: 0,
      approvalId: "appr_1",
      approvalMode: "manager",
    });

    // The register still answers for it, because the bill was voided rather than lost.
    const voided = await invoiceManagementService.listInvoices({ dateRange: "all", status: "cancelled" });
    expect(voided.map((b) => b.invoice_number)).toContain("INV-9999");

    await expect(
      invoiceManagementService.saveInvoiceEdit("91", {
        lines: [revisedLine()],
        customerName: "Original Customer",
        customerPhone: "9876543210",
      })
    ).rejects.toThrow(/Cancelled invoices cannot be edited/);
  });

  it("shows the store's refusal of a revision and leaves its own copy of the bill untouched", async () => {
    servedBill({
      id: 79,
      external_id: "till_key_locked",
      invoice_number: "INV-6666",
      taxable_subtotal: 30,
      tax_total: 0,
      grand_total: 30,
      paid_amount: 30,
      items: [billLine({ id: 904, qty: 1, gst_percent: 0, total_amount: 30 })],
    });
    server = billServer({
      bills: server.bills,
      refuse: [
        {
          method: "PUT",
          path: "/api/invoices/79",
          status: 422,
          body: {
            success: false,
            code: "DAY_CLOSED",
            rule: "day-close",
            message: "This day is closed for editing.",
            fix: "Ask an administrator to reopen the day, then revise the bill.",
          },
        },
      ],
    });
    server.install();

    await expect(
      invoiceManagementService.saveInvoiceEdit("INV-6666", {
        lines: [{ ...revisedLine(), qty: 2, calculated: { ...revisedLine().calculated, total_amount: 60 } } as PosCartLine],
        customerName: "Original Customer",
        customerPhone: "",
        reason: "Added a strip",
      })
    ).rejects.toThrow(/This day is closed for editing\. Ask an administrator to reopen the day/);

    // A refusal is not half-applied: the bill still reads the money the store holds.
    const details = await invoiceManagementService.getInvoiceWithDetails("79");
    expect(details?.invoice.grand_total).toBe(30);
    expect(details?.invoice.is_revised).toBeFalsy();
    expect(details?.auditLog).toHaveLength(0);

    // The refused write is not retried, and it is not held for Failed saves either.
    expect(server.sent("PUT")).toHaveLength(1);
    expect(uncertainSavesStore.list()).toHaveLength(0);
  });

  it("holds a revision the store never answered for Failed saves instead of writing it again", async () => {
    servedBill({ id: 80, external_id: "till_key_hold", invoice_number: "INV-5555", grand_total: 30, paid_amount: 30 });

    // The link dropped before the answer: the write is uncertain, so it is asked about, not resent.
    const run = vi.spyOn(writeResolver, "run").mockResolvedValue({
      status: "needs_attention",
      reason: "The server never said whether the save went through.",
      key: "inv_edit_till_key_hold_1",
    });

    await expect(
      invoiceManagementService.saveInvoiceEdit("INV-5555", {
        lines: [{ ...revisedLine(), qty: 2, calculated: { ...revisedLine().calculated, total_amount: 60 } } as PosCartLine],
        customerName: "Original Customer",
        customerPhone: "",
        reason: "Added a strip",
      })
    ).rejects.toThrow(/Do not save it again — retry it from Failed saves/);

    expect(run).toHaveBeenCalledTimes(1);
    const held = uncertainSavesStore.list();
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ kind: "invoice.revise", status: "needs_attention" });
    // The read named the bill, so the held write is the one that re-files it and not a second bill.
    expect(held[0].command.payload).toMatchObject({ id: "80" });
    expect(server.calls[0]).toMatchObject({ method: "GET", path: "/api/invoices/INV-5555" });

    // Nothing was invented locally while the answer is unknown.
    const details = await invoiceManagementService.getInvoiceWithDetails("80");
    expect(details?.invoice.grand_total).toBe(30);
    expect(details?.auditLog).toHaveLength(0);
    expect(server.sent("PUT")).toHaveLength(0);
  });

  it("files a receipt against the customer's account and reports the balance the store left", async () => {
    servedBill({
      id: 84,
      external_id: "till_key_rcpt",
      invoice_number: "INV-4444",
      customer_id: 41,
      grand_total: 500,
      paid_amount: 200,
      payment_status: "partially_paid",
      payments: [{ id: 884, payment_mode: "Cash", amount: 200, status: "received" }],
    });

    const res = await invoiceManagementService.recordInvoiceReceipt(
      "INV-4444",
      { mode: "UPI", amount: 300, reference_no: "UPI-REF-9", notes: "Balance on invoice" } as any,
      "Cashier Anvar"
    );

    expect(res).toEqual({ success: true, newPaidAmount: 500, newStatus: "paid" });

    const receipt = server.sent("POST")[0];
    expect(receipt.path).toBe("/api/payments/customer");
    expect(receipt.idempotencyKey).toMatch(/^inv_rcpt_till_key_rcpt_/);
    // The receipt is filed against the store's own bill row, in the amount the counter took.
    expect(receipt.body).toMatchObject({
      customer_id: 41,
      amount: 300,
      payment_mode: "UPI",
      reference_no: "UPI-REF-9",
      allocations: [{ invoice_id: 84, amount: 300 }],
    });

    const details = await invoiceManagementService.getInvoiceWithDetails("84");
    expect(details?.invoice.paid_amount).toBe(500);
    expect(details?.invoice.payment_status).toBe("paid");
  });

  it("refuses a receipt on a walk-in bill before writing anything", async () => {
    servedBill({ id: 85, invoice_number: "INV-WALKIN", customer_id: null, grand_total: 60, paid_amount: 0 });

    await expect(
      invoiceManagementService.recordInvoiceReceipt("INV-WALKIN", { mode: "Cash", amount: 60 } as any)
    ).rejects.toThrow(/no customer account on the store's book/);

    expect(server.sent("POST")).toHaveLength(0);
    expect(uncertainSavesStore.list()).toHaveLength(0);
  });

  it("reports no such bill when the store has never filed it, and says unreachable when it will not answer", async () => {
    servedBill();

    expect(await invoiceManagementService.getInvoiceWithDetails("INV-NOPE")).toBeNull();

    server = billServer({
      bills: server.bills,
      refuse: [{ method: "GET", path: "/api/invoices/77", status: 502, body: { message: "Gateway down" } }],
    });
    server.install();

    await expect(invoiceManagementService.getInvoiceWithDetails("77")).rejects.toThrow(/Gateway down/);
  });

  it("releases the store's edit lock by the bill alone, and never fails the screen when the store is silent", async () => {
    servedBill();

    expect(await invoiceManagementService.releaseInvoiceLock("77")).toBe(true);
    const unlock = server.sent("POST")[0];
    expect(unlock.path).toBe("/api/invoices/77/unlock");
    // R12/G1-SEC: the counter's token is the store and the counter, so the request names neither.
    expect(unlock.body).toEqual({});

    server = billServer({
      bills: server.bills,
      refuse: [{ method: "POST", path: "/api/invoices/77/unlock", status: 500, body: { message: "No door" } }],
    });
    server.install();

    expect(await invoiceManagementService.releaseInvoiceLock("77")).toBe(false);
  });

  it("holds the edit lock on the store's row, not in a table on the till", async () => {
    servedBill();

    // The till took its own lock in SQLite and quietly fell back to it when the server was
    // unreachable. `documentLockService` is gone with that fallback: the lock is a column on the
    // store's invoice, the holder is the counter's token, and another counter is answered 423.
    const billingDir = join(process.cwd(), "src/lib/billing");
    const lockedSources = readdirSync(billingDir)
      .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
      .filter((name) => readFileSync(join(billingDir, name), "utf8").includes("document_locks"));
    expect(lockedSources).toEqual([]);

    // A counter may release only its own hold, which is the store's answer rather than the till's.
    server = billServer({ bills: server.bills, locks: { "77": "C02" } });
    server.install();

    expect(await invoiceManagementService.releaseInvoiceLock("77")).toBe(false);
  });

  it("enforces invoice locking rules", () => {
    const cancelledInv = {
      ...billRow(),
      id: "inv_c",
      invoice_number: "INV-C",
      invoice_date: "2026-09-01",
      grand_total: 100,
      paid_amount: 100,
      status: "cancelled",
    } as any;
    const lockCheck1 = invoiceManagementService.checkInvoiceLockStatus(cancelledInv);
    expect(lockCheck1.isLocked).toBe(true);
    expect(lockCheck1.lockReason).toContain("cancelled");

    const oldInv = { ...cancelledInv, status: "issued", invoice_date: "2025-01-01" } as any;
    const lockCheck2 = invoiceManagementService.checkInvoiceLockStatus(oldInv, 30);
    expect(lockCheck2.isLocked).toBe(true);
    expect(lockCheck2.lockReason).toContain("limit");
  });
});
