import { vi } from "vitest";

/**
 * T3.4 — the store's inward doors a purchase test talks to.
 *
 * A purchase suite used to set the world up by writing `purchase_documents` rows into the device
 * database and reading them back, so the tests proved the till agreed with itself. Once the store
 * owns the bill (ONL-001) the fake has to answer like `PurchaseController`: the register's filters
 * and paging, a bill the store numbers itself, a void that keeps the number and is a no-op the
 * second time, a revision that cannot touch a cancelled bill, the last inward price of a
 * product read off the store's own book, a debit note that finds the store's bill, takes the
 * supplier and the rate from that bill rather than from the note and draws its own `DN/…` number,
 * and an order book the store numbers from its own `PO-…`/`PRQ-…` series. Because a supplier's
 * account is only ever read alongside those bills, the party doors come with them: the directory of
 * `parties` rows the test names, a party the store authors and answers with its own id, and the
 * statement `PartyStatementService` runs off those bills and the store's `supplier_payments` — so a
 * payment the till files shows on the ledger the next read returns.
 *
 * Every call is recorded, because what a purchase test usually has to prove is not that a figure
 * appeared but that the till *asked the store* for it — and that a write carried an idempotency key.
 */

export type PurchaseRow = Record<string, any>;

export interface RecordedCall {
  method: string;
  path: string;
  query: Record<string, string>;
  body: PurchaseRow | null;
  idempotencyKey: string | null;
}

export interface PurchaseServerOptions {
  /** The store's `purchases` rows, each with its `items` and `charges` as the door answers them. */
  purchases?: PurchaseRow[];
  /** The store's product rows, so a till key resolves the way `resolveLineProducts` does. */
  products?: PurchaseRow[];
  /**
   * The store's supplier rows, for the same reason. A row that names no `type` is a supplier: this
   * fake answers purchase doors, and the directory is served from the same rows.
   */
  parties?: PurchaseRow[];
  /** The store's `supplier_payments` rows, which the statement and the ageing read beside the bills. */
  supplierPayments?: PurchaseRow[];
  /** The prefix the store's own series draws supplier payments under. */
  paySeries?: string;
  /** The prefix the store's own series draws inward numbers under. */
  series?: string;
  /** The prefix the store's own series draws debit notes under. */
  dnSeries?: string;
  /** The prefix the store's own series draws purchase orders under. */
  poSeries?: string;
  /** The prefix the store's own series draws purchase requisitions under. */
  prSeries?: string;
  /** A door the store refuses, answered with its own status and body. */
  refuse?: { method?: string; path: string | RegExp; status?: number; body?: PurchaseRow }[];
  /**
   * How doors this fake does not own answer — a DOM page also reads masters and settings. A unit
   * test leaves it out so a module that writes somewhere unexpected fails loudly.
   */
  otherwise?: (input: RequestInfo | URL, init: RequestInit) => Response | Promise<Response>;
}

export interface PurchaseServer {
  fetch: ReturnType<typeof vi.fn>;
  calls: RecordedCall[];
  /** The store's inward book as it now stands, newest filed first. */
  purchases: PurchaseRow[];
  /** The store's party directory, and the payments it holds against it. */
  parties: PurchaseRow[];
  payments: PurchaseRow[];
  find(ref: string | number): PurchaseRow | undefined;
  /** The store filed a bill for the till's payload, exactly as the door would answer it. */
  add(row: PurchaseRow): PurchaseRow;
  sent(method: string, pathLike?: string | RegExp): RecordedCall[];
  install(): ReturnType<typeof vi.fn>;
  restore(): void;
}

