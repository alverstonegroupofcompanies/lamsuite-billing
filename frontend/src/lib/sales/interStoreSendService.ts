import { apiRequest } from "../data/transport";

/**
 * Inter-store trading, seller side. A posted sales invoice can be sent once to a
 * linked buyer store, which converts it into a purchase on its own book. The
 * server enforces send-once: a retry answers 200 with the same document, so the
 * till treats it as success, never as a second send.
 */

export interface InterStoreLinkCounterpart {
  store_id: number;
  name: string;
  gstin: string | null;
  state_code: string | null;
}

export interface InterStoreLink {
  id: number;
  role: "seller" | "buyer";
  counterpart: InterStoreLinkCounterpart;
  party_id: number | null;
  enabled: boolean;
  auto_accept: boolean;
  buyer_rate_rule?: string;
  mismatch_tolerance_paise?: number;
}

export interface InterStoreDocumentSummary {
  id: number;
  status: string;
  seller_invoice_number: string;
  seller_grand_total: number;
  buyer_store: { id: number; name: string };
}

export interface SendToStoreOutcome {
  /** True when the store answered 200: the invoice had already been sent. */
  alreadySent: boolean;
  document: InterStoreDocumentSummary;
}

/** Only an enabled seller-role link is a send target for this store. */
export async function listSellerSendTargets(): Promise<InterStoreLink[]> {
  const res = await apiRequest<{ links?: InterStoreLink[] }>({
    method: "GET",
    path: "/api/inter-store/links",
    timeoutMs: 8000,
  });
  return (res.body?.links ?? []).filter(
    (link) => link.role === "seller" && link.enabled === true
  );
}

/**
 * Send a posted invoice to a linked buyer store. 201 is the first send; 200 is
 * the server replaying the document it already holds — both are success. A 422
 * surfaces as a ServerRefusal whose message is the store's own reason.
 */
export async function sendInvoiceToStore(
  invoiceServerId: number,
  toStoreId: number,
  invoiceKey: string
): Promise<SendToStoreOutcome> {
  const res = await apiRequest<{ document: InterStoreDocumentSummary }>({
    method: "POST",
    path: `/api/invoices/${encodeURIComponent(String(invoiceServerId))}/send-to-store`,
    body: { to_store_id: toStoreId },
    idempotencyKey: `inv_send_${invoiceKey}_${toStoreId}`,
    timeoutMs: 15000,
  });
  return { alreadySent: res.status === 200, document: res.body.document };
}