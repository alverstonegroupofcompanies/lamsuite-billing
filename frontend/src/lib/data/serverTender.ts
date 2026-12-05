import { apiRequest, type ApiRequestOptions } from "./transport";

/**
 * T3.2 — a tender reference is a store fact. Whether this cheque, UTR or bank
 * reference was already taken in is answered by the server over every counter's
 * bills, because the till's own copy only ever held one counter's worth.
 */
export interface PaymentReferenceUser {
  reference_no: string;
  status: string;
  invoice_number: string;
  invoice_date: string | null;
  amount: number;
}

export interface PaymentReferenceUsage {
  used: boolean;
  used_by: PaymentReferenceUser[];
}

export interface TenderReadDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
}

function asUser(row: Record<string, unknown>): PaymentReferenceUser {
  return {
    reference_no: String(row.reference_no ?? ""),
    status: String(row.status ?? ""),
    invoice_number: String(row.invoice_number ?? ""),
    invoice_date: row.invoice_date === null || row.invoice_date === undefined ? null : String(row.invoice_date),
    amount: Number(row.amount ?? 0),
  };
}

export async function readPaymentReferenceUsage(
  reference: string,
  deps: TenderReadDeps = {},
): Promise<PaymentReferenceUsage> {
  const question = (reference || "").trim();
  if (!question) return { used: false, used_by: [] };

  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/payments/reference-usage",
    query: { reference: question },
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  const rows = response.body?.used_by;

  return {
    used: response.body?.used === true,
    used_by: Array.isArray(rows) ? rows.map((row) => asUser(row as Record<string, unknown>)) : [],
  };
}
