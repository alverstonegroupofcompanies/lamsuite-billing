import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { productsStore } from "../masters/productsStore";
import { partiesStore } from "../masters/partiesStore";
import { memoryCache } from "../data/memoryCache";
import { withMasters } from "../../test/mastersFixture";
import {
  customerDebitNoteService,
  checkSec34TimeLimit,
  type CustomerDebitNoteInput,
} from "./customerDebitNoteService";

/**
 * ONL-001: the customer debit note register lives on the server. The till sends the
 * buyer's note, and the server numbers it, re-verifies every allocation against its own
 * invoices, decides both sides of the money and stamps who approved it. The credit notes
 * come out of the sales-return door, so the shelf and the customer's balance move there.
 */

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** The party as the server's master holds her — the till's ids are only external keys. */
const SERVER_PARTY = {
  id: 41,
  external_id: "cust_medicare_b2b",
  name: "MediCare Pharma B2B",
  gstin: "32AAACM1234F1Z1",
  phone: "9876543210",
  place_of_supply: "32-Kerala",
};

/** The bills the server has: an allocation naming anything else is refused. */
const SERVER_INVOICES = ["INV-101", "INV-118"];

type FakeNote = Record<string, any>;

const startFakeRegister = () => {
  const notes: FakeNote[] = [];
  const returns: Array<Record<string, any>> = [];
  const calls: Array<{ url: string; method: string; body: any }> = [];
  let nextNoteId = 700;
  let nextReturnId = 900;

  // The server's own arithmetic, never the till's.
  const compute = (lines: any[]) => {
    let ourTotal = 0;
    const computed = (lines ?? []).map((line: any, index: number) => {
      const qty = Number(line.customer_qty) || 0;
      const price = Number(line.customer_unit_price) || 0;
      const gst = Number(line.customer_gst_percent) || 0;
      const taxable = round2(qty * price);
      const customerLineTotal = round2(taxable + round2((taxable * gst) / 100));
      const allocations = (line.allocations ?? []).map((a: any, at: number) => ({
        ...a,
        id: String(a.id ?? `alloc_${index}_${at}`),
        return_qty: round2(Number(a.return_qty) || 0),
        total_amount: round2(Number(a.total_amount) || 0),
        status: a.status ?? "pending",
      }));
      const allocatedQty = allocations.reduce((s: number, a: any) => s + a.return_qty, 0);
      const ourLineTotal = round2(allocations.reduce((s: number, a: any) => s + a.total_amount, 0));
      ourTotal = round2(ourTotal + ourLineTotal);
      return {
        ...line,
        id: String(line.id ?? `dnl_${index + 1}`),
        line_no: index + 1,
        customer_line_total: customerLineTotal,
        allocations,
        allocated_qty: round2(allocatedQty),
        allocation_status:
          allocations.length === 0 ? "unmatched" : round2(allocatedQty) === qty ? "full" : allocatedQty > qty ? "over" : allocatedQty > 0 ? "partial" : "unallocated",
        our_line_total: ourLineTotal,
        line_variance: round2(customerLineTotal - ourLineTotal),
        line_status: line.line_status ?? "pending",
      };
    });
    return { lines: computed, ourTotal };
  };

  const unknownInvoice = (lines: any[]) =>
    lines.some((line: any) =>
      (line.allocations ?? []).some(
        (a: any) => a.invoice_number && !SERVER_INVOICES.includes(String(a.invoice_number))
      )
    );

  const record = (note: FakeNote) => ({ ...note, lines: note.lines, audit_log: note.audit_log });

  const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

  vi.stubGlobal(
    "fetch",
    withMasters(
      vi.fn(async (url: any, init: any) => {
        const path = String(url);
        const method = String(init?.method ?? "GET").toUpperCase();
        const body = init?.body ? JSON.parse(init.body) : null;
        calls.push({ url: path, method, body });

        if (path.includes("/api/returns/sales") && method === "POST") {
          const id = nextReturnId++;
          const seq = returns.length + 1;
          const items = (body.items ?? []).map((item: any, at: number) => ({
            ...item,
            id: id * 100 + at,
            qty: Number(item.qty),
            unit_price: Number(item.unit_price),
            taxable_amount: round2(Number(item.qty) * Number(item.unit_price)),
            total_amount: round2(Number(item.qty) * Number(item.unit_price) * 1.12),
          }));
          const subtotal = round2(items.reduce((s: number, i: any) => s + i.taxable_amount, 0));
          const created = {
            id,
            // The store keeps the key the note was filed under, which is how the till reads it back.
            external_id: body.external_id ?? null,
            module_key: "credit_note",
            invoice_number: `SR/2026-27/${String(seq).padStart(4, "0")}`,
            invoice_date: "2026-12-05",
            customer_name: SERVER_PARTY.name,
            place_of_supply: SERVER_PARTY.place_of_supply,
            subtotal,
            taxable_subtotal: subtotal,
            tax_total: round2(subtotal * 0.12),
            cgst_total: round2((subtotal * 0.12) / 2),
            sgst_total: round2((subtotal * 0.12) / 2),
            igst_total: 0,
            round_off: 0,
            grand_total: round2(subtotal * 1.12),
            paid_amount: round2(subtotal * 1.12),
            payment_mode: "Credit Adjust",
            status: "issued",
            original_invoice_number: body.original_invoice_number,
            items,
          };
          returns.push(created);
          return json({ success: true, credit_note_number: created.invoice_number, invoice: created }, 201);
        }

        if (path.endsWith("/api/customer-debit-notes") && method === "POST") {
          const replay = notes.find((n) => n.external_id === body.external_id);
          if (replay) return json({ success: true, is_idempotent_replay: true, debit_note: record(replay) });

          if (String(body.debit_note_number).startsWith("DN-DUP")) {
            return json(
              {
                success: false,
                error: "DUPLICATE_DEBIT_NOTE",
                message: `Debit Note #${body.debit_note_number} is already registered for this customer.`,
              },
              422
            );
          }
          if (unknownInvoice(body.lines ?? [])) {
            return json(
              {
                success: false,
                code: "UNKNOWN_INVOICE",
                message: "The note names an invoice this store does not have.",
                field: "lines",
              },
              422
            );
          }

          const { lines, ourTotal } = compute(body.lines ?? []);
          const customerAmount = round2(Number(body.customer_dn_amount) || 0);
          notes.push({
            id: String(nextNoteId++),
            external_id: body.external_id,
            debit_note_number: body.debit_note_number,
            debit_note_date: body.debit_note_date,
            received_date: body.received_date ?? "2026-12-05",
            // The server's masters name the buyer and her state, whatever the till sent.
            customer_id: String(SERVER_PARTY.id),
            customer_name: SERVER_PARTY.name,
            customer_gstin: SERVER_PARTY.gstin,
            customer_phone: SERVER_PARTY.phone,
            place_of_supply: SERVER_PARTY.place_of_supply,
            customer_dn_amount: customerAmount,
            our_calculated_amount: ourTotal,
            variance: round2(customerAmount - ourTotal),
            credit_note_option: body.credit_note_option ?? "B",
            status: "received",
            lines,
            credit_notes_issued: [],
            notes: body.notes ?? null,
            audit_log: [{ timestamp: 1, action: "DEBIT_NOTE_RECEIVED", user: "Counter", details: "registered" }],
            created_at: Date.now(),
            updated_at: Date.now(),
          });
          return json({ success: true, debit_note: record(notes[notes.length - 1]) }, 201);
        }

        // The store's single-bill read answers by id, by number, or by the key the till filed it
        // under — the same three ways `findStoreInvoice` resolves a credit note.
        const singleMatch = path.match(/\/api\/invoices\/([^/?]+)$/);
        if (singleMatch && method === "GET") {
          const ref = decodeURIComponent(singleMatch[1]);
          const target = returns.find(
            (r) => String(r.id) === ref || r.invoice_number === ref || r.external_id === ref
          );

          return target ? json({ success: true, invoice: target }) : json({ success: false, message: "Not found." }, 404);
        }

        const cancelMatch = path.match(/\/api\/invoices\/(\d+)\/cancel$/);
        if (cancelMatch && method === "POST") {
          const target = returns.find((r) => String(r.id) === cancelMatch[1]);
          if (!target) return json({ success: false, message: "Credit note not found." }, 404);
          target.status = "cancelled";
          return json({ success: true, status: "cancelled", invoice: target });
        }

        const putMatch = path.match(/\/api\/customer-debit-notes\/([^/?]+)$/);
        if (putMatch && (method === "PUT" || method === "PATCH")) {
          const note = notes.find((n) => n.id === putMatch[1] || n.external_id === putMatch[1]);
          if (!note) return json({ success: false, message: "Debit note not found in this store." }, 404);
          // An issued note is closed to re-editing, but it still has to be settled or cancelled.
          const closing = ["settled", "cancelled"].includes(String(body.status)) && body.status !== note.status;
          if (["credit_note_issued", "settled", "cancelled"].includes(note.status) && !closing) {
            return json(
              {
                success: false,
                error: "DEBIT_NOTE_LOCKED",
                message: `Cannot modify debit note with status "${note.status}".`,
              },
              422
            );
          }
          const { lines, ourTotal } = compute(body.lines ?? note.lines);
          const customerAmount = round2(Number(body.customer_dn_amount ?? note.customer_dn_amount) || 0);
          Object.assign(note, {
            lines,
            notes: body.notes ?? note.notes,
            status: body.status ?? note.status,
            customer_dn_amount: customerAmount,
            our_calculated_amount: ourTotal,
            variance: round2(customerAmount - ourTotal),
            credit_notes_issued: body.credit_notes_issued ?? note.credit_notes_issued,
            approval_notes: Object.prototype.hasOwnProperty.call(body, "approval_notes")
              ? body.approval_notes
              : note.approval_notes,
            approved_by: Object.prototype.hasOwnProperty.call(body, "approval_notes") ? "Counter" : note.approved_by,
            updated_at: Date.now(),
          });
          if (Array.isArray(body.credit_notes_issued)) note.credit_notes_issued = body.credit_notes_issued;
          note.audit_log = [
            ...note.audit_log,
            { timestamp: 2, action: body.status ? `STATUS_${body.status}` : "DEBIT_NOTE_UPDATED", user: "Counter", details: "updated" },
          ];
          return json({ success: true, debit_note: record(note) });
        }

        if (path.includes("/api/customer-debit-notes") && method === "GET") {
          return json({ success: true, debit_notes: notes.map(record) });
        }

        return json({ success: false, message: `Unhandled door ${method} ${path}` }, 404);
      }),
    ),
  );

  return { calls, notes, returns };
}