const RETURN_KEYS = ["purchase_return", "debit_note"];
const ORDER_KEYS = ["purchase_order", "order", "po"];
const COUNTER_CODE = "C01";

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

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function beginsWith(row: PurchaseRow, term: string): boolean {
  const needle = term.toLowerCase();

  return ["invoice_number", "document_number", "supplier_invoice_no", "supplier_name"].some((column) =>
    String(row[column] ?? "").toLowerCase().includes(needle),
  );
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** What the store files on a note's own row: its "Return against …" sentence, with the till's appended. */
function trimNote(lead: string, extra: unknown): string {
  const note = String(extra ?? "").trim();

  return note === "" ? lead : `${lead} — ${note}`;
}

/** `TillPurchaseOrderController::present` — an order answers with its own number and `ordered_qty`. */
function presentOrder(row: PurchaseRow): PurchaseRow {
  return {
    ...row,
    po_number: row.po_number ?? row.invoice_number,
    po_date: String(row.po_date ?? row.invoice_date ?? "").slice(0, 10),
    total_amount: money(row.total_amount, money(row.grand_total)),
    items: ((row.items as PurchaseRow[]) ?? []).map((line) => ({
      id: line.id,
      product_id: line.product_id,
      product_name: line.product_name,
      hsn_code: line.hsn_code ?? null,
      ordered_qty: money(line.ordered_qty, money(line.qty)),
      received_qty: money(line.received_qty),
      purchase_rate: money(line.purchase_rate),
      gst_percent: money(line.gst_percent),
      total_amount: money(line.total_amount),
    })),
  };
}

/** `PurchaseController::index` keeps returns out of the inward register, and orders out of both. */
function inModule(row: PurchaseRow, module: string): boolean {
  const key = String(row.module_key ?? "purchase");
  if (module === "purchase_returns") return RETURN_KEYS.includes(key);
  if (module === "purchases") return !RETURN_KEYS.includes(key) && !ORDER_KEYS.includes(key);

  return true;
}

function nextId(rows: PurchaseRow[]): number {
  return rows.reduce((high, row) => Math.max(high, Number(row.id) || 0), 0) + 1;
}

/** The store's product row for a key: a numeric id must be its own, a till id is an external one. */
function resolveProduct(products: PurchaseRow[], key: string): PurchaseRow | undefined {
  if (/^\d+$/.test(key)) return products.find((row) => String(row.id) === key);

  return products.find((row) => String(row.external_id ?? "") === key);
}

function resolveParty(parties: PurchaseRow[], key: string): PurchaseRow | undefined {
  if (/^\d+$/.test(key)) return parties.find((row) => String(row.id) === key);

  return parties.find((row) => String(row.external_id ?? "") === key);
}

/** A directory row as the store keeps it. A purchase fixture that names no kind is a supplier. */
function partyRow(row: PurchaseRow): PurchaseRow {
  return { type: "supplier", is_active: true, opening_balance: 0, current_balance: 0, ...row };
}

/** One `supplier_payments` row, with the allocations the store applied to it. */
function paymentRow(row: PurchaseRow): PurchaseRow {
  return {
    supplier_id: 4,
    amount: 0,
    payment_mode: "Cash",
    payment_date: "2026-11-20",
    ...row,
    allocations: Array.isArray(row.allocations) ? (row.allocations as PurchaseRow[]) : [],
  };
}

/**
 * `PartyStatementService::statement` for a supplier — the store's own book, not one the till builds.
 * Live bills credit, receipts and debit notes debit, and every running balance carries the balance
 * the party was opened with. A bill's "paid at purchase" is only what no filed payment explains, so a
 * payment is never counted twice.
 */
function supplierStatement(party: PurchaseRow, bills: PurchaseRow[], payments: PurchaseRow[]): PurchaseRow[] {
  const entries: { date: string; order: number; id: number; type: string; doc: string; debit: number; credit: number }[] = [];

  const allocatedTo = (billId: unknown): number =>
    round2(
      payments.reduce(
        (sum, p) =>
          sum +
          (p.allocations as PurchaseRow[])
            .filter((line) => String(line.purchase_id ?? line.document_id ?? "") === String(billId))
            .reduce((total, line) => total + money(line.amount), 0),
        0
      )
    );

  for (const bill of bills) {
    // The statement's book is `ReportSql::livePurchases`: every module but an order, no cancelled bill.
    if (ORDER_KEYS.includes(String(bill.module_key ?? ""))) continue;
    if (String(bill.status) === "cancelled") continue;
    if (String(bill.supplier_id ?? "") !== String(party.id)) continue;

    const date = String(bill.invoice_date ?? "").slice(0, 10);
    const number = String(bill.document_number ?? bill.invoice_number ?? "");
    const grand = round2(money(bill.grand_total));
    const isReturn = RETURN_KEYS.includes(String(bill.module_key ?? "purchase"));

    entries.push(
      isReturn
        ? { date, order: 0, id: money(bill.id), type: "Debit Note", doc: number, debit: grand, credit: 0 }
        : {
            date,
            order: 0,
            id: money(bill.id),
            type: "Purchase Bill",
            doc: String(bill.supplier_invoice_no ?? "") || number,
            debit: 0,
            credit: grand,
          }
    );

    const paidAtBill = round2(money(bill.paid_amount) - allocatedTo(bill.id));
    if (!isReturn && paidAtBill > 0.005) {
      entries.push({ date, order: 1, id: money(bill.id), type: "Payment", doc: `PAY-${number}`, debit: paidAtBill, credit: 0 });
    }
  }

  for (const p of payments) {
    if (String(p.supplier_id ?? "") !== String(party.id)) continue;
    entries.push({
      date: String(p.payment_date ?? "").slice(0, 10),
      order: 2,
      id: money(p.id),
      type: "Payment",
      doc: String(p.document_number ?? "") || `PAY-${p.id}`,
      debit: round2(money(p.amount)),
      credit: 0,
    });
  }

  entries.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order || a.id - b.id);

  let running = round2(money(party.opening_balance));

  return entries.map((e) => {
    running = round2(running + e.credit - e.debit);

    return {
      date: e.date,
      type: e.type,
      doc_number: e.doc,
      debit: e.debit,
      credit: e.credit,
      running_balance: running,
    };
  });
}

/** One supplier bill, so a test names its figures instead of typing a row. */
export function purchaseRow(overrides: PurchaseRow = {}): PurchaseRow {
  const grand = money(overrides.grand_total, 105);
  const paid = money(overrides.paid_amount, 0);

  return {
    id: nextId([overrides]),
    external_id: null,
    store_id: 1,
    module_key: "purchase",
    supplier_id: 4,
    supplier_name: "Devi Pharma",
    supplier_invoice_no: "DP-1",
    invoice_number: overrides.supplier_invoice_no ?? "DP-1",
    document_number: overrides.document_number ?? "PB-0001",
    invoice_date: "2026-11-20",
    subtotal: round2(grand / 1.05),
    tax_total: round2(grand - grand / 1.05),
    cgst_total: round2((grand - grand / 1.05) / 2),
    sgst_total: round2((grand - grand / 1.05) / 2),
    igst_total: 0,
    cess_total: 0,
    bill_discount: 0,
    freight_charges: 0,
    round_off: 0,
    grand_total: grand,
    paid_amount: paid,
    status: "received",
    is_interstate: false,
    is_rcm: false,
    itc_eligibility: "eligible",
    place_of_supply: "32-Kerala",
    counter_code: COUNTER_CODE,
    notes: null,
    cancel_reason: null,
    created_at: "2026-11-20T10:00:00.000000Z",
    updated_at: "2026-11-20T10:00:00.000000Z",
    items: [],
    charges: [],
    ...overrides,
  };
}

