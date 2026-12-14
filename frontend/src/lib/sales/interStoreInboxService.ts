import { counterSessionService } from "../auth/counterSessionService";
import { apiRequest } from "../data/transport";

/**
 * Inter-store trading, buyer side (CR 2026-12-12). A linked seller store sends
 * a sales invoice; this store reviews it, maps its own products onto the
 * seller's lines, accepts (fully or partly) or rejects, and then creates a
 * purchase from the server's purchase payload. The server owns every figure —
 * the till only shows what the store answered.
 */

export const INTER_STORE_PENDING_STATUSES = [
  "sent",
  "received",
  "in_review",
  "accepted",
  "partially_accepted",
] as const;

export function isInterStorePending(status: string): boolean {
  return (INTER_STORE_PENDING_STATUSES as readonly string[]).includes(status);
}

export interface InterStoreIncomingDocument {
  id: number;
  kind: "invoice" | "return_request";
  status: string;
  link_id: number;
  seller_store: { id: number; name: string };
  buyer_store: { id: number; name: string };
  seller_invoice_number: string;
  seller_invoice_date: string | null;
  seller_subtotal: number;
  seller_tax_total: number;
  seller_grand_total: number;
  buyer_purchase_number: string | null;
  buyer_grand_total: number | null;
  mismatch_paise: number | null;
  mismatch_reason: string | null;
  reject_reason: string | null;
  cancel_reason: string | null;
  sent_at: string | null;
  received_at: string | null;
  decided_at: string | null;
  posted_at: string | null;
  cancelled_at: string | null;
  lines_count: number;
  unmapped_lines_count: number;
}

export interface InterStoreBuyerProduct {
  id: number;
  name: string;
  barcode: string | null;
  units_per_pack: number;
  mrp: number;
  gst_percent: number;
}

export interface InterStoreDocumentLine {
  id: number;
  seller_product_id: number | null;
  seller_product_name: string;
  seller_barcode: string | null;
  seller_hsn: string | null;
  batch_no: string | null;
  expiry_date: string | null;
  mfg_date: string | null;
  mrp: number;
  /** Packs. */
  qty: number;
  free_qty: number;
  /** Loose units. */
  loose_qty: number;
  free_loose_qty: number;
  units_per_pack: number;
  unit_name: string | null;
  sub_unit_name: string | null;
  unit_price: number;
  discount_percent: number;
  discount_amount: number;
  gst_percent: number;
  cess_percent: number;
  taxable_amount: number;
  tax_amount: number;
  total_amount: number;
  buyer_product_id: number | null;
  buyer_product: InterStoreBuyerProduct | null;
  mapping_source: string | null;
  /** Base units, as the store recorded the decision. */
  accepted_qty: number | null;
  rejected_qty: number | null;
  reject_reason: string | null;
  conversion_note: string | null;
}

export interface InterStorePurchasePayload {
  document_id: number;
  status: string;
  target_purchase_id: number | null;
  buyer_purchase_number: string | null;
  supplier: { id: number; name: string; gstin: string | null; state_code: string | null };
  supplier_gstin: string | null;
  invoice_number: string;
  invoice_date: string | null;
  payment_type: "credit";
  place_of_supply: string | null;
  lines: Array<Record<string, unknown>>;
  unmapped_lines: Array<{ line_id: number; name: string }>;
  charges: Array<Record<string, unknown>>;
  missing_charge_heads: string[];
  seller_totals: { subtotal: number; tax_total: number; grand_total: number };
  buyer_preview: {
    subtotal: number;
    tax_total: number;
    cgst_total: number;
    sgst_total: number;
    igst_total: number;
    round_off: number;
    grand_total: number;
    is_interstate: boolean;
  } | null;
  mismatch_paise: number;
  mismatch_tolerance_paise: number;
  mismatch_reason_required: boolean;
}

/** Base units on a seller line: packs (incl. free) × pack size + loose (incl. free). */
export function interStoreLineBaseUnits(line: InterStoreDocumentLine): number {
  const pack = Math.max(1, Number(line.units_per_pack) || 1);
  return (
    (Number(line.qty) || 0) * pack +
    (Number(line.free_qty) || 0) * pack +
    (Number(line.loose_qty) || 0) +
    (Number(line.free_loose_qty) || 0)
  );
}