const seed = async () => {
  getMockDatabase().reset();
  memoryCache.clear();
  await sqliteStorage.initDatabase();

  await sqliteStorage.insertRecord("products", "prod_dolo_cdn", {
    id: "prod_dolo_cdn",
    name: "Dolo 650 Tablet",
    barcode: "8901234000555",
    mrp: 32.0,
    sel_rate: 30.0,
    gst_percent: 12,
    units_per_pack: 1,
    is_active: true,
  });
  await sqliteStorage.insertRecord("product_batches", "batch_dolo_cdn1", {
    id: "batch_dolo_cdn1",
    product_id: "prod_dolo_cdn",
    batch_no: "DL2601",
    expiry_date: "2027-10",
    stock_qty: 50,
    selling_rate: 30.0,
  });
  await sqliteStorage.insertRecord("product_batches", "batch_dolo_cdn2", {
    id: "batch_dolo_cdn2",
    product_id: "prod_dolo_cdn",
    batch_no: "DL2602",
    expiry_date: "2027-12",
    stock_qty: 40,
    selling_rate: 28.0,
  });

  await sqliteStorage.insertRecord("customers", "cust_medicare_b2b", {
    id: "cust_medicare_b2b",
    name: "MediCare Pharma B2B",
    gstin: "32AAACM1234F1Z1",
    phone: "9876543210",
    outstanding_balance: 15000,
    credit_limit: 50000,
    is_active: true,
  });

  // INV-101: 6 strips of DL2601 @ 30. INV-118: 10 strips of DL2602 @ 28.
  await sqliteStorage.insertRecord("invoices", "inv_101", {
    id: "inv_101",
    module_key: "invoice",
    invoice_number: "INV-101",
    invoice_date: "2026-05-10",
    customer_id: "cust_medicare_b2b",
    customer_name: "MediCare Pharma B2B",
    customer_gstin: "32AAACM1234F1Z1",
    place_of_supply: "32-Kerala",
    subtotal: 180,
    tax_total: 21.6,
    grand_total: 202,
    paid_amount: 202,
    payment_mode: "Bank Transfer",
    status: "issued",
  });
  await sqliteStorage.insertRecord("invoice_items", "inv_item_101_1", {
    id: "inv_item_101_1",
    invoice_id: "inv_101",
    product_id: "prod_dolo_cdn",
    product_name: "Dolo 650 Tablet",
    batch_id: "batch_dolo_cdn1",
    batch_no: "DL2601",
    expiry_date: "2027-10",
    qty: 6,
    unit_price: 30.0,
    discount_percent: 0,
    gst_percent: 12,
    total_amount: 201.6,
  });
  await sqliteStorage.insertRecord("invoices", "inv_118", {
    id: "inv_118",
    module_key: "invoice",
    invoice_number: "INV-118",
    invoice_date: "2026-06-15",
    customer_id: "cust_medicare_b2b",
    customer_name: "MediCare Pharma B2B",
    customer_gstin: "32AAACM1234F1Z1",
    place_of_supply: "32-Kerala",
    subtotal: 280,
    tax_total: 33.6,
    grand_total: 314,
    paid_amount: 314,
    payment_mode: "Bank Transfer",
    status: "issued",
  });
  await sqliteStorage.insertRecord("invoice_items", "inv_item_118_1", {
    id: "inv_item_118_1",
    invoice_id: "inv_118",
    product_id: "prod_dolo_cdn",
    product_name: "Dolo 650 Tablet",
    batch_id: "batch_dolo_cdn2",
    batch_no: "DL2602",
    expiry_date: "2027-12",
    qty: 10,
    unit_price: 28.0,
    discount_percent: 0,
    gst_percent: 12,
    total_amount: 313.6,
  });
};

