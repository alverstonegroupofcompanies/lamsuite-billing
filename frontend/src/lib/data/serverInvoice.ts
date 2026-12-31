import { apiRequest, type ApiRequestOptions } from "./transport";
import { toStoreDateString } from "../dateTimeUtils";
import type { InvoiceRecord } from "../billing/invoiceManagementService";

/**
 * T3.2 — the ledgers a filed bill charged are the server's rows.
 *
 * The till sends `charges[]` with the bill and keeps no priced copy of its own: the
 * engine ran on the server, so the server's figures are the ones the GST return
 * files and the ones an edit has to start from. The bill is named by whatever key
 * this till holds for it (its own id, the number, or the durable external id) and
 * the store comes from the token, so one till cannot read another's bill.
 */
export interface ServerChargeAllocation {
  invoice_item_id: string;
  basis_amount: number;
  basis_share: number;
  allocated_amount: number;
  is_remainder_paisa: boolean;
}

export interface ServerInvoiceCharge {
  id: string;
  external_id: string | null;
  seq: number;
  head_code: string;
  head_name: string;
  note: string | null;
  amount: number;
  gst_percent: number;
  cess_percent: number;
  taxable_amount: number;
  total_amount: number;
  spread_method: string;
  include_in_assessable: boolean;
  place_of_supply: string | null;
  sac_code: string | null;
  source: "manual" | "return_reversal";
  allocations: ServerChargeAllocation[];
}

export interface InvoiceReadDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
  /** The store's own clock, so a bill keeps the date the counter struck it on. */
  timeZone?: string;
}

function asCharge(row: Record<string, unknown>): ServerInvoiceCharge {
  const allocations = Array.isArray(row.allocations) ? (row.allocations as Record<string, unknown>[]) : [];

  return {
    id: String(row.id ?? row.external_id ?? ""),
    external_id: row.external_id === null || row.external_id === undefined ? null : String(row.external_id),
    seq: Number(row.seq ?? 0),
    head_code: String(row.head_code ?? ""),
    head_name: String(row.head_name ?? row.head_code ?? ""),
    note: (row.note as string | undefined) ?? null,
    amount: Number(row.amount ?? 0),
    gst_percent: Number(row.gst_percent ?? 0),
    cess_percent: Number(row.cess_percent ?? 0),
    taxable_amount: Number(row.taxable_amount ?? 0),
    total_amount: Number(row.total_amount ?? 0),
    spread_method: String(row.spread_method ?? "value"),
    include_in_assessable: Boolean(row.include_in_assessable),
    place_of_supply: (row.place_of_supply as string | undefined) ?? null,
    sac_code: (row.sac_code as string | undefined) ?? null,
    source: String(row.source ?? "manual") === "return_reversal" ? "return_reversal" : "manual",
    allocations: allocations.map((a) => ({
      invoice_item_id: String(a.invoice_item_id ?? ""),
      basis_amount: Number(a.basis_amount ?? 0),
      basis_share: Number(a.basis_share ?? 0),
      allocated_amount: Number(a.allocated_amount ?? 0),
      is_remainder_paisa: Boolean(a.is_remainder_paisa),
    })),
  };
}

/** A bill with no ledgers is an empty list, not a missing table. */
export async function readInvoiceCharges(invoiceId: string, deps: InvoiceReadDeps = {}): Promise<ServerInvoiceCharge[]> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: `/api/invoices/${encodeURIComponent(invoiceId)}`,
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  const charges = response.body?.charges;

  return Array.isArray(charges) ? charges.map((row) => asCharge(row as Record<string, unknown>)).sort((a, b) => a.seq - b.seq) : [];
}

/**
 * T3.3 — the bills register. One page of the store's bills, asked for with the window
 * and the filters the cashier set.
 *
 * Nothing here names a store: the counter's token is the store (R12). A store that
 * cannot answer is a failed load rather than the till's own cache, because a register
 * that quietly falls back shows bills the store may never have taken.
 */
export interface BillFilters {
  page?: number;
  perPage?: number;
  startDate?: string;
  endDate?: string;
  status?: string;
  paymentMode?: string;
  search?: string;
  counterCode?: string;
  module?: "invoices" | "credit_notes";
  updatedSince?: string;
  /** The store's own clock, so a bill struck at 23:45 IST stays on its own date. */
  timeZone?: string;
}

export interface BillList {
  bills: InvoiceRecord[];
  total: number;
  lastPage: number;
  totalStoreBills: number;
}

