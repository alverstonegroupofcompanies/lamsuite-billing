import { apiRequest, ServerRefusal, type ApiRequestOptions } from "./transport";

/**
 * T3.3 — the customer debit note register, read from the store that keeps it (ONL-001).
 *
 * The list door answers with the store's newest 500 notes, so a screen that has to reopen one — to
 * edit, approve, issue or settle it — asks for that note by itself instead of paging the register
 * and hoping it is still in the window. Nothing here names a store: the counter's token is the
 * store, and another branch's note is a 404 rather than somebody else's document.
 */

export interface DebitNoteReadDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
}

export interface DebitNoteQuery {
  status?: string;
  customerId?: string;
  search?: string;
}

/** The register as the store holds it, narrowed by the filters the cashier set. */
export async function listDebitNotes(
  query: DebitNoteQuery = {},
  deps: DebitNoteReadDeps = {}
): Promise<Record<string, any>[]> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/customer-debit-notes",
    query: {
      status: query.status && query.status !== "all" ? query.status : undefined,
      customer_id: query.customerId,
      search: query.search?.trim() || undefined,
    },
    timeoutMs: deps.timeoutMs ?? 15000,
    fetchFn: deps.fetchFn,
    identity: deps.identity,
  });

  const rows = response.body?.debit_notes;

  return Array.isArray(rows) ? (rows as Record<string, any>[]) : [];
}

/**
 * One note, asked for by its row id, by the number the cashier read on it, or by the key the till
 * filed it under. A note the store does not have is `null`; a store that will not answer throws.
 */
export async function readDebitNote(
  ref: string,
  deps: DebitNoteReadDeps = {}
): Promise<Record<string, any> | null> {
  try {
    const response = await apiRequest<Record<string, unknown>>({
      method: "GET",
      path: `/api/customer-debit-notes/${encodeURIComponent(ref)}`,
      timeoutMs: deps.timeoutMs ?? 15000,
      fetchFn: deps.fetchFn,
      identity: deps.identity,
    });

    return (response.body?.debit_note as Record<string, any>) ?? null;
  } catch (error) {
    if (error instanceof ServerRefusal && error.status === 404) return null;
    throw error;
  }
}