describe("customerDebitNoteService - the server holds the register", () => {
  const input = (overrides: Partial<CustomerDebitNoteInput> = {}): CustomerDebitNoteInput => ({
    debit_note_number: "DN-MED-001",
    debit_note_date: "2026-07-01",
    customer_id: "cust_medicare_b2b",
    customer_dn_amount: 500,
    lines: [
      {
        product_id: "prod_dolo_cdn",
        product_name: "Dolo 650 Tablet",
        customer_qty: 5,
        customer_unit_price: 30,
        customer_gst_percent: 12,
      },
    ],
    ...overrides,
  });

  beforeEach(async () => {
    await seed();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("registers the note in one write and mirrors the server's answer", async () => {
    const server = startFakeRegister();

    const res = await customerDebitNoteService.createDebitNote(
      input({
        customer_dn_amount: 350,
        lines: [
          {
            product_id: "prod_dolo_cdn",
            product_name: "Dolo 650 Tablet",
            customer_qty: 10,
            customer_unit_price: 30,
            customer_gst_percent: 12,
            allocations: await customerDebitNoteService.autoSuggestAllocationsForLine(
              "cust_medicare_b2b",
              "prod_dolo_cdn",
              undefined,
              10
            ),
          },
        ],
      })
    );

    const posts = server.calls.filter((c) => c.url.includes("/api/customer-debit-notes") && c.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain("/api/customer-debit-notes");
    const sent = posts[0].body;
    expect(sent.external_id).toMatch(/^cdn_/);
    expect(sent.debit_note_number).toBe("DN-MED-001");
    expect(sent.customer_id).toBe("cust_medicare_b2b");
    expect(sent.lines[0].allocations).toHaveLength(2);

    // The till sends no money verdicts and no numbering of its own; the server answers them.
    expect(sent).not.toHaveProperty("variance");
    expect(sent).not.toHaveProperty("our_calculated_amount");
    expect(sent).not.toHaveProperty("id");

    // The mirrored row is the server's: its id, its buyer, its arithmetic.
    const book = await customerDebitNoteService.getDebitNoteById(res.debitNoteId);
    expect(res.debitNoteId).toBe("700");
    expect(book).toMatchObject({
      id: "700",
      customer_id: "41",
      customer_name: "MediCare Pharma B2B",
      place_of_supply: "32-Kerala",
      status: "received",
      // (6 * 30 * 1.12 = 201.6) + (4 * 28 * 1.12 = 125.44)
      our_calculated_amount: 327.04,
      variance: 22.96,
    });
    expect(book?.lines[0].allocation_status).toBe("full");
    expect(book?.audit_log[0].action).toBe("DEBIT_NOTE_RECEIVED");

    // Nothing is held back for a later push, and the till's own stock is untouched.
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    const batches = await productsStore.getBatchesForProduct("prod_dolo_cdn", false);
    expect(batches.find((b) => b.batch_no === "DL2601")?.stock_qty).toBe(50);
  });

  it("refuses an allocation that names a bill the server does not have", async () => {
    const server = startFakeRegister();

    const allocations = await customerDebitNoteService.autoSuggestAllocationsForLine(
      "cust_medicare_b2b",
      "prod_dolo_cdn",
      "DL2601",
      6
    );
    server.notes.length = 0;
    // The door only knows INV-101/INV-118; a forged invoice number must not register.
    allocations[0].invoice_number = "INV-FORGED";

    await expect(
      customerDebitNoteService.createDebitNote(
        input({ lines: [{ ...input().lines[0], customer_qty: 6, allocations }] })
      )
    ).rejects.toThrow(/names an invoice this store does not have/i);

    expect(await sqliteStorage.findAll("customer_debit_notes")).toHaveLength(0);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });

  it("shows the server's duplicate refusal instead of keeping a second copy", async () => {
    startFakeRegister();

    await customerDebitNoteService.createDebitNote(input());

    await expect(
      customerDebitNoteService.createDebitNote(input({ debit_note_number: "DN-DUP-001" }))
    ).rejects.toThrow(/already registered for this customer/i);

    const second = await customerDebitNoteService.createDebitNote(
      input({ debit_note_number: "DN-MED-002" })
    );
    expect(second.success).toBe(true);
    expect(await sqliteStorage.findAll("customer_debit_notes")).toHaveLength(2);
  });

  it("sends an edit to the server and keeps the audit trail it appends", async () => {
    const server = startFakeRegister();
    const created = await customerDebitNoteService.createDebitNote(input({ customer_dn_amount: 327 }));

    const updated = await customerDebitNoteService.updateDebitNote(created.debitNoteId, {
      customer_dn_amount: 300,
      notes: "Customer agreed to our batch rate",
    });

    const puts = server.calls.filter((c) => c.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0].url).toContain(`/api/customer-debit-notes/${created.debitNoteId}`);
    expect(puts[0].body.id).toBe("700");
    expect(puts[0].body.customer_dn_amount).toBe(300);

    // The note has no allocations, so our side stays nil and the whole amount is variance.
    expect(updated.our_calculated_amount).toBe(0);
    expect(updated.variance).toBe(300);
    expect(updated.audit_log.map((a) => a.action)).toEqual(["DEBIT_NOTE_RECEIVED", "DEBIT_NOTE_UPDATED"]);

    const book = await customerDebitNoteService.getDebitNoteById(created.debitNoteId);
    expect(book?.customer_dn_amount).toBe(300);
    expect(book?.notes).toBe("Customer agreed to our batch rate");
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });

  it("sends the verdicts for approval and lets the server stamp the approval", async () => {
    const server = startFakeRegister();
    const created = await customerDebitNoteService.createDebitNote(
      input({
        debit_note_number: "DN-MED-APPROVE",
        customer_dn_amount: 327,
        lines: [
          {
            product_id: "prod_dolo_cdn",
            product_name: "Dolo 650 Tablet",
            customer_qty: 10,
            customer_unit_price: 30,
            customer_gst_percent: 12,
            allocations: await customerDebitNoteService.autoSuggestAllocationsForLine(
              "cust_medicare_b2b",
              "prod_dolo_cdn",
              undefined,
              10
            ),
          },
        ],
      })
    );

    const book = await customerDebitNoteService.getDebitNoteById(created.debitNoteId);
    const approved = await customerDebitNoteService.approveDebitNote(created.debitNoteId, {
      lineDecisions: [{ lineId: book!.lines[0].id, status: "approved", varianceAction: "use_ours", reason: "Verified batch rate" }],
      notes: "Verified against INV-101 and INV-118",
    });

    const put = server.calls.find((c) => c.method === "PUT")!;
    expect(put.body.status).toBe("approved");
    expect(put.body.approval_notes).toBe("Verified against INV-101 and INV-118");
    expect(put.body.lines[0].line_status).toBe("approved");
    expect(put.body.lines[0].allocations.every((a: any) => a.status === "approved")).toBe(true);

    expect(approved.status).toBe("approved");
    expect(approved.approved_by).toBe("Counter");
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });

  it("leaves the mirror alone when the server has locked the note", async () => {
    const server = startFakeRegister();
    const created = await customerDebitNoteService.createDebitNote(input({ debit_note_number: "DN-MED-LOCK" }));

    // Another till issued the credit notes while this screen still had the note open.
    server.notes[0].status = "credit_note_issued";

    await expect(
      customerDebitNoteService.updateDebitNote(created.debitNoteId, { customer_dn_amount: 999 })
    ).rejects.toThrow(/Cannot modify debit note with status "credit_note_issued"/);

    const book = await customerDebitNoteService.getDebitNoteById(created.debitNoteId);
    expect(book?.customer_dn_amount).toBe(500);
    expect(book?.status).toBe("received");
  });

  it("files one server credit note per original invoice and stores its numbers", async () => {
    const server = startFakeRegister();
    const created = await customerDebitNoteService.createDebitNote(
      input({
        debit_note_number: "DN-MED-ISSUE",
        customer_dn_amount: 327,
        credit_note_option: "B",
        lines: [
          {
            product_id: "prod_dolo_cdn",
            product_name: "Dolo 650 Tablet",
            customer_qty: 10,
            customer_unit_price: 30,
            customer_gst_percent: 12,
            allocations: await customerDebitNoteService.autoSuggestAllocationsForLine(
              "cust_medicare_b2b",
              "prod_dolo_cdn",
              undefined,
              10
            ),
          },
        ],
      })
    );
    await customerDebitNoteService.approveDebitNote(created.debitNoteId, {});

    const res = await customerDebitNoteService.issueCreditNotes(created.debitNoteId, { creditNoteOption: "B" });

    // A credit note on the server reverses one bill, so two invoices mean two filings.
    const returnCalls = server.calls.filter((c) => c.url.includes("/api/returns/sales"));
    expect(returnCalls).toHaveLength(2);
    expect(returnCalls.map((c) => c.body.original_invoice_number)).toEqual(["INV-101", "INV-118"]);
    expect(returnCalls[0].body.external_id).toMatch(/^sr_/);
    expect(returnCalls[0].body.refund_mode).toBe("Credit Adjust");
    expect(returnCalls[0].body.items[0]).toMatchObject({
      product_id: "prod_dolo_cdn",
      batch_no: "DL2601",
      qty: 6,
      unit_price: 30,
      gst_percent: 12,
      stock_action: "restock",
    });

    expect(res.creditNotes).toHaveLength(2);
    expect(res.creditNotes.map((c) => c.credit_note_number)).toEqual(["SR/2026-27/0001", "SR/2026-27/0002"]);
    expect(res.creditNotes[0].original_invoice_numbers).toEqual(["INV-101"]);
    expect(res.creditNotes[0].grand_total).toBe(201.6);
    expect(res.creditNotes[0].lines[0].batch_no).toBe("DL2601");
    expect(res.totalCreditAmount).toBe(327.04);

    const mirrored = await sqliteStorage.findAll<any>("credit_notes");
    expect(mirrored).toHaveLength(2);
    expect(mirrored.map((c) => c.credit_note_number).sort()).toEqual(["SR/2026-27/0001", "SR/2026-27/0002"]);

    // The register records the notes it issued, under the server's status write.
    const finalPut = server.calls.filter((c) => c.method === "PUT").at(-1)!;
    expect(finalPut.body.status).toBe("credit_note_issued");
    expect(finalPut.body.credit_notes_issued).toHaveLength(2);
    const book = await customerDebitNoteService.getDebitNoteById(created.debitNoteId);
    expect(book?.status).toBe("credit_note_issued");

    // The shelf, the ledger and the queue belong to the server.
    const batches = await productsStore.getBatchesForProduct("prod_dolo_cdn", false);
    expect(batches.find((b) => b.batch_no === "DL2601")?.stock_qty).toBe(50);
    expect(batches.find((b) => b.batch_no === "DL2602")?.stock_qty).toBe(40);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });

  it("files per invoice even when the option asks for one consolidated note", async () => {
    const server = startFakeRegister();
    const created = await customerDebitNoteService.createDebitNote(
      input({
        debit_note_number: "DN-MED-CONSO",
        customer_dn_amount: 327,
        credit_note_option: "A",
        lines: [
          {
            product_id: "prod_dolo_cdn",
            product_name: "Dolo 650 Tablet",
            customer_qty: 10,
            customer_unit_price: 30,
            customer_gst_percent: 12,
            allocations: await customerDebitNoteService.autoSuggestAllocationsForLine(
              "cust_medicare_b2b",
              "prod_dolo_cdn",
              undefined,
              10
            ),
          },
        ],
      })
    );
    await customerDebitNoteService.approveDebitNote(created.debitNoteId, {});

    const res = await customerDebitNoteService.issueCreditNotes(created.debitNoteId, { creditNoteOption: "A" });

    expect(server.calls.filter((c) => c.url.includes("/api/returns/sales"))).toHaveLength(2);
    expect(res.creditNotes).toHaveLength(2);
    // The set still hangs off one debit note, which is what option A was for.
    expect(res.creditNotes.every((c) => c.source_debit_note_number === "DN-MED-CONSO")).toBe(true);
  });

  it("sends a discarded line to the server as a stock action, never a local write-back", async () => {
    const server = startFakeRegister();
    const allocations = await customerDebitNoteService.autoSuggestAllocationsForLine(
      "cust_medicare_b2b",
      "prod_dolo_cdn",
      "DL2601",
      6
    );
    allocations[0].condition = "damaged";

    const created = await customerDebitNoteService.createDebitNote(
      input({
        debit_note_number: "DN-MED-DISCARD",
        customer_dn_amount: 202,
        lines: [{ ...input().lines[0], customer_qty: 6, allocations }],
      })
    );
    await customerDebitNoteService.approveDebitNote(created.debitNoteId, {});
    await customerDebitNoteService.issueCreditNotes(created.debitNoteId);

    const returnCall = server.calls.find((c) => c.url.includes("/api/returns/sales"))!;
    expect(returnCall.body.items[0].stock_action).toBe("damaged_discard");

    // The credit note mirror keeps the register's shelf word. The note itself is now only the
    // store's row — the returns module stopped keeping a copy — so the shelf decision is read
    // back from the store's line, in the door's own word.
    const cn = (await sqliteStorage.findAll<any>("credit_notes"))[0];
    expect(cn.lines[0].condition).toBe("damaged");
    expect(server.returns[0].items[0].stock_action).toBe("damaged_discard");
    expect(await sqliteStorage.findAll("sales_returns")).toHaveLength(0);
    const batches = await productsStore.getBatchesForProduct("prod_dolo_cdn", false);
    expect(batches.find((b) => b.batch_no === "DL2601")?.stock_qty).toBe(50);
  });

  it("voids an issued note through the server and mirrors the answer", async () => {
    const server = startFakeRegister();
    const created = await customerDebitNoteService.createDebitNote(
      input({
        debit_note_number: "DN-MED-VOID",
        customer_dn_amount: 201.6,
        lines: [
          {
            product_id: "prod_dolo_cdn",
            product_name: "Dolo 650 Tablet",
            customer_qty: 6,
            customer_unit_price: 30,
            customer_gst_percent: 12,
            allocations: await customerDebitNoteService.autoSuggestAllocationsForLine(
              "cust_medicare_b2b",
              "prod_dolo_cdn",
              "DL2601",
              6
            ),
          },
        ],
      })
    );
    await customerDebitNoteService.approveDebitNote(created.debitNoteId, {});
    const issued = await customerDebitNoteService.issueCreditNotes(created.debitNoteId);
    const creditNoteId = issued.creditNotes[0].id;

    const before = server.calls.length;
    await customerDebitNoteService.cancelCreditNote(creditNoteId, "Wrong batch returned");

    // The void asks the store which note this key is, then cancels it by the store's own id.
    const voidCalls = server.calls.slice(before);
    expect(voidCalls[0].url).toContain(`/api/invoices/${creditNoteId}`);
    const cancelCall = voidCalls.find((call) => call.url.endsWith("/cancel"))!;
    expect(cancelCall.url).toContain("/api/invoices/900/cancel");
    expect(cancelCall.body).toMatchObject({ id: "900", reason: "Wrong batch returned" });

    const cn = (await sqliteStorage.findAll<any>("credit_notes")).find((c) => c.id === creditNoteId);
    expect(cn).toMatchObject({ status: "cancelled", cancellation_reason: "Wrong batch returned" });
    // The void lives on the store's row; there is no device copy of the note left to mark.
    expect(server.returns.find((r) => String(r.id) === "900")?.status).toBe("cancelled");
    expect(await sqliteStorage.findAll("sales_returns")).toHaveLength(0);

    // The register stays as the server left it, and no stock or ledger moved locally.
    const book = await customerDebitNoteService.getDebitNoteById(created.debitNoteId);
    expect(book?.status).toBe("credit_note_issued");
    const batches = await productsStore.getBatchesForProduct("prod_dolo_cdn", false);
    expect(batches.find((b) => b.batch_no === "DL2601")?.stock_qty).toBe(50);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });

  it("settles the note on the server and mirrors the settled status", async () => {
    const server = startFakeRegister();
    const created = await customerDebitNoteService.createDebitNote(
      input({
        debit_note_number: "DN-MED-SETTLE",
        customer_dn_amount: 201.6,
        lines: [
          {
            product_id: "prod_dolo_cdn",
            product_name: "Dolo 650 Tablet",
            customer_qty: 6,
            customer_unit_price: 30,
            customer_gst_percent: 12,
            allocations: await customerDebitNoteService.autoSuggestAllocationsForLine(
              "cust_medicare_b2b",
              "prod_dolo_cdn",
              "DL2601",
              6
            ),
          },
        ],
      })
    );
    await customerDebitNoteService.approveDebitNote(created.debitNoteId, {});
    await customerDebitNoteService.issueCreditNotes(created.debitNoteId);

    const settled = await customerDebitNoteService.settleDebitNote(created.debitNoteId, {
      type: "adjust",
      adjustments: [{ credit_note_id: "sr_x", amount: 202, method: "Against next bill", notes: "Settled" }],
      refunded_amount: 0,
      settled_date: "2026-12-05",
    } as any);

    const lastPut = server.calls.filter((c) => c.method === "PUT").at(-1)!;
    expect(lastPut.body.status).toBe("settled");
    expect(lastPut.body.settlement.type).toBe("adjust");
    expect(settled.status).toBe("settled");
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });

  it("lists the register from the server and caches it for the screen", async () => {
    const server = startFakeRegister();
    await customerDebitNoteService.createDebitNote(input({ debit_note_number: "DN-MED-LIST" }));

    // A stale row the till once kept must not outrank the register.
    await sqliteStorage.insertRecord("customer_debit_notes", "999", {
      id: "999",
      debit_note_number: "DN-STALE",
      customer_id: "41",
      customer_name: "MediCare Pharma B2B",
      status: "received",
      customer_dn_amount: 1,
      variance: 0,
      lines: [],
      credit_notes_issued: [],
      audit_log: [],
      created_at: Date.now() + 5_000_000,
    });

    const rows = await customerDebitNoteService.getDebitNotes();
    const fromServer = server.calls.filter((c) => c.method === "GET");
    expect(fromServer).toHaveLength(1);
    expect(fromServer[0].url).toContain("/api/customer-debit-notes");
    expect(rows.map((r) => r.debit_note_number)).toEqual(["DN-MED-LIST"]);
  });

  it("builds the variance report from the register the server holds", async () => {
    startFakeRegister();
    await customerDebitNoteService.createDebitNote(
      input({ debit_note_number: "DN-MED-REP", customer_dn_amount: 1000 })
    );

    const report = await customerDebitNoteService.getDebitNotesReport();
    expect(report.entries).toHaveLength(1);
    expect(report.entries[0].debit_note_number).toBe("DN-MED-REP");
    expect(report.totals.total_dn_amount).toBe(1000);
    expect(report.totals.pending_count).toBe(1);
  });

  it("refuses an incomplete note before it reaches the server", async () => {
    const server = startFakeRegister();

    await expect(customerDebitNoteService.createDebitNote(input({ debit_note_number: "  " }))).rejects.toThrow(
      /Number is required/
    );
    await expect(customerDebitNoteService.createDebitNote(input({ customer_id: "" }))).rejects.toThrow(/Customer is required/);
    await expect(customerDebitNoteService.createDebitNote(input({ lines: [] }))).rejects.toThrow(/product line is required/);

    expect(server.calls).toHaveLength(0);
  });
});

describe("allocation suggestions against the till's own bills", () => {
  beforeEach(async () => {
    await seed();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("matches the exact batch first, then runs FIFO across invoices", async () => {
    const exact = await customerDebitNoteService.autoSuggestAllocationsForLine(
      "cust_medicare_b2b",
      "prod_dolo_cdn",
      "DL2601",
      6
    );
    expect(exact).toHaveLength(1);
    expect(exact[0].invoice_number).toBe("INV-101");
    expect(exact[0].return_qty).toBe(6);
    expect(exact[0].suggestion_method).toBe("exact_batch");

    const across = await customerDebitNoteService.autoSuggestAllocationsForLine(
      "cust_medicare_b2b",
      "prod_dolo_cdn",
      undefined,
      10
    );
    expect(across.map((a) => [a.invoice_number, a.return_qty, a.unit_price])).toEqual([
      ["INV-101", 6, 30],
      ["INV-118", 4, 28],
    ]);
  });

  it("correctly evaluates the Section 34 GST deadline", () => {
    const check1 = checkSec34TimeLimit("2026-06-15", "2027-08-01");
    expect(check1.isExpired).toBe(false);
    expect(check1.deadlineDate).toBe("2027-11-30");
    expect(check1.warning).toBeUndefined();

    const check2 = checkSec34TimeLimit("2026-06-15", "2027-12-15");
    expect(check2.isExpired).toBe(true);
    expect(check2.warning).toBeDefined();
  });
});