function asPayments(raw: unknown): InvoiceRecord["payments"] {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;

  return raw.map((p, idx) => {
    const row = p as Record<string, unknown>;

    return {
      id: String(row.id ?? idx),
      invoice_id: String(row.invoice_id ?? ""),
      store_id: row.store_id ? String(row.store_id) : undefined,
      counter_id: row.counter_id ? String(row.counter_id) : undefined,
      counter_code: (row.counter_code as string | undefined) ?? undefined,
      payment_mode: String(row.payment_mode ?? row.mode ?? "Cash"),
      amount: Number(row.amount) || 0,
      reference_no: (row.reference_no as string | undefined) ?? undefined,
      status: String(row.status ?? "received"),
      extra_fields:
        typeof row.extra_fields === "string"
          ? row.extra_fields
          : row.extra_fields
            ? JSON.stringify(row.extra_fields)
            : undefined,
      notes: (row.notes as string | undefined) ?? undefined,
      received_by: (row.received_by as string | undefined) ?? undefined,
      created_at: row.created_at ? new Date(String(row.created_at)).getTime() : Date.now(),
      updated_at: row.updated_at ? new Date(String(row.updated_at)).getTime() : Date.now(),
    };
  }) as InvoiceRecord["payments"];
}

function asBill(row: Record<string, unknown>, timeZone?: string): InvoiceRecord {
  const text = (key: string): string => (row[key] === null || row[key] === undefined ? "" : String(row[key]));
  const num = (key: string): number => (row[key] === null || row[key] === undefined ? 0 : Number(row[key]) || 0);
  const opt = (key: string): number | undefined =>
    row[key] === null || row[key] === undefined ? undefined : Number(row[key]) || 0;
  const flag = (key: string): boolean | undefined =>
    row[key] === null || row[key] === undefined ? undefined : Boolean(row[key]);

  return {
    id: String(row.id ?? text("external_id")),
    server_id: Number.isFinite(Number(row.id)) ? Number(row.id) : undefined,
    external_id: row.external_id === null || row.external_id === undefined ? undefined : String(row.external_id),
    store_id: row.store_id === null || row.store_id === undefined ? undefined : String(row.store_id),
    module_key: text("module_key") || "invoice",
    invoice_number: text("invoice_number"),
    invoice_date: toStoreDateString(text("invoice_date"), timeZone),
    customer_id: text("customer_id") || undefined,
    customer_name: text("customer_name") || "Walk-in Customer",
    customer_phone: text("customer_phone") || text("phone"),
    customer_gstin: text("customer_gstin"),
    customer_address:
      row.customer && typeof row.customer === "object" && (row.customer as Record<string, unknown>).address
        ? String((row.customer as Record<string, unknown>).address)
        : text("customer_address") || undefined,
    place_of_supply: text("place_of_supply") || undefined,
    tax_type: text("tax_type") || undefined,
    subtotal: num("subtotal"),
    discount_total: num("discount_total"),
    tax_total: num("tax_total"),
    cgst_total: num("cgst_total"),
    sgst_total: num("sgst_total"),
    igst_total: num("igst_total"),
    cess_total: num("cess_total"),
    round_off: num("round_off"),
    grand_total: num("grand_total"),
    paid_amount: row.paid_amount === null || row.paid_amount === undefined ? num("grand_total") : num("paid_amount"),
    payment_mode: text("payment_mode") || "Cash",
    payment_status: (text("payment_status") as InvoiceRecord["payment_status"]) || undefined,
    payments: asPayments(row.payments),
    status: (text("status") || "issued") as InvoiceRecord["status"],
    cancel_reason: text("cancel_reason") || undefined,
    is_revised: row.is_revised === null || row.is_revised === undefined ? undefined : Boolean(row.is_revised),
    inter_store_status: text("inter_store_status") || undefined,
    inter_store_to_store: text("inter_store_to_store") || undefined,
    inter_store_document_id: Number(row.inter_store_document_id) > 0 ? Number(row.inter_store_document_id) : undefined,
    user_counter: text("counter_code") ? `Counter ${text("counter_code")}` : text("user_counter") || "Counter 01",
    patient_name: text("patient_name") || undefined,
    doctor_name: text("doctor_name") || undefined,
    doctor_reg_no: text("doctor_reg_no") || undefined,
    notes: text("notes") || undefined,
    irn: text("irn") || undefined,
    irn_ack_no: text("irn_ack_no") || undefined,
    irn_ack_date: text("irn_ack_date") || undefined,
    irn_qr: text("irn_qr") || undefined,
    irn_status: text("irn_status") || undefined,
    irn_cancelled_at: text("irn_cancelled_at") || undefined,
    irn_cancel_reason: text("irn_cancel_reason") || undefined,
    irn_error: text("irn_error") || undefined,
    irn_status_effective: text("irn_status_effective") || undefined,
    irn_applicable: flag("irn_applicable"),
    ewb_number: text("ewb_number") || undefined,
    ewb_date: text("ewb_date") || undefined,
    ewb_valid_until: text("ewb_valid_until") || undefined,
    ewb_status: text("ewb_status") || undefined,
    ewb_status_effective: text("ewb_status_effective") || undefined,
    ewb_applicable: flag("ewb_applicable"),
    taxable_subtotal: opt("taxable_subtotal"),
    created_at: row.created_at ? new Date(String(row.created_at)).getTime() : undefined,
    updated_at: row.updated_at ? new Date(String(row.updated_at)).getTime() : undefined,
  } as InvoiceRecord;
}

