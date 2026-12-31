import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { billLine, billRow, billServer, debitNoteRow, type BillServer } from "../../test/billServer";
import { mastersServer } from "../../test/mastersServer";
import { memoryCache } from "../data/memoryCache";
import {
  customerDebitNoteService,
  checkSec34TimeLimit,
  type CustomerDebitNoteInput,
} from "./customerDebitNoteService";

/**
 * T3.3: the customer debit note register is the store's book, and so are the bills a complaint is
 * allocated against. The till sends the buyer's note; the store numbers nothing of its own away
 * from there, re-prices every line, refuses a note naming a bill it does not have, names the buyer
 * from its own party book, and writes the audit trail. The credit notes come out of the sales-return
 * door, so the shelf and the customer's balance move there.
 */

/** The party as the store's master holds her — the till only ever names her by the store's key. */
const PARTY = {
  id: 41,
  external_id: "cust_medicare_b2b",
  type: "customer",
  name: "MediCare Pharma B2B",
  gstin: "32AAACM1234F1Z1",
  phone: "9876543210",
  place_of_supply: "32-Kerala",
};

/** INV-101: 6 strips of DL2601 @ 30. INV-118: 10 strips of DL2602 @ 28. */
const partyBills = () => [
  billRow({
    id: 101,
    external_id: "inv_101",
    invoice_number: "INV-101",
    invoice_date: "2026-05-10",
    customer_id: PARTY.id,
    customer_name: PARTY.name,
    customer_gstin: PARTY.gstin,
    place_of_supply: "32-Kerala",
    tax_type: "intra_state",
    subtotal: 180,
    taxable_subtotal: 180,
    discount_total: 0,
    tax_total: 21.6,
    cgst_total: 10.8,
    sgst_total: 10.8,
    igst_total: 0,
    grand_total: 202,
    paid_amount: 202,
    payment_mode: "Bank Transfer",
    items: [
      billLine({
        id: 901,
        product_id: "prod_dolo_cdn",
        batch_no: "DL2601",
        expiry_date: "2027-10",
        qty: 6,
        units_per_pack: 1,
        unit_price: 30,
        gst_percent: 12,
        taxable_amount: 180,
        cgst_amount: 10.8,
        sgst_amount: 10.8,
        total_amount: 201.6,
      }),
    ],
  }),
  billRow({
    id: 118,
    external_id: "inv_118",
    invoice_number: "INV-118",
    invoice_date: "2026-06-15",
    customer_id: PARTY.id,
    customer_name: PARTY.name,
    customer_gstin: PARTY.gstin,
    place_of_supply: "32-Kerala",
    tax_type: "intra_state",
    subtotal: 280,
    taxable_subtotal: 280,
    discount_total: 0,
    tax_total: 33.6,
    cgst_total: 16.8,
    sgst_total: 16.8,
    igst_total: 0,
    grand_total: 314,
    paid_amount: 314,
    payment_mode: "Bank Transfer",
    items: [
      billLine({
        id: 918,
        product_id: "prod_dolo_cdn",
        batch_no: "DL2602",
        expiry_date: "2027-12",
        qty: 10,
        units_per_pack: 1,
        unit_price: 28,
        gst_percent: 12,
        taxable_amount: 280,
        cgst_amount: 16.8,
        sgst_amount: 16.8,
        total_amount: 313.6,
      }),
    ],
  }),
];

/** The store, answering every door this screen uses: its bills, its register, its party book. */
const openStore = (overrides: { debitNotes?: Record<string, any>[] } = {}): BillServer => {
  const masters = mastersServer({ parties: [PARTY] });
  const server = billServer({
    bills: partyBills(),
    debitNotes: overrides.debitNotes,
    party: (customerId) =>
      (masters.rows.parties ?? []).find(
        (party) => String(party.id) === customerId || String(party.external_id ?? "") === customerId,
      ) ?? null,
    otherwise: masters.fetch as unknown as typeof fetch,
  });
  server.install();

  return server;
};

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

/** The note typed against the store's own bills: 10 strips, allocated across INV-101 and INV-118. */
const allocatedInput = async (overrides: Partial<CustomerDebitNoteInput> = {}): Promise<CustomerDebitNoteInput> => ({
  ...input({
    customer_dn_amount: 327.04,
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
  }),
  ...overrides,
});