/** One inward line, shaped the way the store's `purchase_items` row answers. */
export function purchaseLine(overrides: PurchaseRow = {}): PurchaseRow {
  const rate = money(overrides.purchase_rate, 100);
  const packs = money(overrides.pack_qty, 1);
  const taxable = money(overrides.taxable_amount, rate * packs);

  return {
    id: nextId([overrides]),
    product_id: 12,
    product_name: "Paracetamol 650 Tablet",
    hsn_code: "30049099",
    batch_no: "PC-77",
    mfg_date: null,
    expiry_date: "2027-10-31",
    pack_qty: packs,
    loose_qty: 0,
    free_qty: 0,
    free_loose_qty: 0,
    units_per_pack: 10,
    purchase_rate: rate,
    mrp: round2(rate * 1.1),
    selling_rate: round2(rate * 1.05),
    ptr: null,
    pts: null,
    ptss: null,
    discount_type: "percent",
    discount_percent: 0,
    discount_amount: 0,
    gst_percent: 12,
    cess_amount: 0,
    taxable_amount: taxable,
    tax_amount: round2(taxable * 0.12),
    total_amount: money(overrides.total_amount, round2(taxable * 1.12)),
    effective_unit_cost: round2(taxable / Math.max(1, packs * money(overrides.units_per_pack, 10))),
    charge_allocation: 0,
    landed_unit_cost: null,
    ...overrides,
  };
}