export async function listBills(filters: BillFilters = {}, deps: InvoiceReadDeps = {}): Promise<BillList> {
  const params = new URLSearchParams();
  const set = (key: string, value: unknown) => {
    const text = value === null || value === undefined ? "" : String(value).trim();
    if (text && text.toLowerCase() !== "all") params.set(key, text);
  };

  set("page", filters.page ?? 1);
  set("per_page", filters.perPage ?? 50);
  set("start_date", filters.startDate);
  set("end_date", filters.endDate);
  set("status", filters.status);
  set("payment_mode", filters.paymentMode);
  set("search", filters.search);
  set("counter_code", filters.counterCode);
  set("module", filters.module);
  set("updated_since", filters.updatedSince);

  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: `/api/invoices?${params.toString()}`,
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  const rows = Array.isArray(response.body?.data) ? (response.body.data as Record<string, unknown>[]) : [];

  return {
    bills: rows.map((row) => asBill(row, filters.timeZone)),
    total: Number(response.body?.total ?? rows.length),
    lastPage: Number(response.body?.last_page ?? 1),
    totalStoreBills: Number(response.body?.total_store_invoices ?? rows.length),
  };
}

/** A bill with the goods lines it was sold on, which is what a return or a debit note is priced off. */
export type PartyBill = InvoiceRecord & { lines: ServerBillLine[] };

/**
 * T3.3 — the bills one party took delivery of, lines included.
 *
 * The debit note screen allocates a complaint against these and the party ledger lists them; both
 * used to read the till's own copies of `invoices` and `invoice_items`, where a bill sold at another
 * counter did not exist. The store keeps the party on the bill, so one filter asks for them, and its
 * answer already carries the lines — a screen need not read each bill again to price a return.
 */
export async function listPartyBills(
  customerId: string,
  filters: { module?: "invoices" | "credit_notes" } & InvoiceReadDeps = {}
): Promise<PartyBill[]> {
  if (!customerId) return [];
  const bills: PartyBill[] = [];

  for (let page = 1; ; page += 1) {
    const response = await apiRequest<Record<string, unknown>>({
      method: "GET",
      path: "/api/invoices",
      query: { customer_id: customerId, module: filters.module, per_page: 200, page },
      timeoutMs: filters.timeoutMs ?? 15000,
      fetchFn: filters.fetchFn,
      identity: filters.identity,
    });

    const rows = Array.isArray(response.body?.data) ? (response.body.data as Record<string, unknown>[]) : [];
    for (const row of rows) {
      const bill = asBill(row, filters.timeZone);
      const items = Array.isArray(row.items) ? (row.items as Record<string, unknown>[]) : [];
      bills.push({ ...bill, lines: items.map((item) => asLine(item, bill.id)) });
    }

    const lastPage = Number(response.body?.last_page ?? 1) || 1;
    if (rows.length === 0 || page >= lastPage) break;
  }

  return bills;
}

/**
 * T3.3 — one bill as the store filed it: its lines, its tenders, the ledgers on it
 * and the trail of every change the store made.
 *
 * The edit screen used to read all of this off the till's own cached rows, and a bill
 * the till had never cached had no detail at all. A bill the store has not filed is a
 * `ServerRefusal` from the door, which the caller shows as "no such bill"; a store that
 * does not answer is a `TransportError`, which is not the same thing and is not a blank
 * drawer.
 */
