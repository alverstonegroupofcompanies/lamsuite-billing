import { vi } from "vitest";
import { stateCodeOf, stateLabel } from "../lib/gst/stateCodes";

/**
 * T3.3 — the store's bill doors a billing test talks to.
 *
 * A bills/POS suite used to set the world up by writing invoice rows into the device database and
 * then read them back. Once the store owns the bill (ONL-002) the test has to answer the same way,
 * so this is a fake of `/api/invoices*`, `/api/customer-debit-notes*`, `/api/payments/customer` and
 * `/api/writes/*` that behaves like `InvoiceController` + `CustomerDebitNoteController` +
 * `AdminTransactionController`: the index's filters, the store's own re-pricing of a revision, the
 * void that keeps the number, a trail filed by the server, a debit note register that re-prices the
 * allocations it is sent, and receipts applied to a party account.
 *
 * Every call is recorded, because what a billing test usually has to prove is not that a figure
 * appeared but that the till *asked the store* for it — and that a write carried an idempotency key.
 */

export type BillRow = Record<string, any>;

export interface RecordedCall {
  method: string;
  path: string;
  query: Record<string, string>;
  body: BillRow | null;
  idempotencyKey: string | null;
}

export interface BillServerOptions {
  bills?: BillRow[];
  /** What the store files instead of the posted figures (its own re-pricing). */
  revise?: (body: BillRow, bill: BillRow) => BillRow;
  /** What the store files for a void; the default refunds the tenders and zeroes the money. */
  cancel?: (body: BillRow, bill: BillRow) => BillRow;
  /** The approval row the store redeems a grant token into. */
  approver?: { id?: string; name?: string; mode?: string };
  /** A door the store refuses, answered with its own status and body. */
  refuse?: { method?: string; path: string | RegExp; status?: number; body?: BillRow }[];
  /** What `GET /api/writes/{key}` says about a write the till never saw answered. */
  writeStatus?: { status: string; reason?: string; document?: BillRow };
  /** A bill another counter holds the store's edit lock on: the bill's ref → that counter's code. */
  locks?: Record<string, string>;
  /** Notes already on the customer debit note register — including one another counter registered. */
  debitNotes?: BillRow[];
  /**
   * How the store's party book names a buyer. `CustomerDebitNoteController` answers a note with the
   * party row it holds, so the till's text for the name, the GSTIN and the state never survives.
   */
  party?: (customerId: string) => BillRow | null;
  /**
   * The store's own GST state — the last resort for a buyer who names none (TAX-03). The server reads
   * it off its `stores` row, so a test for a Karnataka store sets it there.
   */
  storeState?: string;
  /**
   * How doors this fake does not own answer. A DOM test needs the page's other reads — masters,
   * settings — to keep working without pretending this file knows them; a unit test leaves it out so
   * a module that writes somewhere unexpected fails loudly.
   */
  otherwise?: (input: RequestInfo | URL, init: RequestInit) => Response | Promise<Response>;
}

export interface BillServer {
  fetch: ReturnType<typeof vi.fn>;
  calls: RecordedCall[];
  bills: BillRow[];
  /** The register as the store holds it, newest first — a test can move a note's state on it. */
  debitNotes: BillRow[];
  /** The store's row for a bill, as it now stands — for a test that wants the filed figures. */
  find(ref: string | number): BillRow | undefined;
  /** The store's row for a debit note, by its id, its number, or the key the till filed it under. */
  findNote(ref: string | number): BillRow | undefined;
  /** The writes the till sent, so a test can assert one door, one key, and what it carried. */
  sent(method: string, pathLike?: string | RegExp): RecordedCall[];
  add(bill: BillRow): void;
  install(): ReturnType<typeof vi.fn>;
  restore(): void;
}

