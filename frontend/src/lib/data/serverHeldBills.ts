import { apiRequest, type ApiRequestOptions } from "./transport";
import { newCommandKey } from "./commands";

/**
 * T4.1/T4.2 — holds are server records. The counter that holds a cart is the
 * one the token authenticates, never a field in the body; a claim is decided
 * by one guarded update, so two counters racing for the same hold produce one
 * winner and one honest refusal.
 */
export interface HeldBill {
  id: string;
  held_by_counter_id: string | null;
  held_by_counter_name: string | null;
  customer_name: string | null;
  items_count: number;
  grand_total: number;
  held_at: number | null;
  cart_payload: Record<string, unknown>;
  status: string;
  recall_scope: "store" | "counter";
  claimed_by_counter_id: string | null;
  claimed_at: number | null;
}

export interface HeldBillDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
}

export interface HoldRequest {
  id?: string;
  customer_name?: string;
  items_count: number;
  grand_total: number;
  cart_payload: Record<string, unknown>;
  recall_scope?: "store" | "counter";
}

function fromWire(row: Record<string, unknown>): HeldBill {
  return {
    id: String(row.id),
    held_by_counter_id: (row.held_by_counter_id as string | undefined) ?? null,
    held_by_counter_name: (row.held_by_counter_name as string | undefined) ?? null,
    customer_name: (row.customer_name as string | undefined) ?? null,
    items_count: Number(row.items_count ?? 0),
    grand_total: Number(row.grand_total ?? 0),
    held_at: row.held_at === null || row.held_at === undefined ? null : Number(row.held_at),
    cart_payload: (row.cart_payload as Record<string, unknown> | undefined) ?? {},
    status: String(row.status ?? "held"),
    recall_scope: (row.recall_scope as "store" | "counter" | undefined) ?? "store",
    claimed_by_counter_id: (row.claimed_by_counter_id as string | undefined) ?? null,
    claimed_at: row.claimed_at === null || row.claimed_at === undefined ? null : Number(row.claimed_at),
  };
}

export async function listHeldBills(deps: HeldBillDeps = {}): Promise<HeldBill[]> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/held-bills",
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  const rows = response.body?.held_bills;
  return Array.isArray(rows) ? rows.map((row) => fromWire(row as Record<string, unknown>)) : [];
}

export async function holdBill(
  request: HoldRequest,
  deps: HeldBillDeps & { key?: string } = {},
): Promise<HeldBill> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "POST",
    path: "/api/held-bills",
    body: request,
    idempotencyKey: deps.key ?? newCommandKey(),
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  return fromWire((response.body?.held_bill as Record<string, unknown> | undefined) ?? {});
}

/**
 * Claims a hold and returns it with the cart whole. A 403 `HELD_BILL_SCOPE` or
 * a 409 already-claimed race surfaces as a `ServerRefusal`; the screen explains
 * it and the cart stays where it is.
 */
export async function claimHeldBill(
  id: string,
  deps: HeldBillDeps & { key?: string } = {},
): Promise<HeldBill> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "POST",
    path: `/api/held-bills/${encodeURIComponent(id)}/claim`,
    idempotencyKey: deps.key ?? newCommandKey(),
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  return fromWire((response.body?.held_bill as Record<string, unknown> | undefined) ?? {});
}

export async function releaseHeldBill(
  id: string,
  deps: HeldBillDeps & { key?: string } = {},
): Promise<void> {
  await apiRequest({
    method: "DELETE",
    path: `/api/held-bills/${encodeURIComponent(id)}`,
    idempotencyKey: deps.key ?? newCommandKey(),
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });
}