describe("customerDebitNoteService - the store holds the register", () => {
  let server: BillServer;

  beforeEach(() => {
    memoryCache.clear();
    server = openStore();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("registers the note in one write and keeps the server's answer", async () => {
    const res = await customerDebitNoteService.createDebitNote(
      await allocatedInput({
        customer_dn_amount: 350,
        lines: [
          {
            product_id: "prod_dolo_cdn",
            product_name: "Dolo 650 Tablet",
            customer_qty: 10,
            customer_unit_price: 30,
            customer_gst_percent: 12,
            // A tampered line total: the store recomputes the buyer's side from the bill.
            customer_line_total: 9_999,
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

    const posts = server.sent("POST", "/api/customer-debit-notes");
    expect(posts).toHaveLength(1);
    const sent = posts[0].body!;
    expect(posts[0].idempotencyKey).toBe(sent.external_id);
    expect(String(sent.external_id)).toMatch(/^cdn_/);
    expect(sent.debit_note_number).toBe("DN-MED-001");
    expect(sent.customer_id).toBe("cust_medicare_b2b");
    expect(sent.lines[0].allocations).toHaveLength(2);

    // The till sends no money verdicts and no numbering of its own; the store answers them.
    expect(sent).not.toHaveProperty("variance");
    expect(sent).not.toHaveProperty("our_calculated_amount");
    expect(sent).not.toHaveProperty("id");

    // The note the screen reopens is the store's row: its id, its buyer, its arithmetic.
    const book = await customerDebitNoteService.getDebitNoteById(res.debitNoteId);
    expect(res.debitNoteId).toBe("700");
    expect(book).toMatchObject({
      id: "700",
      // The store names the buyer from its own party book, whatever text the till sent.
      customer_id: "41",
      customer_name: "MediCare Pharma B2B",
      customer_gstin: "32AAACM1234F1Z1",
      place_of_supply: "32-Kerala",
      status: "received",
      // (6 * 30 * 1.12 = 201.6) + (4 * 28 * 1.12 = 125.44)
      our_calculated_amount: 327.04,
      variance: 22.96,
    });
    expect(book?.lines[0].allocation_status).toBe("full");
    expect(book?.lines[0].customer_line_total).toBe(336);
    expect(book?.audit_log[0].action).toBe("DEBIT_NOTE_RECEIVED");

    // Registering a complaint files no credit note: only the register was written to.
    expect(server.sent("POST", "/api/returns/sales")).toHaveLength(0);
  });

  it("refuses an allocation that names a bill the store does not have", async () => {
    const allocations = await customerDebitNoteService.autoSuggestAllocationsForLine(
      "cust_medicare_b2b",
      "prod_dolo_cdn",
      "DL2601",
      6
    );
    // The register knows INV-101/INV-118; a forged bill number must not register.
    allocations[0].invoice_number = "INV-FORGED";

    await expect(
      customerDebitNoteService.createDebitNote(
        input({ lines: [{ ...input().lines[0], customer_qty: 6, allocations }] })
      )
    ).rejects.toThrow(/names an invoice this store does not have: INV-FORGED/i);

    expect(server.debitNotes).toHaveLength(0);
  });

  it("shows the store's duplicate refusal instead of keeping a second copy", async () => {
    await customerDebitNoteService.createDebitNote(input());

    await expect(customerDebitNoteService.createDebitNote(input())).rejects.toThrow(
      /already registered for this customer/i
    );

    const second = await customerDebitNoteService.createDebitNote(input({ debit_note_number: "DN-MED-002" }));
    expect(second.success).toBe(true);
    expect((await customerDebitNoteService.getDebitNotes()).map((n) => n.debit_note_number).sort()).toEqual([
      "DN-MED-001",
      "DN-MED-002",
    ]);
  });

  it("sends an edit to the store and keeps the audit trail it appends", async () => {
    const created = await customerDebitNoteService.createDebitNote(input({ customer_dn_amount: 327 }));

    const updated = await customerDebitNoteService.updateDebitNote(created.debitNoteId, {
      customer_dn_amount: 300,
      notes: "Customer agreed to our batch rate",
    });

    const puts = server.sent("PUT", "/api/customer-debit-notes");
    expect(puts).toHaveLength(1);
    expect(puts[0].path).toBe(`/api/customer-debit-notes/${created.debitNoteId}`);
    expect(puts[0].body!.id).toBe("700");
    expect(puts[0].body!.customer_dn_amount).toBe(300);

    // The note has no allocations, so our side stays nil and the whole amount is variance.
    expect(updated.our_calculated_amount).toBe(0);
    expect(updated.variance).toBe(300);
    expect(updated.audit_log.map((a) => a.action)).toEqual(["DEBIT_NOTE_RECEIVED", "DEBIT_NOTE_UPDATED"]);

    const book = await customerDebitNoteService.getDebitNoteById(created.debitNoteId);
    expect(book?.customer_dn_amount).toBe(300);
    expect(book?.notes).toBe("Customer agreed to our batch rate");
  });

  it("sends the verdicts for approval and lets the store stamp the approval", async () => {
    const created = await customerDebitNoteService.createDebitNote(
      await allocatedInput({ debit_note_number: "DN-MED-APPROVE" })
    );

    const book = await customerDebitNoteService.getDebitNoteById(created.debitNoteId);
    const approved = await customerDebitNoteService.approveDebitNote(created.debitNoteId, {
      lineDecisions: [{ lineId: book!.lines[0].id, status: "approved", varianceAction: "use_ours", reason: "Verified batch rate" }],
      notes: "Verified against INV-101 and INV-118",
    });

    const put = server.sent("PUT", "/api/customer-debit-notes").at(-1)!;
    expect(put.body!.status).toBe("approved");
    expect(put.body!.approval_notes).toBe("Verified against INV-101 and INV-118");
    expect(put.body!.lines[0].line_status).toBe("approved");
    expect(put.body!.lines[0].allocations.every((a: any) => a.status === "approved")).toBe(true);

    // The person and the moment are the store's stamp, not the till's guess.
    expect(approved.status).toBe("approved");
    expect(approved.approved_by).toBe("Counter");
    expect(server.findNote(created.debitNoteId)?.audit_log.at(-1).action).toBe("STATUS_APPROVED");
  });

  it("refuses to edit a note the store has already issued", async () => {
    const created = await customerDebitNoteService.createDebitNote(
      input({ debit_note_number: "DN-MED-LOCK" })
    );

    // Another till issued the credit notes while this screen still had the note open.
    server.debitNotes[0].status = "credit_note_issued";

    await expect(
      customerDebitNoteService.updateDebitNote(created.debitNoteId, { customer_dn_amount: 999 })
    ).rejects.toThrow(/Cannot modify debit note with status "credit_note_issued"/);

    // The screen re-reads the register before it edits, so the store's lock stops it before any write.
    expect(server.sent("PUT", "/api/customer-debit-notes")).toHaveLength(0);
    const book = await customerDebitNoteService.getDebitNoteById(created.debitNoteId);
    expect(book?.customer_dn_amount).toBe(500);
    expect(book?.status).toBe("credit_note_issued");
  });

  it("files one credit note per original invoice and records them on the register", async () => {
    const created = await customerDebitNoteService.createDebitNote(
      await allocatedInput({ debit_note_number: "DN-MED-ISSUE", credit_note_option: "B" })
    );
    await customerDebitNoteService.approveDebitNote(created.debitNoteId, {});

    const res = await customerDebitNoteService.issueCreditNotes(created.debitNoteId, { creditNoteOption: "B" });

    // A credit note on the store reverses one bill, so two invoices mean two filings.
    const filings = server.sent("POST", "/api/returns/sales");
    expect(filings).toHaveLength(2);
    expect(filings.map((call) => call.body!.original_invoice_number)).toEqual(["INV-101", "INV-118"]);
    expect(String(filings[0].body!.external_id)).toMatch(/^sr_/);
    expect(filings[0].body!.refund_mode).toBe("Credit Adjust");
    expect(filings[0].body!.items[0]).toMatchObject({
      product_id: "prod_dolo_cdn",
      batch_no: "DL2601",
      qty: 6,
      unit_price: 30,
      gst_percent: 12,
      stock_action: "restock",
    });

    expect(res.creditNotes).toHaveLength(2);
    expect(res.creditNotes.every((cn) => /^SR\/2627\/\d{4}$/.test(cn.credit_note_number))).toBe(true);
    expect(res.creditNotes[0].original_invoice_numbers).toEqual(["INV-101"]);
    // The money is the store's re-pricing of the bill, not what the note asked for.
    expect(res.creditNotes[0].grand_total).toBe(201.6);
    expect(res.creditNotes[1].grand_total).toBe(125.44);
    expect(res.creditNotes[0].lines[0].batch_no).toBe("DL2601");
    expect(res.totalCreditAmount).toBe(327.04);

    // The register records the notes it issued, under the store's own status write.
    const finalPut = server.sent("PUT", "/api/customer-debit-notes").at(-1)!;
    expect(finalPut.body!.status).toBe("credit_note_issued");
    expect(finalPut.body!.credit_notes_issued).toHaveLength(2);
    expect(server.findNote(created.debitNoteId)?.audit_log.at(-1).action).toBe("CREDIT_NOTES_ISSUED");

    // The notes are the store's rows, read back through the returns door.
    const listed = await customerDebitNoteService.getCreditNotes({ customerId: "41" });
    expect(listed.map((cn) => cn.credit_note_number).sort()).toEqual(
      server.bills.filter((bill) => bill.module_key === "credit_note").map((bill) => bill.invoice_number).sort()
    );
  });

  it("files per invoice even when the option asks for one consolidated note", async () => {
    const created = await customerDebitNoteService.createDebitNote(
      await allocatedInput({ debit_note_number: "DN-MED-CONSO", credit_note_option: "A" })
    );
    await customerDebitNoteService.approveDebitNote(created.debitNoteId, {});

    const res = await customerDebitNoteService.issueCreditNotes(created.debitNoteId, { creditNoteOption: "A" });

    expect(server.sent("POST", "/api/returns/sales")).toHaveLength(2);
    expect(res.creditNotes).toHaveLength(2);
    // The set still hangs off one debit note, which is what option A was for.
    expect(res.creditNotes.every((cn) => cn.source_debit_note_number === "DN-MED-CONSO")).toBe(true);
  });

  it("sends a discarded line to the store as a stock action", async () => {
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

    const filing = server.sent("POST", "/api/returns/sales")[0];
    expect(filing.body!.items[0].stock_action).toBe("damaged_discard");

    // The shelf decision lives on the store's line, which is what the screen reads back.
    const note = server.bills.find((bill) => bill.module_key === "credit_note")!;
    expect(note.items[0].stock_action).toBe("damaged_discard");
    const cn = await customerDebitNoteService.getCreditNoteById(String(note.external_id));
    expect(cn?.lines[0].condition).toBe("damaged");
  });

  it("voids an issued note through the store", async () => {
    const created = await customerDebitNoteService.createDebitNote(
      await allocatedInput({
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
    const creditNote = issued.creditNotes[0];

    const before = server.calls.length;
    await customerDebitNoteService.cancelCreditNote(creditNote.id, "Wrong batch returned");

    // The void asks the store which note this key is, then cancels it by the store's own row.
    const voidCalls = server.calls.slice(before);
    const noteRow = server.bills.find((bill) => String(bill.external_id) === creditNote.id)!;
    expect(voidCalls.some((call) => call.path === `/api/invoices/${creditNote.id}` && call.method === "GET")).toBe(true);
    const cancelCall = voidCalls.find((call) => call.path === `/api/invoices/${noteRow.id}/cancel`)!;
    expect(cancelCall.method).toBe("POST");
    expect(cancelCall.body).toMatchObject({ reason: "Wrong batch returned" });

    expect(server.find(noteRow.id)?.status).toBe("cancelled");
    const readBack = await customerDebitNoteService.getCreditNoteById(creditNote.id);
    expect(readBack).toMatchObject({ status: "cancelled", cancellation_reason: "Wrong batch returned" });

    // The register stays as the store left it: voiding a note does not re-open the complaint.
    expect((await customerDebitNoteService.getDebitNoteById(created.debitNoteId))?.status).toBe(
      "credit_note_issued"
    );
  });

  it("settles the note on the store", async () => {
    const created = await customerDebitNoteService.createDebitNote(
      await allocatedInput({ debit_note_number: "DN-MED-SETTLE" })
    );
    await customerDebitNoteService.approveDebitNote(created.debitNoteId, {});
    await customerDebitNoteService.issueCreditNotes(created.debitNoteId);

    const settled = await customerDebitNoteService.settleDebitNote(created.debitNoteId, {
      settlement_type: "credit_adjust",
      adjustments: [{ invoice_id: "101", invoice_number: "INV-101", adjusted_amount: 202 }],
      total_settled: 202,
      settled_at: Date.now(),
    });

    const lastPut = server.sent("PUT", "/api/customer-debit-notes").at(-1)!;
    expect(lastPut.body!.status).toBe("settled");
    expect(lastPut.body!.settlement.settlement_type).toBe("credit_adjust");
    expect(settled.status).toBe("settled");
    expect(server.findNote(created.debitNoteId)?.audit_log.at(-1).action).toBe("DEBIT_NOTE_SETTLED");
  });

  it("lists the register from the store, including a note another counter registered", async () => {
    server = openStore({
      debitNotes: [
        debitNoteRow({
          id: "690",
          debit_note_number: "DN-OTHER-1",
          customer_id: "41",
          customer_name: PARTY.name,
          customer_dn_amount: 400,
          our_calculated_amount: 400,
          variance: 0,
          created_at: Date.now() - 86_400_000,
        }),
      ],
    });
    await customerDebitNoteService.createDebitNote(input({ debit_note_number: "DN-MED-LIST" }));

    const rows = await customerDebitNoteService.getDebitNotes();
    expect(server.sent("GET", "/api/customer-debit-notes")).toHaveLength(1);
    // A note registered at another counter is visible here now; the till kept no book of its own.
    expect(rows.map((r) => r.debit_note_number)).toEqual(["DN-MED-LIST", "DN-OTHER-1"]);
  });

  it("narrows the register with the store's own filters", async () => {
    server = openStore({
      debitNotes: [
        debitNoteRow({ id: "690", debit_note_number: "DN-OTHER-1", customer_name: "Coastal Traders", created_at: Date.now() - 86_400_000 }),
      ],
    });

    const mine = await customerDebitNoteService.getDebitNotes({ customerId: "41" });
    expect(mine).toHaveLength(0);
    expect(String(server.sent("GET", "/api/customer-debit-notes").at(-1)!.query.customer_id)).toBe("41");

    const byNumber = await customerDebitNoteService.getDebitNotes({ searchQuery: "COASTAL" });
    expect(byNumber.map((n) => n.debit_note_number)).toEqual(["DN-OTHER-1"]);
  });

  it("builds the variance report from the register the store holds", async () => {
    await customerDebitNoteService.createDebitNote(
      input({ debit_note_number: "DN-MED-REP", customer_dn_amount: 1000 })
    );

    const report = await customerDebitNoteService.getDebitNotesReport();
    expect(report.entries).toHaveLength(1);
    expect(report.entries[0].debit_note_number).toBe("DN-MED-REP");
    expect(report.totals.total_dn_amount).toBe(1000);
    expect(report.totals.pending_count).toBe(1);
  });

  it("refuses an incomplete note before it reaches the store", async () => {
    await expect(customerDebitNoteService.createDebitNote(input({ debit_note_number: "  " }))).rejects.toThrow(
      /Number is required/
    );
    await expect(customerDebitNoteService.createDebitNote(input({ customer_id: "" }))).rejects.toThrow(/Customer is required/);
    await expect(customerDebitNoteService.createDebitNote(input({ lines: [] }))).rejects.toThrow(/product line is required/);

    expect(server.calls).toHaveLength(0);
  });

  it("holds no debit note book on the device", () => {
    const source = readFileSync(join(process.cwd(), "src/lib/billing/customerDebitNoteService.ts"), "utf8");
    expect(source).not.toContain("sqliteStorage");
    expect(source).not.toContain("sync_queue");
    expect(source).not.toContain("onlineTransactionService");
  });
});

describe("the party's bills come off the store's book", () => {
  let server: BillServer;

  beforeEach(() => {
    memoryCache.clear();
    server = openStore();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("asks the store for the party's bills with their lines", async () => {
    const candidates = await customerDebitNoteService.findReturnableCandidates(
      "cust_medicare_b2b",
      "prod_dolo_cdn"
    );

    // One ask for the party's bills, and the lines ride with them: the till reads no invoice table.
    const billsAsk = server.sent("GET", "/api/invoices").filter((call) => call.query.module === "invoices");
    expect(billsAsk).toHaveLength(1);
    expect(billsAsk[0].query.customer_id).toBe("cust_medicare_b2b");
    // The register answers its newest bills first; the FIFO pass is what orders an allocation.
    expect(candidates.map((c) => [c.invoice_number, c.batch_no, c.sold_qty, c.unit_price])).toEqual([
      ["INV-118", "DL2602", 10, 28],
      ["INV-101", "DL2601", 6, 30],
    ]);
    expect(candidates[0].place_of_supply).toBe("32-Kerala");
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

  it("matches loose tablets, and prices them as their share of a strip", async () => {
    server.add(
      billRow({
        id: 400,
        external_id: "inv_loose",
        invoice_number: "INV-150",
        invoice_date: "2026-06-20",
        customer_id: PARTY.id,
        customer_name: PARTY.name,
        grand_total: 70,
        items: [
          billLine({
            id: 940,
            product_id: "prod_loose",
            batch_no: "LS01",
            qty: 2,
            loose_qty: 5,
            units_per_pack: 15,
            unit_price: 30,
            gst_percent: 12,
            taxable_amount: 62.5,
            cgst_amount: 3.75,
            sgst_amount: 3.75,
            total_amount: 70,
          }),
        ],
      }),
    );
    const match = (packs: number, loose: number) =>
      customerDebitNoteService.autoSuggestAllocationsForLine("cust_medicare_b2b", "prod_loose", "LS01", packs, loose);

    const [all] = await match(2, 5);
    expect([all.return_qty, all.return_loose_qty, all.total_amount, all.is_tax_inclusive]).toEqual([2, 5, 70, true]);

    // Loose tablets alone come out of the strips and the odd ones together.
    const [some] = await match(0, 20);
    expect([some.return_qty, some.return_loose_qty, some.total_amount]).toEqual([1, 5, 40]);

    const repriced = customerDebitNoteService.repriceAllocation(all, 0, 3);
    expect([repriced.return_qty, repriced.return_loose_qty, repriced.total_amount]).toEqual([0, 3, 6]);
    // No more than the bill line still has.
    const capped = customerDebitNoteService.repriceAllocation(all, 9, 9);
    expect([capped.return_qty, capped.return_loose_qty]).toEqual([2, 5]);

    const line = customerDebitNoteService.processLineTotals(
      {
        product_id: "prod_loose",
        product_name: "Loose",
        customer_qty: 0,
        customer_loose_qty: 3,
        units_per_pack: 15,
        customer_unit_price: 30,
        customer_gst_percent: 12,
        allocations: [repriced],
      },
      0,
    );
    // The store's rates include GST, so it is not added to the customer's side again.
    expect([line.allocation_status, line.customer_line_total, line.our_line_total]).toEqual(["full", 6, 6]);
  });

  it("counts what the store already gave back, whoever raised it", async () => {
    // A note filed at another counter is invisible to this till and plain visible to the store.
    server.add(
      billRow({
        id: 300,
        external_id: "sr_other_counter",
        module_key: "credit_note",
        invoice_number: "SR/2627/0007",
        invoice_date: "2026-07-02",
        customer_id: PARTY.id,
        customer_name: PARTY.name,
        grand_total: -67.2,
        original_invoice_number: "INV-101",
        items: [
          billLine({
            id: 930,
            product_id: "prod_dolo_cdn",
            batch_no: "DL2601",
            qty: 2,
            units_per_pack: 1,
            unit_price: 30,
            gst_percent: 12,
            taxable_amount: 60,
            cgst_amount: 3.6,
            sgst_amount: 3.6,
            total_amount: 67.2,
          }),
        ],
      })
    );

    const candidates = await customerDebitNoteService.findReturnableCandidates(
      "cust_medicare_b2b",
      "prod_dolo_cdn",
      "DL2601"
    );
    // The candidates are the product's lines across the party's bills; the batch narrows the pick.
    const givenBack = candidates.find((c) => c.batch_no === "DL2601");
    expect(givenBack).toMatchObject({ sold_qty: 6, already_returned_qty: 2, remaining_returnable_qty: 4 });

    const across = await customerDebitNoteService.autoSuggestAllocationsForLine(
      "cust_medicare_b2b",
      "prod_dolo_cdn",
      undefined,
      6
    );
    expect(across.map((a) => [a.invoice_number, a.return_qty])).toEqual([
      ["INV-101", 4],
      ["INV-118", 2],
    ]);

    // The count is the store's own list of notes against the bill, not a till-side tally.
    expect(await customerDebitNoteService.getAlreadyReturnedQtyForInvoiceLine("INV-101", "prod_dolo_cdn", "DL2601")).toBe(2);
    expect(server.sent("GET", "/api/invoices").some((call) => call.query.module === "credit_notes")).toBe(true);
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
