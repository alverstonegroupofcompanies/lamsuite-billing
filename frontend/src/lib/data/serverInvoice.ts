import { apiRequest, type ApiRequestOptions } from "./transport";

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
