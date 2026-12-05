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
    place_of_supply: text("place_of_supply") || undefined,
    tax_type: text("tax_type") || undefined,
    subtotal: num("subtotal"),
    taxable_subtotal: row.taxable_subtotal === null || row.taxable_subtotal === undefined ? undefined : num("taxable_subtotal"),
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
    user_counter: text("counter_code") ? `Counter ${text("counter_code")}` : text("user_counter") || "Counter 01",
    patient_name: text("patient_name") || undefined,
    doctor_name: text("doctor_name") || undefined,
    doctor_reg_no: text("doctor_reg_no") || undefined,
    notes: text("notes") || undefined,
    irn: text("irn") || undefined,
    irn_ack_no: text("irn_ack_no") || undefined,
    irn_qr: text("irn_qr") || undefined,
    irn_status: text("irn_status") || undefined,
    ewb_number: text("ewb_number") || undefined,
    ewb_status: text("ewb_status") || undefined,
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
