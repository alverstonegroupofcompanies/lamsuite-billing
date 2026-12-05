import { apiRequest, type ApiRequestOptions } from "./transport";
import { newCommandKey } from "./commands";

/**
 * ONL-003 / R8 — the open cart lives on the server under a temporary id.
 *
 * A draft holds no document number and is never reported; it exists so a crash,
 * a power cut or a reload asks the server for the same cart the autosave last
 * wrote. The version is what keeps two autosaves from overwriting each other.
 *
 * ONL-004: an autosave fires from a timer, so it is the write most likely to be
 * sent without the till ever learning the first one landed. Each command carries
 * an id: a retry of the same cart is answered from the ledger, not run again.
 */

export interface ServerDraft {
  id: string;
  kind: string;
  cartPayload: Record<string, unknown>;
  itemsCount: number;
  grandTotal: number;
  customerName: string | null;
  salespersonName: string | null;
  version: number;
  status: string;
  expiresAt: string | null;
  updatedAt: string | null;
}

export interface DraftUpsert {
  kind?: string;
  cartPayload: Record<string, unknown>;
  itemsCount?: number;
  grandTotal?: number;
  customerName?: string | null;
  salespersonName?: string | null;
  /** The version the autosave was written against; omit on the first write. */
  version?: number;
}

export interface DraftDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
  /** The command id this write is filed under; a fresh one is minted when absent. */
  key?: string;
}

/**
 * A draft id is the till's own: the store only keys the row by it, and no document
 * number is drawn. `DraftController` accepts 64 characters of letters, digits,
 * dot, dash and colon, which a UUID with a short prefix fits.
 */
export function newDraftId(): string {
  return `cart-${newCommandKey()}`;
}

/** A refused autosave carries the newer copy so the screen can show it. */
export class DraftVersionConflict extends Error {
  readonly code = "DRAFT_VERSION_STALE";
  readonly current: ServerDraft;

  constructor(current: ServerDraft, message?: string) {
    super(message ?? "This draft moved on another screen.");
    this.name = "DraftVersionConflict";
    this.current = current;
  }
}

function fromWire(row: Record<string, unknown>): ServerDraft {
  return {
    id: String(row.id),
    kind: String(row.kind ?? "sales_invoice"),
    cartPayload: (row.cart_payload as Record<string, unknown> | undefined) ?? {},
    itemsCount: Number(row.items_count ?? 0),
    grandTotal: Number(row.grand_total ?? 0),
    customerName: (row.customer_name as string | undefined) ?? null,
    salespersonName: (row.salesperson_name as string | undefined) ?? null,
    version: Number(row.version ?? 1),
    status: String(row.status ?? "open"),
    expiresAt: (row.expires_at as string | undefined) ?? null,
    updatedAt: (row.updated_at as string | undefined) ?? null,
  };
}

export async function listDrafts(deps: DraftDeps = {}): Promise<ServerDraft[]> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/drafts",
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  const drafts = response.body?.drafts;
  return Array.isArray(drafts) ? drafts.map((row) => fromWire(row as Record<string, unknown>)) : [];
}

export async function loadDraft(id: string, deps: DraftDeps = {}): Promise<ServerDraft> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: `/api/drafts/${encodeURIComponent(id)}`,
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  return fromWire((response.body?.draft as Record<string, unknown> | undefined) ?? {});
}

export async function saveDraft(
  id: string,
  draft: DraftUpsert,
  deps: DraftDeps = {},
): Promise<ServerDraft> {
  try {
    const response = await apiRequest<Record<string, unknown>>({
      method: "PUT",
      path: `/api/drafts/${encodeURIComponent(id)}`,
      body: {
        kind: draft.kind,
        cart_payload: draft.cartPayload,
        items_count: draft.itemsCount,
        grand_total: draft.grandTotal,
        customer_name: draft.customerName,
        salesperson_name: draft.salespersonName,
        version: draft.version,
      },
      idempotencyKey: deps.key ?? newCommandKey(),
      fetchFn: deps.fetchFn,
      identity: deps.identity,
      timeoutMs: deps.timeoutMs,
    });

    return fromWire((response.body?.draft as Record<string, unknown> | undefined) ?? {});
  } catch (error) {
    const refusal = error as { code?: string; body?: Record<string, unknown> | null };
    if (refusal?.code === "DRAFT_VERSION_STALE" && refusal.body?.draft) {
      throw new DraftVersionConflict(fromWire(refusal.body.draft as Record<string, unknown>));
    }
    throw error;
  }
}

export async function discardDraft(id: string, deps: DraftDeps = {}): Promise<void> {
  await apiRequest({
    method: "DELETE",
    path: `/api/drafts/${encodeURIComponent(id)}`,
    idempotencyKey: deps.key ?? newCommandKey(),
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });
}