export interface ServerBillLine {
  id: string;
  invoice_id: string;
  product_id: string;
  product_name: string;
  hsn_code: string | null;
  batch_no: string;
  expiry_date: string | null;
  qty: number;
  loose_qty: number;
  free_qty: number;
  free_loose_qty: number;
  units_per_pack: number;
  rate_basis?: string;
  unit_price: number;
  mrp: number | null;
  discount_percent: number;
  discount_amount: number;
  taxable_amount: number;
  gst_percent: number;
  cess_percent: number;
  tax_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  cess_amount: number;
  total_amount: number;
}

export interface ServerBillHistoryEntry {
  action: "revised" | "cancelled";
  at: string | null;
  actor: string | null;
  reason: string | null;
  summary: string | null;
  old_total: number | null;
  new_total: number | null;
  counter_code: string | null;
  approval_id: string | null;
  approval_mode: string | null;
}

export interface ServerBillDetail {
  bill: InvoiceRecord;
  items: ServerBillLine[];
  charges: ServerInvoiceCharge[];
  history: ServerBillHistoryEntry[];
}

function asLine(row: Record<string, unknown>, invoiceId: string): ServerBillLine {
  const num = (key: string): number => Number(row[key] ?? 0) || 0;
  const text = (key: string): string => (row[key] === null || row[key] === undefined ? "" : String(row[key]));

  return {
    id: text("id"),
    invoice_id: text("invoice_id") || invoiceId,
    product_id: text("product_id"),
    product_name: text("product_name"),
    hsn_code: text("hsn_code") || null,
    batch_no: text("batch_no") || "NO_BATCH",
    expiry_date: text("expiry_date") || null,
    qty: num("qty"),
    loose_qty: num("loose_qty"),
    free_qty: num("free_qty"),
    free_loose_qty: num("free_loose_qty"),
    units_per_pack: num("units_per_pack") || 1,
    rate_basis: text("rate_basis"),
    unit_price: num("unit_price"),
    mrp: row.mrp === null || row.mrp === undefined ? null : num("mrp"),
    discount_percent: num("discount_percent"),
    discount_amount: num("discount_amount"),
    taxable_amount: num("taxable_amount"),
    gst_percent: num("gst_percent"),
    cess_percent: num("cess_percent"),
    tax_amount: num("tax_amount"),
    cgst_amount: num("cgst_amount"),
    sgst_amount: num("sgst_amount"),
    igst_amount: num("igst_amount"),
    cess_amount: num("cess_amount"),
    total_amount: num("total_amount"),
  };
}

function asHistory(row: Record<string, unknown>): ServerBillHistoryEntry {
  const action = String(row.action ?? "");

  return {
    action: action === "cancelled" ? "cancelled" : "revised",
    at: row.at === null || row.at === undefined ? null : String(row.at),
    actor: row.actor === null || row.actor === undefined ? null : String(row.actor),
    reason: row.reason === null || row.reason === undefined ? null : String(row.reason),
    summary: row.summary === null || row.summary === undefined ? null : String(row.summary),
    old_total: row.old_total === null || row.old_total === undefined ? null : Number(row.old_total),
    new_total: row.new_total === null || row.new_total === undefined ? null : Number(row.new_total),
    counter_code: row.counter_code === null || row.counter_code === undefined ? null : String(row.counter_code),
    approval_id: row.approval_id === null || row.approval_id === undefined ? null : String(row.approval_id),
    approval_mode: row.approval_mode === null || row.approval_mode === undefined ? null : String(row.approval_mode),
  };
}

export async function readInvoice(invoiceId: string, deps: InvoiceReadDeps = {}): Promise<ServerBillDetail> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: `/api/invoices/${encodeURIComponent(invoiceId)}`,
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  const row = (response.body?.invoice ?? response.body) as Record<string, unknown>;
  const bill = asBill(row, deps.timeZone);
  const rawItems = Array.isArray(row.items) ? (row.items as Record<string, unknown>[]) : [];
  const rawHistory = Array.isArray(row.history) ? (row.history as Record<string, unknown>[]) : [];
  const rawCharges = Array.isArray(row.charges) ? (row.charges as Record<string, unknown>[]) : [];

  return {
    bill: {
      ...bill,
      // The store's own trail is what makes a bill revised: the till no longer marks it so.
      is_revised: rawHistory.some((entry) => String(entry.action ?? "") === "revised") || Boolean(row.is_revised),
    },
    items: rawItems.map((item) => asLine(item, bill.id)),
    charges: rawCharges.map((charge) => asCharge(charge)).sort((a, b) => a.seq - b.seq),
    history: rawHistory.map(asHistory),
  };
}