export function purchaseServer(options: PurchaseServerOptions = {}): PurchaseServer {
  // The store's rows are numbered as they are handed over; a test may still name one itself.
  const held: PurchaseRow[] = (options.purchases ?? []).map((row, idx) => purchaseRow({ id: idx + 1, ...row }));
  const products = options.products ?? [];
  const parties: PurchaseRow[] = (options.parties ?? []).map(partyRow);
  const payments: PurchaseRow[] = (options.supplierPayments ?? []).map(paymentRow);
  const series = options.series ?? "PB-";
  const dnSeries = options.dnSeries ?? "DN-";
  const poSeries = options.poSeries ?? "PO-";
  const prSeries = options.prSeries ?? "PRQ-";
  const paySeries = options.paySeries ?? "PAY/2026-27-";
  const calls: RecordedCall[] = [];
  let drawn = 0;
  let dnDrawn = 0;
  let poDrawn = 0;
  let prDrawn = 0;
  let payDrawn = 0;

  const find = (ref: string | number): PurchaseRow | undefined =>
    held.find((row) => String(row.id) === String(ref) || (row.external_id != null && String(row.external_id) === String(ref)));

  const add = (row: PurchaseRow): PurchaseRow => {
    const stored = purchaseRow({ id: nextId(held), ...row });
    held.push(stored);

    return stored;
  };

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    const parsed = new URL(url, "http://localhost");
    const path = parsed.pathname;
    const method = String(init.method ?? "GET").toUpperCase();
    const query = Object.fromEntries(parsed.searchParams.entries());
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as PurchaseRow) : null;
    calls.push({
      method,
      path,
      query,
      body,
      idempotencyKey: (init.headers as Record<string, string> | undefined)?.["X-Idempotency-Key"] ?? null,
    });

    for (const wall of options.refuse ?? []) {
      const pathMatches = typeof wall.path === "string" ? path === wall.path : wall.path.test(path);
      if (pathMatches && (!wall.method || wall.method.toUpperCase() === method)) {
        return json(wall.body ?? { message: "The store refused." }, wall.status ?? 503);
      }
    }

    // GET /api/purchases — the register. The store is the counter's token, so nothing filters by it.
    if (path === "/api/purchases" && method === "GET") {
      let rows = held.filter((row) => inModule(row, query.module ?? ""));
      // A till names a party by its own key, so the filter resolves like the store does; a supplier
      // the store has no row for has no bills here.
      if (query.supplier_id) {
        const supplier = resolveParty(parties, query.supplier_id);
        rows = supplier ? rows.filter((row) => String(row.supplier_id) === String(supplier.id)) : [];
      }
      if (query.status && query.status !== "all") rows = rows.filter((row) => String(row.status) === query.status);
      if (query.search) rows = rows.filter((row) => beginsWith(row, query.search));

      const perPage = Math.min(500, Math.max(1, Number(query.per_page ?? 50) || 50));
      const page = Math.max(1, Number(query.page ?? 1) || 1);
      const sorted = [...rows].sort(
        (a, b) =>
          String(b.invoice_date ?? "").localeCompare(String(a.invoice_date ?? "")) || Number(b.id) - Number(a.id),
      );

      return json({
        data: sorted.slice((page - 1) * perPage, page * perPage),
        total: sorted.length,
        per_page: perPage,
        current_page: page,
        last_page: Math.max(1, Math.ceil(sorted.length / perPage)),
      });
    }

    // POST /api/purchases — the store files the bill, draws its number and prices it itself.
    if (path === "/api/purchases" && method === "POST") {
      const payload = body ?? {};
      const missing: Record<string, string[]> = {};
      if (!String(payload.supplier_name ?? "").trim()) missing.supplier_name = ["Supplier name is required."];
      if (!String(payload.invoice_number ?? "").trim()) missing.invoice_number = ["Supplier invoice is required."];
      if (!String(payload.invoice_date ?? "").trim()) missing.invoice_date = ["Bill date is required."];
      if (!Array.isArray(payload.lines) || payload.lines.length === 0) missing.lines = ["At least one item is required."];
      if (Object.keys(missing).length) return json({ message: "The given data was invalid.", errors: missing }, 422);

      // A retry that lost its key still names the bill it meant to file.
      const replay = payload.external_id ? find(payload.external_id) : undefined;
      if (replay) return json({ success: true, replayed: true, purchase: replay });

      const supplier = payload.supplier_id ? resolveParty(parties, String(payload.supplier_id)) : undefined;
      if (payload.supplier_id && parties.length && !supplier) {
        return json({ message: "The given data was invalid.", errors: { supplier_id: ["This supplier does not belong to this store."] } }, 422);
      }

      const duplicate = held.find(
        (row) =>
          inModule(row, "purchases") &&
          String(row.status) !== "cancelled" &&
          String(row.supplier_id ?? "") === String(supplier?.id ?? payload.supplier_id ?? "") &&
          String(row.supplier_invoice_no ?? "").trim().toLowerCase() ===
            String(payload.invoice_number ?? "").trim().toLowerCase(),
      );
      if (duplicate) {
        return json(
          {
            message: `Supplier invoice #${payload.invoice_number} is already recorded on ${duplicate.document_number}`,
            errors: { invoice_number: ["This supplier invoice is already on the book."] },
          },
          422,
        );
      }

      const lines = (payload.lines as PurchaseRow[]).map((line, idx) =>
        purchaseLine({
          ...line,
          id: nextId(held.flatMap((row) => row.items ?? [])) + idx,
          product_id: resolveProduct(products, String(line.product_id ?? ""))?.id ?? line.product_id ?? null,
        }),
      );
      const goods = lines.reduce((sum, line) => sum + money(line.taxable_amount), 0);
      const tax = lines.reduce((sum, line) => sum + money(line.tax_amount), 0);
      const charges = (payload.charges as PurchaseRow[] | undefined) ?? [];
      const chargeTax = charges.reduce((sum, c) => sum + money(c.tax_amount, money(c.amount) * (money(c.gst_percent) / 100)), 0);
      const grand = round2(goods + tax + chargeTax + money(payload.freight_charges) + money(payload.round_off));

      const row = add({
        external_id: payload.external_id ?? null,
        supplier_id: supplier?.id ?? (payload.supplier_id ? Number(payload.supplier_id) : null),
        supplier_name: supplier?.name ?? payload.supplier_name,
        supplier_gstin: payload.supplier_gstin ?? supplier?.gstin ?? null,
        supplier_invoice_no: payload.invoice_number,
        invoice_number: payload.invoice_number,
        document_number: `${series}${String(++drawn).padStart(4, "0")}`,
        invoice_date: String(payload.invoice_date).slice(0, 10),
        module_key: "purchase",
        subtotal: round2(goods),
        tax_total: round2(tax + chargeTax),
        bill_discount: money(payload.bill_discount),
        freight_charges: money(payload.freight_charges),
        round_off: money(payload.round_off),
        grand_total: grand,
        paid_amount: 0,
        status: "received",
        place_of_supply: payload.place_of_supply ?? "32-Kerala",
        is_interstate: Boolean(payload.is_interstate),
        notes: payload.notes ?? null,
        counter_code: COUNTER_CODE,
        items: lines,
        charges: charges.map((charge, idx) => ({
          id: 700 + idx,
          seq: idx + 1,
          purchase_id: null,
          head_code: charge.head_code ?? "FREIGHT",
          head_name: charge.head_name ?? "Freight",
          treatment: charge.treatment ?? "landed",
          spread_method: charge.spread_method ?? "flat",
          amount: money(charge.amount),
          gst_percent: money(charge.gst_percent),
          taxable_amount: money(charge.taxable_amount, money(charge.amount)),
          cgst_amount: round2(money(charge.taxable_amount, money(charge.amount)) * money(charge.gst_percent) / 200),
          sgst_amount: round2(money(charge.taxable_amount, money(charge.amount)) * money(charge.gst_percent) / 200),
          igst_amount: 0,
          cess_amount: 0,
          total_amount: money(charge.total_amount, money(charge.amount)),
          allocated_amount: money(charge.amount),
          in_payable: true,
          paid_separately: false,
          itc_eligibility: "eligible",
          ...charge,
        })),
      });
      row.charges.forEach((charge: PurchaseRow) => {
        charge.purchase_id = row.id;
      });

      return json({ success: true, purchase: row }, 201);
    }

    // POST /api/returns/purchase — `AdminTransactionController::storePurchaseReturn`: the store
    // finds its own bill, prices every line off what it charged, takes the supplier from that bill
    // rather than from the note, and draws the debit note's number.
    if (path === "/api/returns/purchase" && method === "POST") {
      const payload = body ?? {};
      const lines = Array.isArray(payload.items) ? (payload.items as PurchaseRow[]) : [];
      if (lines.length === 0) {
        return json({ message: "The given data was invalid.", errors: { items: ["The items field is required."] } }, 422);
      }

      // A retry that lost its key asks about the note it meant to file, not a second debit.
      const replay = payload.external_id ? find(payload.external_id) : undefined;
      if (replay && RETURN_KEYS.includes(String(replay.module_key))) {
        return json({ success: true, replayed: true, return_number: replay.invoice_number, purchase_return: replay }, 201);
      }

      const inward = (row: PurchaseRow) => inModule(row, "purchases");
      let original: PurchaseRow | undefined;
      if (payload.original_purchase_id !== undefined && payload.original_purchase_id !== null && payload.original_purchase_id !== "") {
        original = held.find((row) => inward(row) && String(row.id) === String(payload.original_purchase_id))
          ?? held.find((row) => inward(row) && String(row.external_id ?? "") === String(payload.original_purchase_id));
      }
      if (!original && payload.original_purchase_number) {
        const named = String(payload.original_purchase_number);
        original = held.find(
          (row) => inward(row) && [row.invoice_number, row.supplier_invoice_no, row.document_number].some((v) => String(v ?? "") === named),
        );
      }
      if (!original) {
        return json(
          { success: false, error: "ORIGINAL_PURCHASE_NOT_FOUND", message: "The inward bill this return is against could not be found in this store." },
          404,
        );
      }
      if (String(original.status) === "cancelled") {
        return json(
          { success: false, error: "ORIGINAL_PURCHASE_CANCELLED", message: "A cancelled inward bill cannot be returned against." },
          422,
        );
      }

      const originalLines = (original.items as PurchaseRow[]) ?? [];
      const resolved: PurchaseRow[] = [];
      for (let idx = 0; idx < lines.length; idx += 1) {
        const line = lines[idx];
        const product = resolveProduct(products, String(line.product_id ?? ""));
        if (!product) {
          return json(
            { success: false, error: "PRODUCT_NOT_FOUND", message: `Line ${idx + 1}: product not found.`, line: idx + 1 },
            422,
          );
        }
        const batchNo = String(line.batch_no ?? "").trim();
        const billed =
          originalLines.find((row) => String(row.product_id) === String(product.id) && (batchNo === "" || String(row.batch_no ?? "") === batchNo))
          ?? originalLines.find((row) => String(row.product_id) === String(product.id));

        const upp = Math.max(1, Number(line.units_per_pack ?? billed?.units_per_pack ?? 1));
        const units = round2(Number(line.qty ?? 0) * upp + Number(line.loose_qty ?? 0));
        if (units <= 0) {
          return json(
            { success: false, error: "RETURN_QTY_REQUIRED", message: `Line ${idx + 1}: enter a return quantity greater than zero.`, line: idx + 1 },
            422,
          );
        }

        // What the store paid for the line is what the note is valued at; a line the bill never
        // carried is priced at the rate the till sent, which is the door's own rule.
        const perUnit = Number(line.purchase_rate ?? 0) > 0
          ? Number(line.purchase_rate)
          : round2(Number(billed?.purchase_rate ?? 0) / Math.max(1, Number(billed?.units_per_pack ?? 1)));
        const gst = Number(line.gst_percent ?? billed?.gst_percent ?? product.gst_percent ?? 0);
        const taxable = round2(units * perUnit);
        const tax = round2((taxable * gst) / 100);

        resolved.push({
          product_id: product.id,
          product_name: product.name,
          hsn_code: line.hsn_code ?? billed?.hsn_code ?? null,
          batch_no: batchNo !== "" ? batchNo : billed?.batch_no ?? null,
          expiry_date: line.expiry_date ?? billed?.expiry_date ?? null,
          qty: units,
          pack_qty: units,
          units_per_pack: 1,
          purchase_rate: perUnit,
          effective_unit_cost: perUnit,
          gst_percent: gst,
          taxable_amount: taxable,
          tax_amount: tax,
          cgst_amount: original.is_interstate ? 0 : round2(tax / 2),
          sgst_amount: original.is_interstate ? 0 : round2(tax - round2(tax / 2)),
          igst_amount: original.is_interstate ? tax : 0,
          cess_amount: 0,
          total_amount: round2(taxable + tax),
        });
      }

      const goods = resolved.reduce((sum, line) => sum + line.taxable_amount, 0);
      const tax = resolved.reduce((sum, line) => sum + line.tax_amount, 0);
      const row = add({
        external_id: payload.external_id ?? null,
        module_key: "purchase_return",
        supplier_id: original.supplier_id ?? null,
        supplier_name: original.supplier_name,
        supplier_gstin: original.supplier_gstin ?? null,
        supplier_invoice_no: original.supplier_invoice_no ?? original.invoice_number,
        document_number: `${dnSeries}${String(++dnDrawn).padStart(4, "0")}`,
        invoice_number: `${dnSeries}${String(dnDrawn).padStart(4, "0")}`,
        invoice_date: today(),
        subtotal: round2(goods),
        tax_total: round2(tax),
        cgst_total: original.is_interstate ? 0 : round2(tax / 2),
        sgst_total: original.is_interstate ? 0 : round2(tax - round2(tax / 2)),
        igst_total: original.is_interstate ? tax : 0,
        cess_total: 0,
        round_off: 0,
        grand_total: round2(goods + tax),
        paid_amount: 0,
        status: "completed",
        is_interstate: Boolean(original.is_interstate),
        is_rcm: Boolean(original.is_rcm),
        itc_eligibility: original.itc_eligibility ?? "eligible",
        place_of_supply: original.place_of_supply,
        notes: trimNote(`Return against ${original.invoice_number}`, payload.notes),
        counter_code: COUNTER_CODE,
        items: resolved,
      });

      return json({ success: true, return_number: row.invoice_number, purchase_return: row }, 201);
    }

    // POST /api/returns/purchase/{ref}/cancel — the same `PurchaseController::cancel` the inward
    // bills use: a second void is a no-op that keeps the note's number.
    const returnCancelDoor = path.match(/^\/api\/returns\/purchase\/([^/]+)\/cancel$/);
    if (returnCancelDoor && method === "POST") {
      const row = find(decodeURIComponent(returnCancelDoor[1]));
      if (!row) {
        return json({ success: false, message: "Purchase bill not found." }, 404);
      }
      if (String(row.status) === "cancelled") {
        return json({ success: true, purchase: row });
      }

      row.status = "cancelled";
      row.cancel_reason = String(body?.reason ?? "Cancelled at the till");

      return json({ success: true, purchase: row });
    }

    // GET /api/purchase-orders — `TillPurchaseOrderController::index`. Orders share the `purchases`
    // table under their own module keys, and the till keeps no copy of the book.
    if (path === "/api/purchase-orders" && method === "GET") {
      let rows = held.filter((row) => ORDER_KEYS.includes(String(row.module_key ?? "")));
      const term = String(query.search ?? "").trim().toLowerCase();
      if (term) {
        rows = rows.filter((row) =>
          [row.invoice_number, row.supplier_name].some((value) => String(value ?? "").toLowerCase().includes(term)),
        );
      }
      const sorted = [...rows].sort(
        (a, b) =>
          String(b.invoice_date ?? "").localeCompare(String(a.invoice_date ?? "")) || Number(b.id) - Number(a.id),
      );

      return json({ success: true, data: sorted.slice(0, 500).map(presentOrder) });
    }

    // POST /api/purchase-orders — the store numbers the order from its own PO/PRQ book, prices the
    // lines, and files the row; a replay of the till's own key answers with the row it filed.
    if (path === "/api/purchase-orders" && method === "POST") {
      const payload = body ?? {};
      const lines = Array.isArray(payload.items) ? (payload.items as PurchaseRow[]) : [];
      if (lines.length === 0) {
        return json(
          { message: "The given data was invalid.", errors: { items: ["The items field is required."] } },
          422,
        );
      }

      const replay = payload.external_id ? find(payload.external_id) : undefined;
      if (replay && ORDER_KEYS.includes(String(replay.module_key))) {
        return json({ success: true, replayed: true, purchase_order: presentOrder(replay) }, 201);
      }

      const moduleKey = payload.module_key === "pr" || payload.module_key === "order" ? "order" : "purchase_order";
      const named = String(payload.supplier_id ?? "").trim();
      let supplierId: unknown = null;
      if (named !== "") {
        const party = resolveParty(parties, named);
        if (!party && /^\d+$/.test(named)) {
          return json(
            {
              message: "The given data was invalid.",
              errors: { supplier_id: ["This supplier does not belong to this store."] },
            },
            422,
          );
        }
        // An order is real even when the party is not in the master yet, so it stays filed by name.
        supplierId = party?.id ?? null;
      }

      const resolved: PurchaseRow[] = [];
      let goods = 0;
      let tax = 0;
      for (let idx = 0; idx < lines.length; idx += 1) {
        const line = lines[idx];
        const product = resolveProduct(products, String(line.product_id ?? ""));
        if (!product) {
          return json(
            {
              message: "The given data was invalid.",
              errors: {
                [`items.${idx}.product_id`]: [
                  `Product "${line.product_name ?? line.product_id}" does not belong to this store.`,
                ],
              },
              line: idx + 1,
            },
            422,
          );
        }

        const qty = round2(Number(line.ordered_qty ?? 0));
        if (!(qty >= 0.01)) {
          return json(
            {
              message: "The given data was invalid.",
              errors: { [`items.${idx}.ordered_qty`]: ["The ordered qty must be at least 0.01."] },
              line: idx + 1,
            },
            422,
          );
        }

        const rate = round2(Number(line.purchase_rate ?? 0));
        const gst = Number(line.gst_percent ?? product.gst_percent ?? 0);
        const taxable = round2(qty * rate);
        const lineTax = round2((taxable * gst) / 100);
        goods = round2(goods + taxable);
        tax = round2(tax + lineTax);

        resolved.push({
          id: idx + 1,
          product_id: product.id,
          product_name: product.name,
          hsn_code: line.hsn_code ?? null,
          batch_no: "",
          expiry_date: null,
          qty,
          received_qty: 0,
          pack_qty: qty,
          loose_qty: 0,
          units_per_pack: 1,
          purchase_rate: rate,
          gst_percent: gst,
          taxable_amount: taxable,
          tax_amount: lineTax,
          total_amount: round2(taxable + lineTax),
        });
      }

      const number = `${moduleKey === "order" ? prSeries : poSeries}${String(
        moduleKey === "order" ? ++prDrawn : ++poDrawn,
      ).padStart(4, "0")}`;
      const row = add({
        external_id: payload.external_id ?? null,
        module_key: moduleKey,
        supplier_id: supplierId,
        supplier_name: payload.supplier_name,
        supplier_gstin: payload.supplier_gstin ?? null,
        invoice_number: number,
        document_number: number,
        po_number: number,
        invoice_date: payload.po_date ?? today(),
        po_date: payload.po_date ?? today(),
        expected_delivery_date: payload.expected_delivery_date ?? null,
        subtotal: goods,
        tax_total: tax,
        grand_total: round2(goods + tax),
        total_amount: round2(goods + tax),
        paid_amount: 0,
        status: payload.status ?? (moduleKey === "order" ? "draft" : "pending"),
        notes: payload.notes ?? null,
        counter_code: COUNTER_CODE,
        items: resolved,
      });

      return json({ success: true, message: "Purchase order filed.", purchase_order: presentOrder(row) }, 201);
    }

    // GET /api/till/masters/parties — `TillMasterController::parties`: the store's party book by
    // kind, narrowed on a prefix of the columns a cashier types, answered ordered by name.
    if (path === "/api/till/masters/parties" && method === "GET") {
      let rows = [...parties];
      if (query.type) rows = rows.filter((row) => String(row.type) === query.type);
      if (query.q) {
        const needle = query.q.toLowerCase();
        rows = rows.filter((row) =>
          ["name", "phone", "gstin", "reg_no"].some((column) => String(row[column] ?? "").toLowerCase().startsWith(needle)),
        );
      }
      rows.sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")));

      const pageSize = Number(query.page_size ?? 1000) || 1000;
      const page = Number(query.page ?? 1) || 1;

      return json({
        success: true,
        parties: rows.slice((page - 1) * pageSize, page * pageSize),
        total_count: rows.length,
        page,
        page_size: pageSize,
        took_ms: 1,
      });
    }

    // POST /api/till/masters/parties — the store authors the row and answers with its own id; a
    // party opens on the balance the panel was given.
    if (path === "/api/till/masters/parties" && method === "POST") {
      const payload = body ?? {};
      const row = partyRow({
        ...payload,
        id: nextId(parties),
        current_balance: round2(money(payload.opening_balance)),
        version: 1,
      });
      parties.push(row);

      return json(row, 201);
    }

    // The party's edit and withdrawal: the store deactivates a row documents still name rather than
    // deleting the account out from under its bills.
    const partyEdit = path.match(/^\/api\/till\/masters\/parties\/([^/]+)$/);
    if (partyEdit && (method === "PUT" || method === "DELETE")) {
      const existing = resolveParty(parties, decodeURIComponent(partyEdit[1]));
      if (!existing) return json({ message: "No query results for model [Party]." }, 404);

      const row =
        method === "DELETE"
          ? { ...existing, is_active: false }
          : { ...existing, ...(body ?? {}), id: existing.id, version: money(existing.version, 0) + 1 };
      parties.splice(parties.indexOf(existing), 1, row);

      return json(row);
    }

    // GET /api/till/masters/parties/{key}/ledger — `TillMasterController::partyLedger`: the party is
    // named by its row id or by the external key the till's directory holds, and the credit period
    // the panel set in `meta` travels with the header.
    const ledgerDoor = path.match(/^\/api\/till\/masters\/parties\/([^/]+)\/ledger$/);
    if (ledgerDoor && method === "GET") {
      const key = decodeURIComponent(ledgerDoor[1]);
      const party = resolveParty(parties, key);
      if (!party) {
        return json(
          { success: false, error: "PARTY_NOT_FOUND", message: `This store has no party "${key}" to keep a ledger for.` },
          404,
        );
      }

      const meta = (party.meta ?? {}) as PurchaseRow;
      const creditDays = meta.credit_period_days;
      const rows = supplierStatement(party, held, payments);
      const opening = round2(money(party.opening_balance));

      return json({
        success: true,
        party: {
          id: Number(party.id),
          external_id: party.external_id ?? null,
          name: party.name,
          type: party.type ?? "supplier",
          phone: party.phone ?? null,
          gstin: party.gstin ?? null,
          opening_balance: opening,
          current_balance: round2(money(party.current_balance)),
          credit_period_days:
            creditDays === undefined || creditDays === null ? null : Number(creditDays),
        },
        opening_balance: opening,
        closing_balance: rows.length ? Number(rows[rows.length - 1].running_balance) : opening,
        rows,
      });
    }

    // POST /api/payments/supplier — `AdminTransactionController::storeSupplierPayment`: the store
    // numbers the receipt, settles the bills it names, and moves the supplier's own balance. An
    // allocation bigger than what still stands on a bill fails the whole payment.
    if (path === "/api/payments/supplier" && method === "POST") {
      const payload = body ?? {};
      const party = resolveParty(parties, String(payload.supplier_id ?? ""));
      if (!party) {
        return json(
          { message: "The given data was invalid.", errors: { supplier_id: ["The selected supplier is not a party of this store."] } },
          422,
        );
      }

      const replay = payload.external_id
        ? payments.find((row) => String(row.external_id ?? "") === String(payload.external_id))
        : undefined;
      if (replay) {
        return json({ success: true, replayed: true, payment: replay, new_balance: money(party.current_balance) });
      }

      const amount = round2(money(payload.amount));
      const applied: PurchaseRow[] = [];
      let remaining = amount;
      for (const line of (payload.allocations as PurchaseRow[] | undefined) ?? []) {
        const bill = held.find((row) => String(row.id) === String(line.purchase_id ?? line.document_id ?? ""));
        if (!bill) {
          return json({ success: false, message: "The purchase being allocated to does not exist in this store." }, 422);
        }

        const wanted = round2(money(line.amount));
        const outstanding = round2(Math.max(0, money(bill.grand_total) - money(bill.paid_amount)));
        if (wanted > outstanding + 0.005) {
          return json(
            {
              success: false,
              message: `Allocation of ₹${wanted.toFixed(2)} exceeds the ₹${outstanding.toFixed(2)} still open on ${
                bill.invoice_number ?? `document #${bill.id}`
              }.`,
            },
            422,
          );
        }

        const settled = round2(Math.min(wanted, outstanding, remaining));
        if (settled <= 0) continue;
        bill.paid_amount = round2(money(bill.paid_amount) + settled);
        applied.push({
          id: 900 + applied.length,
          document_type: "purchase",
          document_id: Number(bill.id),
          document_number: bill.invoice_number,
          amount: settled,
        });
        remaining = round2(remaining - settled);
      }

      const payment = paymentRow({
        ...payload,
        id: nextId(payments),
        supplier_id: Number(party.id),
        amount,
        payment_date: String(payload.payment_date ?? today()).slice(0, 10),
        document_number: `${paySeries}${String(++payDrawn).padStart(4, "0")}`,
        allocations: applied,
      });
      party.current_balance = round2(money(party.current_balance) - amount);
      payment.new_balance = party.current_balance;
      payments.push(payment);

      return json(
        {
          success: true,
          payment,
          new_balance: party.current_balance,
          allocations: applied,
          allocated_amount: round2(applied.reduce((sum, row) => sum + money(row.amount), 0)),
          unallocated_amount: remaining,
        },
        201
      );
    }

    // GET /api/till/purchases/last-inward — the newest inward line the store has for a product.
    if (path === "/api/till/purchases/last-inward" && method === "GET") {
      const none = json({ success: true, last: null });
      const product = resolveProduct(products, String(query.product_id ?? ""));
      if (!product) return none;

      const supplier = query.supplier_id ? resolveParty(parties, query.supplier_id) : undefined;
      if (query.supplier_id && !supplier) return none;

      const candidates = held
        .filter((row) => inModule(row, "purchases"))
        .filter((row) => !RETURN_KEYS.includes(String(row.module_key ?? "purchase")))
        .filter((row) => String(row.status) !== "cancelled")
        .filter((row) => (supplier ? String(row.supplier_id) === String(supplier.id) : true))
        .flatMap((row) =>
          (row.items as PurchaseRow[])
            .filter((line) => String(line.product_id) === String(product.id) && line.purchase_rate !== null)
            .map((line) => ({ row, line })),
        )
        .sort(
          (a, b) =>
            String(b.row.invoice_date ?? "").localeCompare(String(a.row.invoice_date ?? "")) ||
            Number(b.row.id) - Number(a.row.id),
        );

      if (candidates.length === 0) return none;
      const { row, line } = candidates[0];

      return json({
        success: true,
        last: {
          item_id: line.id,
          purchase_id: row.id,
          external_id: row.external_id ?? null,
          purchase_number: row.document_number ?? row.invoice_number,
          supplier_invoice_no: row.supplier_invoice_no ?? row.invoice_number,
          purchase_date: String(row.invoice_date).slice(0, 10),
          supplier_id: row.supplier_id ?? null,
          supplier_name: row.supplier_name,
          product_id: line.product_id,
          product_name: line.product_name,
          hsn_code: line.hsn_code ?? null,
          batch_no: line.batch_no ?? null,
          expiry_date: line.expiry_date ?? null,
          pack_qty: money(line.pack_qty),
          loose_qty: money(line.loose_qty),
          units_per_pack: money(line.units_per_pack, 1),
          purchase_rate: round2(money(line.purchase_rate)),
          mrp: line.mrp === null || line.mrp === undefined ? null : round2(money(line.mrp)),
          selling_rate: line.selling_rate === null || line.selling_rate === undefined ? null : round2(money(line.selling_rate)),
          ptr: line.ptr === null || line.ptr === undefined ? null : round2(money(line.ptr)),
          pts: line.pts === null || line.pts === undefined ? null : round2(money(line.pts)),
          ptss: line.ptss === null || line.ptss === undefined ? null : round2(money(line.ptss)),
          discount_type: line.discount_type ?? null,
          discount_percent: round2(money(line.discount_percent)),
          discount_amount: round2(money(line.discount_amount)),
          gst_percent: round2(money(line.gst_percent)),
          effective_unit_cost: line.effective_unit_cost === null ? null : round2(money(line.effective_unit_cost)),
        },
      });
    }

    // PUT + cancel + single read all name the bill by the till's key or the store's row id.
    const billDoor = path.match(/^\/api\/purchases\/([^/]+)(\/cancel)?$/);
    if (billDoor) {
      const row = find(decodeURIComponent(billDoor[1]));
      if (!row) {
        return json({ success: false, error: "PURCHASE_NOT_FOUND", message: "This store has no inward bill." }, 404);
      }

      if (billDoor[2] && method === "POST") {
        if (String(row.status) === "cancelled") return json({ success: true, purchase: row });

        row.status = "cancelled";
        row.cancel_reason = String(body?.reason ?? "Cancelled at the till");
        row.paid_amount = money(row.paid_amount);

        return json({ success: true, purchase: row });
      }

      if (method === "PUT") {
        if (String(row.status) === "cancelled") {
          return json({ message: "The given data was invalid.", errors: { status: ["A cancelled purchase bill cannot be revised."] } }, 422);
        }
        const payload = body ?? {};
        if (Array.isArray(payload.lines) && payload.lines.length) {
          const priced = (payload.lines as PurchaseRow[]).map((line, idx) =>
            purchaseLine({ ...line, id: row.items.length ? Math.max(...row.items.map((i: PurchaseRow) => Number(i.id))) + idx + 1 : idx + 1 }),
          );
          const goods = priced.reduce((sum, line) => sum + money(line.taxable_amount), 0);
          const tax = priced.reduce((sum, line) => sum + money(line.tax_amount), 0);
          row.items = priced;
          row.subtotal = round2(goods);
          row.tax_total = round2(tax + money(row.charge_tax ?? 0));
          row.grand_total = round2(goods + tax + money(payload.round_off));
        }
        if (payload.invoice_number !== undefined) {
          row.supplier_invoice_no = payload.invoice_number;
          row.invoice_number = payload.invoice_number;
        }
        if (payload.invoice_date !== undefined) row.invoice_date = String(payload.invoice_date).slice(0, 10);
        if (payload.notes !== undefined) row.notes = payload.notes;
        // The store's document number never changes on an edit.
        row.version = money(row.version, 0) + 1;

        return json({ success: true, purchase: row });
      }

      if (method === "GET") return json({ data: row });
    }

    if (options.otherwise) return options.otherwise(input, init);

    return json({ message: `Unhandled test door: ${method} ${path}` }, 500);
  });

  return {
    fetch: fetchMock as unknown as PurchaseServer["fetch"],
    calls,
    purchases: held,
    parties,
    payments,
    find,
    add,
    sent(method, pathLike) {
      return calls.filter(
        (call) =>
          call.method === method.toUpperCase() &&
          (!pathLike || (typeof pathLike === "string" ? call.path.includes(pathLike) : pathLike.test(call.path))),
      );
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
