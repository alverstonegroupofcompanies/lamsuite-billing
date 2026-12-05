import { apiRequest, type ApiRequestOptions } from "./transport";
import type { Command, DocumentKind, ServerDocument, WriteResolution } from "./types";

/**
 * ONL-001 — one function per command kind, each naming the live door it writes.
 *
 * A save is only "saved" when the server said so: the reply is read for the
 * document it actually committed (its number, its totals, its stock effect),
 * never assembled from what the screen was previewing.
 */

interface Door {
  method: ApiRequestOptions["method"];
  path: string | ((payload: Record<string, unknown>) => string);
}

const DOORS: Record<DocumentKind, Door> = {
  "invoice.create": { method: "POST", path: "/api/invoices" },
  "invoice.revise": {
    method: "PUT",
    path: (p) => `/api/invoices/${encodeURIComponent(String(p.id ?? p.invoice_id ?? ""))}`,
  },
  "invoice.cancel": {
    method: "POST",
    path: (p) => `/api/invoices/${encodeURIComponent(String(p.id ?? p.invoice_id ?? ""))}/cancel`,
  },
  "return.sales": { method: "POST", path: "/api/returns/sales" },
  "return.purchase": { method: "POST", path: "/api/returns/purchase" },
  "return.cancel": {
    method: "POST",
    path: (p) => `/api/returns/purchase/${encodeURIComponent(String(p.id ?? p.return_id ?? p.purchase_id ?? ""))}/cancel`,
  },
  "purchase.create": { method: "POST", path: "/api/purchases" },
  "purchase.revise": {
    method: "PUT",
    path: (p) => `/api/purchases/${encodeURIComponent(String(p.id ?? p.purchase_id ?? ""))}`,
  },
  "purchase.cancel": {
    method: "POST",
    path: (p) => `/api/purchases/${encodeURIComponent(String(p.id ?? p.purchase_id ?? ""))}/cancel`,
  },
  "payment.customer": { method: "POST", path: "/api/payments/customer" },
  "payment.supplier": { method: "POST", path: "/api/payments/supplier" },
  "adjustment.create": { method: "POST", path: "/api/stock/adjustments" },
  "transfer.dispatch": { method: "POST", path: "/api/stock/transfers" },
  "transfer.receive": {
    method: "POST",
    path: (p) => `/api/stock/transfers/${encodeURIComponent(String(p.id ?? p.transfer_id ?? ""))}/receive`,
  },
  "transfer.cancel": {
    method: "POST",
    path: (p) => `/api/stock/transfers/${encodeURIComponent(String(p.id ?? p.transfer_id ?? ""))}/cancel`,
  },
  "quotation.create": { method: "POST", path: "/api/quotations" },
  "quotation.update": {
    method: "PUT",
    path: (p) => `/api/quotations/${encodeURIComponent(String(p.id ?? p.quotation_id ?? ""))}`,
  },
  "quotation.convert": {
    method: "POST",
    path: (p) => `/api/quotations/${encodeURIComponent(String(p.id ?? p.quotation_id ?? ""))}/convert`,
  },
  "customer_debit_note.create": { method: "POST", path: "/api/customer-debit-notes" },
  "customer_debit_note.update": {
    method: "PUT",
    path: (p) => `/api/customer-debit-notes/${encodeURIComponent(String(p.id ?? p.debit_note_id ?? ""))}`,
  },
  "expense.create": { method: "POST", path: "/api/expenses" },
  "purchase_order.create": { method: "POST", path: "/api/purchase-orders" },
};

const DOCUMENT_KEYS = [
  "purchase_return",
  "purchase_order",
  "invoice",
  "document",
  "return",
  "purchase",
  "payment",
  "adjustment",
  "transfer",
  "quotation",
  "debit_note",
  "expense",
  "record",
];
const NUMBER_KEYS = [
  // The store's own series first: a purchase carries the supplier's bill number in
  // `invoice_number`, and that is not the number this store files the bill under.
  "document_number",
  "invoice_number",
  "return_number",
  "purchase_number",
  "payment_number",
  "expense_number",
  "adjustment_number",
  "transfer_no",
  "transfer_number",
  "number",
];

function pickRecord(body: Record<string, unknown> | null): Record<string, unknown> {
  if (!body) return {};
  for (const key of DOCUMENT_KEYS) {
    const value = body[key];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  }
  return body;
}

export function asServerDocument(kind: string, body: Record<string, unknown> | null): ServerDocument {
  const record = pickRecord(body);
  const id = record.id ?? body?.id;

  if (id === undefined || id === null) {
    throw new Error("The server answered success without naming the document it saved.");
  }

  let number: string | null = null;
  for (const key of NUMBER_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value !== "") {
      number = value;
      break;
    }
  }

  const state = typeof record.status === "string" ? record.status : "saved";

  const stockEffectSource = body?.affected_batches ?? body?.affectedBatches;
  const stockEffect = Array.isArray(stockEffectSource)
    ? (stockEffectSource as Record<string, unknown>[])
    : undefined;

  return { kind, id: id as string | number, number, state, stockEffect, raw: record };
}

export interface SaveDocumentDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * Writes one document. Throws `ServerRefusal` when the server said no and
 * `TransportError` when no answer arrived — the resolver decides what to do
 * with each, the screen never does.
 */
export async function saveDocument(
  command: Command,
  deps: SaveDocumentDeps = {},
): Promise<ServerDocument> {
  const door = DOORS[command.kind];
  if (!door) {
    throw new Error(`Unknown document kind: ${String(command.kind)}`);
  }

  const path = typeof door.path === "function" ? door.path(command.payload) : door.path;

  const response = await apiRequest<Record<string, unknown>>({
    method: door.method,
    path,
    body: command.payload,
    idempotencyKey: command.key,
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    signal: deps.signal,
    timeoutMs: deps.timeoutMs,
  });

  return asServerDocument(command.kind, response.body);
}

/** ONL-004 / R3 — what became of a write the till never saw answered. */
export async function fetchWriteStatus(
  key: string,
  deps: SaveDocumentDeps = {},
): Promise<WriteResolution> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: `/api/writes/${encodeURIComponent(key)}`,
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    signal: deps.signal,
    timeoutMs: deps.timeoutMs,
  });

  const body = response.body ?? {};
  const status = String(body.status ?? "");

  if (status !== "saved" && status !== "not_saved" && status !== "in_progress") {
    throw new Error(`The write-status answer named an unknown state: ${status || "(empty)"}`);
  }

  const documentBody = body.document as Record<string, unknown> | undefined;
  const document =
    status === "saved" && documentBody
      ? asServerDocument(String(documentBody.kind ?? ""), documentBody)
      : null;

  return {
    status,
    document,
    reason: typeof body.reason === "string" ? body.reason : null,
    code: typeof body.code === "string" ? body.code : null,
    started_at: typeof body.started_at === "string" ? body.started_at : null,
  };
}

export function documentKindPath(kind: DocumentKind): string {
  const door = DOORS[kind];
  return typeof door.path === "function" ? door.path({}) : door.path;
}

export const documentKinds = Object.keys(DOORS) as DocumentKind[];