function writeKey(prefix: string, documentId: number): string {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.floor(Math.random() * 1e9)}`;
  return `${prefix}_${documentId}_${rand}`;
}

/** The buyer's inbox. `status` is an optional comma list; omitted means every status. */
export async function listIncomingDocuments(status?: string): Promise<InterStoreIncomingDocument[]> {
  const res = await apiRequest<{ documents?: InterStoreIncomingDocument[] }>({
    method: "GET",
    path: "/api/inter-store/documents",
    query: { direction: "incoming", status },
    timeoutMs: 10000,
  });
  return res.body?.documents ?? [];
}

/** Opening a document as the buyer marks sent → received on the server. */
export async function getIncomingDocument(
  id: number | string
): Promise<{ document: InterStoreIncomingDocument; lines: InterStoreDocumentLine[] }> {
  const res = await apiRequest<{ document: InterStoreIncomingDocument; lines?: InterStoreDocumentLine[] }>({
    method: "GET",
    path: `/api/inter-store/documents/${encodeURIComponent(String(id))}`,
    timeoutMs: 10000,
  });
  return { document: res.body.document, lines: res.body.lines ?? [] };
}

export async function mapDocumentLines(
  id: number | string,
  lines: Array<{ line_id: number; buyer_product_id: number; conversion_note?: string }>
): Promise<{ document: InterStoreIncomingDocument; lines: InterStoreDocumentLine[] }> {
  const res = await apiRequest<{ document: InterStoreIncomingDocument; lines?: InterStoreDocumentLine[] }>({
    method: "POST",
    path: `/api/inter-store/documents/${encodeURIComponent(String(id))}/map`,
    body: { lines },
    idempotencyKey: writeKey("ist_map", Number(id)),
    timeoutMs: 15000,
  });
  return { document: res.body.document, lines: res.body.lines ?? [] };
}

export interface InterStoreDecisionLine {
  line_id: number;
  /** Base units, 0..base. */
  accepted_qty: number;
  reject_reason?: string;
}

export async function decideDocument(
  id: number | string,
  decision:
    | { decision: "accept_all" }
    | { decision: "reject"; reason: string }
    | { decision: "partial"; reason?: string; lines: InterStoreDecisionLine[] }
): Promise<InterStoreIncomingDocument> {
  const res = await apiRequest<{ document: InterStoreIncomingDocument }>({
    method: "POST",
    path: `/api/inter-store/documents/${encodeURIComponent(String(id))}/decide`,
    body: decision,
    idempotencyKey: writeKey("ist_decide", Number(id)),
    timeoutMs: 15000,
  });
  return res.body.document;
}

export async function getPurchasePayload(id: number | string): Promise<InterStorePurchasePayload> {
  const res = await apiRequest<InterStorePurchasePayload>({
    method: "GET",
    path: `/api/inter-store/documents/${encodeURIComponent(String(id))}/purchase-payload`,
    timeoutMs: 10000,
  });
  return res.body;
}

// ---------------------------------------------------------------------------
// Pending-count badge. The shell polls the inbox on the app's own clock; the
// inbox page publishes what it already fetched so a visit refreshes the badge
// without a second request.
// ---------------------------------------------------------------------------

let pendingCount = 0;
const countListeners = new Set<(count: number) => void>();

export function getPendingIncomingCount(): number {
  return pendingCount;
}

export function publishPendingIncomingCount(count: number): void {
  if (count === pendingCount) return;
  pendingCount = count;
  countListeners.forEach((listener) => listener(count));
}

export function subscribePendingIncomingCount(listener: (count: number) => void): () => void {
  countListeners.add(listener);
  return () => {
    countListeners.delete(listener);
  };
}

export async function refreshPendingIncomingCount(): Promise<number> {
  // A counter without the screen is refused the register, so it does not ask.
  if (!counterSessionService.allowsModule("inter_store")) {
    publishPendingIncomingCount(0);
    return 0;
  }
  const docs = await listIncomingDocuments(INTER_STORE_PENDING_STATUSES.join(","));
  publishPendingIncomingCount(docs.length);
  return docs.length;
}

let watchRefs = 0;
let watchTimer: ReturnType<typeof setInterval> | null = null;

/** Shared poll for the nav badge; every caller's stop releases one reference. */
export function startPendingIncomingWatch(intervalMs = 60000): () => void {
  watchRefs += 1;
  if (!watchTimer) {
    refreshPendingIncomingCount().catch(() => {});
    watchTimer = setInterval(() => {
      refreshPendingIncomingCount().catch(() => {});
    }, intervalMs);
  }
  return () => {
    watchRefs = Math.max(0, watchRefs - 1);
    if (watchRefs === 0 && watchTimer) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
  };
}