const COUNTER_CODE = "C01";
/** `CustomerDebitNoteController::actor` for a till that signs in as its counter, not as a person. */
const COUNTER_ACTOR = "Counter";
/** `CustomerDebitNoteController::LOCKED_STATUSES`. */
const NOTE_LOCKED_STATUSES = ["credit_note_issued", "settled", "cancelled"];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function money(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function sameDay(value: unknown, day: string): boolean {
  return String(value ?? "").slice(0, 10) === day;
}

/** `InvoiceController::index` searches the number, the bill a note credits, the party, and the goods lines — never a date. */
function matchesSearch(bill: BillRow, term: string): boolean {
  const needle = term.toLowerCase();
  const text = (value: unknown) => String(value ?? "").toLowerCase().includes(needle);
  if (
    text(bill.invoice_number) ||
    text(bill.original_invoice_number) ||
    text(bill.customer_name) ||
    text(bill.customer_phone) ||
    text(bill.patient_name) ||
    text(bill.doctor_name)
  ) {
    return true;
  }

  return (Array.isArray(bill.items) ? bill.items : []).some((item: BillRow) => text(item?.product_name) || text(item?.batch_no));
}

function paymentModes(bill: BillRow): string[] {
  const tenders = Array.isArray(bill.payments) ? bill.payments : [];

  return [bill.payment_mode, ...tenders.map((t: BillRow) => t?.payment_mode ?? t?.mode)]
    .filter((mode) => Boolean(mode))
    .map((mode) => String(mode).toLowerCase());
}

function isNote(bill: BillRow): boolean {
  const key = String(bill.module_key ?? "");
  return key === "credit_note" || key === "sales_return" || money(bill.grand_total) < 0;
}

function nextId(rows: BillRow[]): number {
  return rows.reduce((high, row) => Math.max(high, money(row.id)), 0) + 1;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** A goods line's quantity in base units, the way the store counts what came back. */
function baseUnits(line: BillRow): number {
  return money(line.qty) * Math.max(1, Math.round(money(line.units_per_pack, 1) || 1)) + money(line.loose_qty);
}

/** The trail line the store files for a change, in the shape `editTrail()` answers with. */
function trailEntry(fields: Record<string, unknown>): BillRow {
  return {
    at: new Date().toISOString(),
    counter_code: COUNTER_CODE,
    approval_id: null,
    approval_mode: null,
    ...fields,
  };
}

export function billServer(options: BillServerOptions = {}): BillServer {
  const bills: BillRow[] = (options.bills ?? []).map((bill) => ({ history: [], ...bill }));
  const calls: RecordedCall[] = [];
  const approver = { id: "appr_1", name: "Floor Manager", mode: "manager", ...(options.approver ?? {}) };
  let receiptSeq = 900;
  let noteSeq = 7;

  const find = (ref: string | number): BillRow | undefined => {
    const key = String(ref);
    return bills.find(
      (bill) => String(bill.id) === key || String(bill.external_id ?? "") === key || String(bill.invoice_number ?? "") === key,
    );
  };

  const store = (bill: BillRow, next: BillRow): BillRow => {
    const stored = { ...bill, ...next };
    const index = bills.indexOf(bill);
    if (index >= 0) bills[index] = stored;
    else bills.push(stored);
    return stored;
  };

  // `invoices.locked_by_counter_id`, keyed by the store's own row id: which counter holds the edit
  // lock on a bill right now.
  const locks = new Map<string, string>(
    Object.entries(options.locks ?? {}).map(([ref, holder]) => [String(find(ref)?.id ?? ref), holder])
  );

  // `customer_debit_notes`: the buyer's note, priced by the store. Flat, the way `toRecord()` answers.
  const debitNotes: BillRow[] = (options.debitNotes ?? []).map((note) => ({ ...note }));
  const findNote = (ref: string | number): BillRow | undefined => {
    const key = String(ref);
    return debitNotes.find(
      (note) => String(note.id) === key || String(note.external_id ?? "") === key || String(note.debit_note_number ?? "") === key,
    );
  };

  /**
   * `CustomerDebitNoteController::compute`. The customer's line is arithmetic; our side is the sum of
   * the allocations the till matched — so a note cannot file a verdict the store did not price, and an
   * allocation naming a bill outside this store's book is refused.
   */
  const priceNote = (posted: BillRow[]) => {
    const numbers: string[] = [];
    for (const line of posted) {
      for (const alloc of Array.isArray(line?.allocations) ? (line.allocations as BillRow[]) : []) {
        const number = String(alloc?.invoice_number ?? "").trim();
        if (number !== "" && !numbers.includes(number)) numbers.push(number);
      }
    }
    const missing = numbers.filter((number) => !bills.some((bill) => String(bill.invoice_number ?? "") === number));

    let ourTotal = 0;
    const lines = posted.map((line, index) => {
      const qty = money(line.customer_qty);
      const price = money(line.customer_unit_price);
      const gst = money(line.customer_gst_percent);
      const taxable = round2(qty * price);
      const customerLineTotal = round2(taxable + round2((taxable * gst) / 100));
      const allocations = (Array.isArray(line.allocations) ? (line.allocations as BillRow[]) : []).map((alloc, at) => ({
        ...alloc,
        id: String(alloc.id ?? `alloc_${index}_${at}`),
        return_qty: round2(money(alloc.return_qty)),
        sold_qty: round2(money(alloc.sold_qty)),
        already_returned_qty: round2(money(alloc.already_returned_qty)),
        remaining_returnable_qty: round2(money(alloc.remaining_returnable_qty)),
        total_amount: round2(money(alloc.total_amount)),
        status: alloc.status ?? "pending",
        condition: alloc.condition ?? "restock",
        reason: alloc.reason ?? "customer_return",
      }));
      const allocatedQty = round2(allocations.reduce((sum, alloc) => sum + money(alloc.return_qty), 0));
      const ourLineTotal = round2(allocations.reduce((sum, alloc) => sum + money(alloc.total_amount), 0));
      ourTotal = round2(ourTotal + ourLineTotal);

      return {
        ...line,
        id: String(line.id ?? `dnl_${index + 1}`),
        line_no: index + 1,
        customer_qty: qty,
        customer_unit_price: price,
        customer_gst_percent: gst,
        customer_line_total: customerLineTotal,
        allocations,
        allocated_qty: allocatedQty,
        allocation_status:
          allocations.length === 0
            ? "unmatched"
            : Math.abs(allocatedQty - qty) < 0.005
              ? "full"
              : allocatedQty > qty
                ? "over"
                : allocatedQty > 0
                  ? "partial"
                  : "unallocated",
        our_line_total: ourLineTotal,
        line_variance: round2(customerLineTotal - ourLineTotal),
        line_status: line.line_status ?? "pending",
      };
    });

    return { lines, ourTotal, missing };
  };

  /** A note number the store already holds for a live note, which is what the register refuses. */
  const duplicateNote = (number: string) =>
    debitNotes.find((note) => String(note.debit_note_number ?? "").trim() === number && String(note.status) !== "cancelled");

  /** The unknown-bill refusal, in the shape Laravel answers a field validation with. */
  const unknownBillRefusal = (missing: string[]) =>
    json(
      {
        message: "The given data was invalid.",
        errors: { lines: [`The note names an invoice this store does not have: ${missing.join(", ")}.`] },
      },
      422
    );

  // The register's row id is an integer column, so a note answers with a number — the till's own key
  // is what travels as `external_id`.
  const nextNoteId = () => Math.max(700, debitNotes.reduce((high, note) => Math.max(high, money(note.id)), 0) + 1);

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    const parsed = new URL(url, "http://localhost");
    const path = parsed.pathname;
    const method = String(init.method ?? "GET").toUpperCase();
    const query = Object.fromEntries(parsed.searchParams.entries());
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as BillRow) : null;
    calls.push({
      method,
      path,
      query,
      body,
      idempotencyKey: (init.headers as Record<string, string> | undefined)?.["X-Idempotency-Key"] ?? null,
    });

    for (const wall of options.refuse ?? []) {
      const pathMatches = typeof wall.path === "string" ? path === wall.path : wall.path.test(path);
      if ((!wall.method || wall.method.toUpperCase() === method) && pathMatches) {
        return json(wall.body ?? { message: "Refused" }, wall.status ?? 422);
      }
    }

    // GET /api/invoices — the register. The store is the counter's token, so nothing filters by it.
    if (path === "/api/invoices" && method === "GET") {
      let rows = [...bills];
      if (query.start_date) rows = rows.filter((bill) => sameDay(bill.invoice_date, query.start_date.slice(0, 10)) || String(bill.invoice_date ?? "") > query.start_date.slice(0, 10));
      if (query.end_date) rows = rows.filter((bill) => sameDay(bill.invoice_date, query.end_date.slice(0, 10)) || String(bill.invoice_date ?? "") < query.end_date.slice(0, 10));
      if (query.status && query.status.toLowerCase() !== "all") {
        rows = rows.filter((bill) => String(bill.status ?? "issued").toLowerCase() === query.status.toLowerCase());
      }
      if (query.payment_mode && query.payment_mode.toLowerCase() !== "all") {
        rows = rows.filter((bill) => paymentModes(bill).includes(query.payment_mode.toLowerCase()));
      }
      if (query.counter_code && query.counter_code.toLowerCase() !== "all") {
        rows = rows.filter((bill) => String(bill.counter_code ?? "") === query.counter_code);
      }
      if (query.module === "credit_notes") rows = rows.filter(isNote);
      else if (query.module === "invoices") rows = rows.filter((bill) => !isNote(bill));
      // T3.3: the party's own bills — what a debit note is allocated against and what the ledger lists.
      // `InvoiceController::partyFilter` resolves the key the till holds into the store's party id.
      if (query.customer_id && query.customer_id.toLowerCase() !== "all") {
        const wanted = /^\d+$/.test(query.customer_id)
          ? query.customer_id
          : String(options.party?.(query.customer_id)?.id ?? "");
        rows = rows.filter((bill) => wanted !== "" && String(bill.customer_id ?? "") === wanted);
      }
      if (query.search) rows = rows.filter((bill) => matchesSearch(bill, query.search));
      if (query.updated_since) {
        const since = new Date(query.updated_since).getTime();
        if (Number.isFinite(since)) rows = rows.filter((bill) => new Date(String(bill.updated_at ?? 0)).getTime() >= since);
      }

      rows.sort((a, b) => money(b.id) - money(a.id));
      const perPage = Math.min(500, Math.max(1, Number(query.per_page ?? 20) || 20));
      const page = Math.max(1, Number(query.page ?? 1) || 1);
      const lastPage = Math.max(1, Math.ceil(rows.length / perPage));

      return json({
        data: rows.slice((page - 1) * perPage, page * perPage),
        total: rows.length,
        per_page: perPage,
        current_page: page,
        last_page: lastPage,
        total_store_invoices: bills.length,
      });
    }

    if (path === "/api/payments/customer" && method === "POST") {
      const amount = money(body?.amount);
      const customerId = money(body?.customer_id);
      const picks = Array.isArray(body?.allocations) ? (body.allocations as BillRow[]) : [];
      const targets = picks
        .map((pick) => ({ pick, bill: find(pick?.invoice_id) }))
        .filter((entry): entry is { pick: BillRow; bill: BillRow } => Boolean(entry.bill));

      // Whether the party exists is the store's party book; what this door can say is that a
      // receipt needs an account, and that the bills it is applied to belong to it.
      if (!customerId) {
        return json({ message: "A receipt has to be filed against a customer account." }, 422);
      }
      if (targets.length === 0) {
        return json({ message: "The bill this receipt is applied to is not on the store's book." }, 422);
      }
      const foreign = targets.find((entry) => money(entry.bill.customer_id) !== customerId);
      if (foreign) {
        return json({ message: "This bill belongs to another customer." }, 422);
      }

      const allocations = targets.map((entry) => {
        const applied = money(entry.pick.amount, amount);
        const paid = money(entry.bill.paid_amount) + applied;
        const total = money(entry.bill.grand_total);
        store(entry.bill, {
          paid_amount: paid,
          payment_status: paid + 0.01 >= total ? "paid" : "partially_paid",
          payments: [
            ...(Array.isArray(entry.bill.payments) ? entry.bill.payments : []),
            {
              id: nextId(Array.isArray(entry.bill.payments) ? entry.bill.payments : []),
              invoice_id: entry.bill.id,
              payment_mode: body?.payment_mode ?? entry.bill.payment_mode ?? "Cash",
              amount: applied,
              status: "received",
              reference_no: body?.reference_no ?? null,
              notes: body?.notes ?? null,
            },
          ],
        });
        entry.bill = find(entry.bill.id) ?? entry.bill;

        return {
          id: entry.bill.id,
          document_type: "invoice",
          document_id: entry.bill.id,
          document_number: entry.bill.invoice_number,
          amount: applied,
        };
      });

      const unallocated = Math.round((amount - allocations.reduce((sum, a) => sum + a.amount, 0)) * 100) / 100;
      receiptSeq += 1;

      return json(
        {
          success: true,
          id: receiptSeq,
          document_number: `RCPT-${String(receiptSeq).padStart(4, "0")}`,
          customer_id: customerId,
          amount,
          payment_mode: body?.payment_mode ?? "Cash",
          allocations,
          unallocated_amount: unallocated,
          new_balance: unallocated,
        },
        201
      );
    }

    // POST /api/returns/sales — `AdminTransactionController::storeSalesReturn`. The store prices the
    // reversal off the bill it credits (never off what the till typed), draws the note's number from
    // its own series (DOC-001) and files the income ledgers back negative.
    if (path === "/api/returns/sales" && method === "POST") {
      const externalId = String(body?.external_id ?? "");
      const replay = bills.find((bill) => externalId !== "" && String(bill.external_id ?? "") === externalId);
      if (replay) {
        return json({
          success: true,
          replayed: true,
          credit_note_number: replay.invoice_number,
          return_id: replay.id,
          refund_amount: money(replay.grand_total),
          invoice: replay,
        });
      }

      if (!body?.original_invoice_id && !body?.original_invoice_number) {
        return json({ success: false, error: "ORIGINAL_INVOICE_REQUIRED", message: "Select the original invoice before recording a return." }, 422);
      }
      const original = find(body.original_invoice_id ?? "") ?? find(body.original_invoice_number ?? "");
      if (!original) {
        return json({ success: false, error: "ORIGINAL_INVOICE_NOT_FOUND", message: "The original invoice could not be found in this store." }, 404);
      }
      if (String(original.status) === "cancelled" || original.module_key === "quotation" || isNote(original)) {
        return json({ success: false, error: "ORIGINAL_INVOICE_NOT_RETURNABLE", message: "Returns can only be created against an issued sales invoice." }, 422);
      }

      const soldLines = Array.isArray(original.items) ? (original.items as BillRow[]) : [];
      const givenBack = new Map<string, number>();
      const keyOf = (productId: unknown, batchNo: unknown) => `${productId}_${batchNo ?? ""}`;
      for (const note of bills.filter((bill) => isNote(bill) && String(bill.original_invoice_number ?? "") === String(original.invoice_number) && String(bill.status) !== "cancelled")) {
        for (const line of Array.isArray(note.items) ? (note.items as BillRow[]) : []) {
          const key = keyOf(line.product_id, line.batch_no);
          givenBack.set(key, (givenBack.get(key) ?? 0) + baseUnits(line));
        }
      }

      const lines: BillRow[] = [];
      let taxable = 0;
      let discount = 0;
      let tax = 0;
      for (const [index, item] of (Array.isArray(body.items) ? (body.items as BillRow[]) : []).entries()) {
        const lineNumber = index + 1;
        const sold =
          soldLines.find((row) => String(row.product_id) === String(item.product_id) && (item.batch_no ?? row.batch_no) === row.batch_no) ??
          soldLines.find((row) => String(row.product_id) === String(item.product_id));
        if (!sold) {
          return json({ success: false, error: "LINE_NOT_ON_INVOICE", message: `Line ${lineNumber}: '${item.product_name}' was not sold on this invoice.`, line: lineNumber }, 422);
        }
        const units = baseUnits(item);
        if (units <= 0) {
          return json({ success: false, error: "RETURN_QTY_REQUIRED", message: `Line ${lineNumber}: enter a return quantity greater than zero.`, line: lineNumber }, 422);
        }
        const soldBase = baseUnits(sold);
        const key = keyOf(sold.product_id, item.batch_no ?? sold.batch_no);
        const remaining = soldBase - (givenBack.get(key) ?? 0);
        if (units > remaining) {
          return json({
            success: false,
            error: "RETURN_QTY_EXCEEDS",
            message: `Line ${lineNumber}: cannot return ${units} units of ${item.product_name}. Only ${remaining} remain returnable.`,
            line: lineNumber,
            remaining,
          }, 422);
        }
        givenBack.set(key, (givenBack.get(key) ?? 0) + units);

        // A note credits the share of the line the customer was really charged for, pro-rata.
        const share = soldBase > 0 ? units / soldBase : 0;
        const row = {
          id: 9100 + lines.length,
          product_id: sold.product_id,
          product_name: sold.product_name ?? item.product_name,
          hsn_code: sold.hsn_code ?? item.hsn_code ?? null,
          batch_no: item.batch_no ?? sold.batch_no,
          expiry_date: item.expiry_date ?? sold.expiry_date,
          qty: money(item.qty),
          loose_qty: money(item.loose_qty),
          units_per_pack: Math.max(1, Math.round(money(item.units_per_pack, 1) || 1)),
          unit_price: money(sold.unit_price),
          gst_percent: money(sold.gst_percent),
          discount_percent: money(sold.discount_percent),
          discount_amount: round2(money(sold.discount_amount) * share),
          taxable_amount: round2(money(sold.taxable_amount, money(sold.total_amount)) * share),
          cgst_amount: round2(money(sold.cgst_amount) * share),
          sgst_amount: round2(money(sold.sgst_amount) * share),
          igst_amount: round2(money(sold.igst_amount) * share),
          total_amount: round2(money(sold.total_amount) * share),
          stock_action: item.stock_action ?? "restock",
          reason: item.reason ?? null,
        };
        lines.push(row);
        taxable += row.taxable_amount;
        discount += row.discount_amount;
        tax += row.cgst_amount + row.sgst_amount + row.igst_amount;
      }

      // EXP-02: the ledgers the sale charged come back with the note, and shrink its money.
      const originalTaxable = money(original.taxable_subtotal, money(original.subtotal));
      const chargeShare = originalTaxable > 0 ? round2(taxable) / originalTaxable : 0;
      const reversals = (Array.isArray(original.charges) ? (original.charges as BillRow[]) : []).map((charge, index) => ({
        ...charge,
        id: 700 + index,
        seq: money(charge.seq, index + 1),
        amount: -round2(money(charge.amount) * chargeShare),
        taxable_amount: -round2(money(charge.taxable_amount, money(charge.amount)) * chargeShare),
        cgst_amount: -round2(money(charge.cgst_amount) * chargeShare),
        sgst_amount: -round2(money(charge.sgst_amount) * chargeShare),
        igst_amount: -round2(money(charge.igst_amount) * chargeShare),
        cess_amount: -round2(money(charge.cess_amount) * chargeShare),
        total_amount: -round2(money(charge.total_amount) * chargeShare),
        source: "return_reversal",
      }));
      for (const row of reversals) {
        taxable += row.taxable_amount;
        tax += row.cgst_amount + row.sgst_amount + row.igst_amount + row.cess_amount;
      }

      const grand = round2(taxable + tax);
      noteSeq += 1;
      const note: BillRow = {
        id: nextId(bills),
        external_id: externalId || null,
        store_id: original.store_id ?? "1",
        module_key: "credit_note",
        // DOC-012: the series is the store's, drawn when the write commits.
        invoice_number: `SR/2627/${String(noteSeq).padStart(4, "0")}`,
        invoice_date: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
        customer_id: original.customer_id ?? null,
        customer_name: original.customer_name ?? "Walk-in Customer",
        customer_phone: body.customer_phone ?? original.customer_phone ?? "",
        place_of_supply: original.place_of_supply ?? null,
        counter_code: COUNTER_CODE,
        subtotal: round2(taxable + discount),
        taxable_subtotal: round2(taxable),
        discount_total: round2(discount),
        tax_total: round2(tax),
        cgst_total: round2(lines.reduce((sum, row) => sum + row.cgst_amount, 0)),
        sgst_total: round2(lines.reduce((sum, row) => sum + row.sgst_amount, 0)),
        igst_total: round2(lines.reduce((sum, row) => sum + row.igst_amount, 0)),
        cess_total: 0,
        round_off: 0,
        grand_total: grand,
        paid_amount: body.refund_amount === undefined || body.refund_amount === null ? grand : money(body.refund_amount),
        payment_mode: body.refund_mode ?? "Cash",
        payment_status: "paid",
        status: "issued",
        notes: body.notes ?? null,
        original_invoice_number: original.invoice_number,
        original_invoice_id: original.id,
        items: lines,
        charges: reversals,
        payments: [],
        history: [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      bills.push(note);

      return json({
        success: true,
        credit_note_number: note.invoice_number,
        return_id: note.id,
        refund_amount: grand,
        invoice: note,
      }, 201);
    }

    // `/api/customer-debit-notes` — `CustomerDebitNoteController`. The buyer's note is registered,
    // re-priced and stamped here; the till keeps only the answer it is given.
    if (path === "/api/customer-debit-notes" && method === "POST") {
      const externalId = String(body?.external_id ?? "");
      const replay = debitNotes.find((note) => externalId !== "" && String(note.external_id ?? "") === externalId);
      if (replay) return json({ success: true, is_idempotent_replay: true, debit_note: replay });

      const number = String(body?.debit_note_number ?? "").trim();
      if (duplicateNote(number)) {
        return json({ success: false, error: "DUPLICATE_DEBIT_NOTE", message: `Debit Note #${number} is already registered for this customer.` }, 422);
      }

      const { lines, ourTotal, missing } = priceNote(Array.isArray(body?.lines) ? (body.lines as BillRow[]) : []);
      if (missing.length > 0) return unknownBillRefusal(missing);

      const party = options.party?.(String(body?.customer_id ?? "")) ?? null;
      const customerAmount = round2(money(body?.customer_dn_amount));
      // `PlaceOfSupply::forDocument` — the buyer as the store knows her decides the state, and the
      // till's suggestion is only the fallback of last resort. A till that guesses "32-Kerala" for a
      // Tamil Nadu party must not have that guess filed.
      const knownGstin = party?.gstin ?? body?.customer_gstin ?? null;
      const placeOfSupply = stateLabel(
        stateCodeOf(knownGstin) ??
          stateCodeOf(party?.state_code ?? party?.place_of_supply) ??
          stateCodeOf(options.storeState) ??
          "32",
      );
      const note: BillRow = {
        id: nextNoteId(),
        external_id: externalId || null,
        debit_note_number: number,
        debit_note_date: body?.debit_note_date ?? null,
        received_date: body?.received_date ?? new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
        // TAX-03: the state and the buyer's name follow the party as the store knows her.
        customer_id: party ? String(party.id) : (body?.customer_id ?? null),
        customer_name: party?.name ?? body?.customer_name ?? "B2B Customer",
        customer_gstin: knownGstin,
        customer_phone: party?.phone ?? body?.customer_phone ?? null,
        place_of_supply: placeOfSupply,
        customer_dn_amount: customerAmount,
        our_calculated_amount: ourTotal,
        variance: round2(customerAmount - ourTotal),
        credit_note_option: body?.credit_note_option ?? "B",
        status: "received",
        lines,
        credit_notes_issued: [],
        attachment_uri: body?.attachment_uri ?? null,
        attachment_name: body?.attachment_name ?? null,
        notes: body?.notes ?? null,
        audit_log: [
          {
            timestamp: Date.now(),
            action: "DEBIT_NOTE_RECEIVED",
            user: COUNTER_ACTOR,
            details: `Debit Note #${number} registered. Customer Amt: ${customerAmount}, Our Calc: ${ourTotal}, Variance: ${round2(customerAmount - ourTotal)}`,
          },
        ],
        created_at: Date.now(),
        updated_at: Date.now(),
      };
      debitNotes.push(note);

      return json({ success: true, debit_note: note }, 201);
    }

    if (path === "/api/customer-debit-notes" && method === "GET") {
      let rows = [...debitNotes];
      if (query.status && query.status.toLowerCase() !== "all") {
        rows = rows.filter((note) => String(note.status ?? "") === query.status);
      }
      // The till names the party by the key its own directory holds; the register files notes under
      // the store's integer id, so the key resolves first (CustomerDebitNoteController::index).
      if (query.customer_id && query.customer_id.toLowerCase() !== "all") {
        const wanted = /^\d+$/.test(query.customer_id) ? query.customer_id : String(options.party?.(query.customer_id)?.id ?? "");
        rows = rows.filter((note) => wanted !== "" && String(note.customer_id ?? "") === wanted);
      }
      if (query.search) {
        const needle = query.search.toLowerCase();
        rows = rows.filter(
          (note) =>
            String(note.debit_note_number ?? "").toLowerCase().includes(needle) ||
            String(note.customer_name ?? "").toLowerCase().includes(needle),
        );
      }
      rows.sort((a, b) => money(b.id) - money(a.id));

      return json({ success: true, debit_notes: rows.slice(0, 500) });
    }

    const noteDoor = path.match(/^\/api\/customer-debit-notes\/([^/]+)$/);
    if (noteDoor) {
      const note = findNote(decodeURIComponent(noteDoor[1]));
      if (!note) return json({ success: false, message: "Debit note not found in this store." }, 404);

      if (method === "GET") return json({ success: true, debit_note: note });

      if (method === "PUT") {
        const oldStatus = String(note.status);
        const nextStatus = String(body?.status ?? oldStatus);
        // An issued note is closed to re-editing, but the money still has to be settled against it.
        const closing = ["settled", "cancelled"].includes(nextStatus) && nextStatus !== oldStatus;
        if (NOTE_LOCKED_STATUSES.includes(oldStatus) && !closing) {
          return json({ success: false, error: "DEBIT_NOTE_LOCKED", message: `Cannot modify debit note with status "${oldStatus}".` }, 422);
        }

        const { lines, ourTotal, missing } = priceNote(
          Array.isArray(body?.lines) ? (body.lines as BillRow[]) : (Array.isArray(note.lines) ? (note.lines as BillRow[]) : [])
        );
        if (missing.length > 0) return unknownBillRefusal(missing);

        const customerAmount =
          body && Object.prototype.hasOwnProperty.call(body, "customer_dn_amount")
            ? round2(money(body.customer_dn_amount))
            : round2(money(note.customer_dn_amount));
        const action =
          nextStatus === "settled"
            ? "DEBIT_NOTE_SETTLED"
            : nextStatus === "credit_note_issued"
              ? "CREDIT_NOTES_ISSUED"
              : nextStatus !== oldStatus
                ? `STATUS_${nextStatus.toUpperCase()}`
                : "DEBIT_NOTE_UPDATED";

        Object.assign(note, {
          debit_note_date: body?.debit_note_date ?? note.debit_note_date,
          received_date: body?.received_date ?? note.received_date,
          customer_dn_amount: customerAmount,
          our_calculated_amount: ourTotal,
          variance: round2(customerAmount - ourTotal),
          credit_note_option: body?.credit_note_option ?? note.credit_note_option,
          notes: body?.notes ?? note.notes,
          status: nextStatus,
          lines,
          updated_at: Date.now(),
        });
        if (Array.isArray(body?.credit_notes_issued)) note.credit_notes_issued = body.credit_notes_issued;
        if (body && Object.prototype.hasOwnProperty.call(body, "settlement")) note.settlement = body.settlement;
        if (body && Object.prototype.hasOwnProperty.call(body, "approval_notes")) {
          note.approval_notes = body.approval_notes;
          note.approved_by = COUNTER_ACTOR;
          note.approved_at = Date.now();
        }
        note.audit_log = [
          ...(Array.isArray(note.audit_log) ? note.audit_log : []),
          { timestamp: Date.now(), action, user: COUNTER_ACTOR, details: `Debit note recorded as ${nextStatus}.` },
        ];

        return json({ success: true, debit_note: note });
      }
    }

    const writeStatus = path.match(/^\/api\/writes\/(.+)$/);
    if (writeStatus && method === "GET") {
      const answer = options.writeStatus ?? { status: "not_saved", reason: "No write by that key was filed." };
      return json(answer);
    }

    const single = path.match(/^\/api\/invoices\/([^/]+)(?:\/(cancel|lock|unlock))?$/);
    if (single) {
      const bill = find(decodeURIComponent(single[1]));
      const action = single[2];

      if (!action && method === "GET") {
        return bill ? json({ ...bill, history: bill.history ?? [] }) : json({ message: "Not found" }, 404);
      }

      if (!bill) return json({ message: "Not found" }, 404);

      // `SyncController::lockInvoice`: the holder is the asking counter's token, and a live lock
      // belonging to another counter is answered 423 with the holder named.
      if (action === "lock" && method === "POST") {
        const holder = locks.get(String(bill.id));
        if (holder && holder !== COUNTER_CODE) {
          return json(
            {
              success: false,
              locked: true,
              message: `Invoice is currently being edited on another counter (Counter ID: ${holder}).`,
              locked_by_counter_id: holder,
            },
            423
          );
        }
        locks.set(String(bill.id), COUNTER_CODE);
        return json({ success: true, message: `Invoice lock acquired by counter ${COUNTER_CODE}.` });
      }

      if (action === "unlock" && method === "POST") {
        const holder = locks.get(String(bill.id));
        if (holder && holder !== COUNTER_CODE) {
          return json({ success: false, message: `Locked by counter ${holder}.` }, 423);
        }
        locks.delete(String(bill.id));
        return json({ success: true, message: "Invoice lock released." });
      }

      if (action === "cancel" && method === "POST") {
        const voided = options.cancel
          ? options.cancel(body ?? {}, bill)
          : {
              status: "cancelled",
              cancel_reason: String(body?.reason ?? ""),
              paid_amount: 0,
              payment_status: "unpaid",
              payments: (Array.isArray(bill.payments) ? bill.payments : []).map((tender: BillRow) => ({
                ...tender,
                status: "refunded",
              })),
            };
        const filed = store(bill, voided);
        const approvalId = body?.approval_token ? approver.id : null;
        filed.history = [
          ...(Array.isArray(bill.history) ? bill.history : []),
          trailEntry({
            action: "cancelled",
            reason: String(body?.reason ?? ""),
            summary: `Cancelled. Total changed from ₹${money(bill.grand_total).toFixed(2)} to ₹0.00`,
            old_total: money(bill.grand_total),
            new_total: 0,
            actor: String(body?.operator ?? "") || approver.name,
            approval_id: approvalId,
            approval_mode: approvalId ? approver.mode : null,
          }),
        ];

        return json({ success: true, invoice: filed });
      }

      if (!action && method === "PUT") {
        const revised = options.revise
          ? options.revise(body ?? {}, bill)
          : {
              customer_name: body?.customer_name ?? bill.customer_name,
              customer_phone: body?.customer_phone ?? bill.customer_phone,
              payment_mode: body?.payment_mode ?? bill.payment_mode,
              notes: body?.notes ?? bill.notes,
              taxable_subtotal: money(body?.taxable_subtotal, money(bill.taxable_subtotal)),
              tax_total: money(body?.tax_total, money(bill.tax_total)),
              grand_total: money(body?.grand_total, money(bill.grand_total)),
              paid_amount: money(body?.paid_amount, money(bill.grand_total)),
              payment_status: money(body?.grand_total, money(bill.grand_total)) > 0 ? "paid" : bill.payment_status,
              items: Array.isArray(body?.items)
                ? (body.items as BillRow[]).map((item, idx) => ({ ...item, id: 900 + idx, invoice_id: bill.id }))
                : bill.items,
              charges: Array.isArray(body?.charges)
                ? (body.charges as BillRow[]).map((charge, idx) => ({ ...charge, id: 500 + idx, invoice_id: bill.id }))
                : bill.charges,
            };
        const filed = store(bill, revised);
        const lines = Array.isArray(filed.items) ? filed.items.length : 0;
        const approvalId = body?.approval_token ? approver.id : null;
        filed.history = [
          ...(Array.isArray(bill.history) ? bill.history : []),
          trailEntry({
            action: "revised",
            reason: body?.reason ? String(body.reason) : null,
            summary: `${lines} line(s) filed. Total changed from ₹${money(bill.grand_total).toFixed(2)} to ₹${money(filed.grand_total).toFixed(2)}`,
            old_total: money(bill.grand_total),
            new_total: money(filed.grand_total),
            actor: String(body?.operator ?? "") || null,
            approval_id: approvalId,
            approval_mode: approvalId ? approver.mode : null,
          }),
        ];

        return json({ success: true, invoice: filed });
      }
    }

    if (options.otherwise) return options.otherwise(input, init);

    return json({ message: `Unhandled test door: ${method} ${path}` }, 500);
  });

  return {
    fetch: fetchMock as unknown as BillServer["fetch"],
    calls,
    bills,
    debitNotes,
    find,
    findNote,
    sent(method, pathLike) {
      return calls.filter(
        (call) =>
          call.method === method.toUpperCase() &&
          (pathLike === undefined || (typeof pathLike === "string" ? call.path.includes(pathLike) : pathLike.test(call.path))),
      );
    },
    add(bill) {
      bills.push({ history: [], ...bill });
    },
    install() {
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock as unknown as ReturnType<typeof vi.fn>;
    },
    restore() {
      vi.unstubAllGlobals();
    },
  };
}

/** A bill shaped the way `/api/invoices` files one, so a test names its figures instead of typing a row. */
export function billRow(overrides: BillRow = {}): BillRow {
  return {
    id: 1,
    external_id: null,
    store_id: "1",
    module_key: "invoice",
    invoice_number: "INV-1",
    invoice_date: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
    customer_id: null,
    customer_name: "Walk-in Customer",
    customer_phone: "",
    subtotal: 0,
    taxable_subtotal: 0,
    discount_total: 0,
    tax_total: 0,
    round_off: 0,
    grand_total: 0,
    paid_amount: 0,
    payment_mode: "Cash",
    payment_status: "paid",
    status: "issued",
    counter_code: COUNTER_CODE,
    created_at: "2026-12-05T10:00:00.000000Z",
    updated_at: "2026-12-05T10:00:00.000000Z",
    items: [],
    charges: [],
    payments: [],
    history: [],
    ...overrides,
  };
}

/** One goods line as the store files it. */
export function billLine(overrides: BillRow = {}): BillRow {
  return {
    id: 901,
    product_id: "prod_dolo_650",
    product_name: "Dolo 650 Tablet",
    hsn_code: "3004",
    batch_no: "DL650-B1",
    expiry_date: "2027-12-31",
    qty: 1,
    loose_qty: 0,
    units_per_pack: 15,
    unit_price: 30,
    mrp: 32,
    gst_percent: 12,
    taxable_amount: 30,
    tax_amount: 0,
    total_amount: 30,
    ...overrides,
  };
}

/**
 * A note on the register as `toRecord()` answers with one — for a test that needs a note the store
 * already holds, such as one another counter registered while this till was closed.
 */
export function debitNoteRow(overrides: BillRow = {}): BillRow {
  return {
    id: 700,
    external_id: null,
    debit_note_number: "DN-700",
    debit_note_date: "2026-12-01",
    received_date: "2026-12-01",
    customer_id: null,
    customer_name: "Walk-in Customer",
    customer_gstin: null,
    customer_phone: null,
    place_of_supply: null,
    customer_dn_amount: 0,
    our_calculated_amount: 0,
    variance: 0,
    credit_note_option: "B",
    status: "received",
    lines: [],
    credit_notes_issued: [],
    notes: null,
    audit_log: [{ timestamp: 1, action: "DEBIT_NOTE_RECEIVED", user: COUNTER_ACTOR, details: "registered" }],
    created_at: Date.now(),
    updated_at: Date.now(),
    ...overrides,
  };
}
