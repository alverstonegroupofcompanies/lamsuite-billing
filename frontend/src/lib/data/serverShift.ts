import { apiRequest, type ApiRequestOptions } from "./transport";

/**
 * T3.2 — the drawer is the server's row, read and moved through these doors.
 *
 * The device token names the counter, so no call carries a counter id: one till
 * cannot open, drain or read another counter's drawer. The counter's own PIN
 * accompanies every movement, because a shift is opened by a person standing at
 * that drawer rather than by a signed-in cashier.
 *
 * Nothing here adds up money. What the drawer should hold (`expected_cash`) is
 * derived by the server from the documents it booked, and a till that was
 * offline during the day gets the same answer once its documents land.
 */
export interface ServerShift {
  id: number;
  store_id: number;
  counter_id: number;
  status: "open" | "closed";
  opening_float: number;
  cash_in: number;
  cash_sales: number;
  digital_sales: number;
  cash_refunds: number;
  cash_drops: number;
  expected_cash: number | null;
  closing_cash_actual: number | null;
  closing_discrepancy: number | null;
  opened_at: string | null;
  closed_at: string | null;
  opened_via: string | null;
  closed_via: string | null;
  notes: string | null;
  reconciliation: Record<string, unknown> | null;
}

export interface ShiftView {
  counter_id: number;
  counter_code: string;
  shift: ServerShift | null;
  /** The live drawer: what the server says it holds right now. */
  expected_cash: number | null;
  recent: ServerShift[];
}

export interface ShiftWriteDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
  key?: string;
}

export interface ShiftCloseResult {
  shift: ServerShift;
  expected_cash: number;
  counted_cash: number;
  variance: number;
  reconciliation: Record<string, unknown> | null;
  message: string;
}

function asShift(row: Record<string, unknown> | null | undefined): ServerShift | null {
  if (!row) return null;

  return {
    id: Number(row.id),
    store_id: Number(row.store_id),
    counter_id: Number(row.counter_id),
    status: String(row.status ?? "open") === "closed" ? "closed" : "open",
    opening_float: Number(row.opening_float ?? 0),
    cash_in: Number(row.cash_in ?? 0),
    cash_sales: Number(row.cash_sales ?? 0),
    digital_sales: Number(row.digital_sales ?? 0),
    cash_refunds: Number(row.cash_refunds ?? 0),
    cash_drops: Number(row.cash_drops ?? 0),
    expected_cash: row.expected_cash === null || row.expected_cash === undefined ? null : Number(row.expected_cash),
    closing_cash_actual:
      row.closing_cash_actual === null || row.closing_cash_actual === undefined ? null : Number(row.closing_cash_actual),
    closing_discrepancy:
      row.closing_discrepancy === null || row.closing_discrepancy === undefined ? null : Number(row.closing_discrepancy),
    opened_at: (row.opened_at as string | undefined) ?? null,
    closed_at: (row.closed_at as string | undefined) ?? null,
    opened_via: (row.opened_via as string | undefined) ?? null,
    closed_via: (row.closed_via as string | undefined) ?? null,
    notes: (row.notes as string | undefined) ?? null,
    reconciliation: (row.reconciliation as Record<string, unknown> | undefined) ?? null,
  };
}

function base(deps: ShiftWriteDeps) {
  return { fetchFn: deps.fetchFn, identity: deps.identity, timeoutMs: deps.timeoutMs };
}

export async function readShift(deps: ShiftWriteDeps = {}): Promise<ShiftView> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/counter/shift",
    ...base(deps),
  });

  const body = response.body ?? {};

  return {
    counter_id: Number(body.counter_id ?? 0),
    counter_code: String(body.counter_code ?? ""),
    shift: asShift(body.shift as Record<string, unknown>),
    expected_cash: body.expected_cash === null || body.expected_cash === undefined ? null : Number(body.expected_cash),
    recent: Array.isArray(body.recent)
      ? (body.recent as Record<string, unknown>[]).map((row) => asShift(row)!).filter(Boolean)
      : [],
  };
}

/** Opening a shift that already stands open returns it, float unchanged. */
export async function openShift(
  input: { pin: string; opening_float?: number; notes?: string | null },
  deps: ShiftWriteDeps = {},
): Promise<{ shift: ServerShift; already_open: boolean; message: string }> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "POST",
    path: "/api/counter/shift/open",
    body: input,
    idempotencyKey: deps.key,
    ...base(deps),
  });

  return {
    shift: asShift(response.body?.shift as Record<string, unknown>)!,
    already_open: Boolean(response.body?.already_open),
    message: String(response.body?.message ?? ""),
  };
}

export async function closeShift(
  input: { pin: string; closing_cash_actual: number; notes?: string | null },
  deps: ShiftWriteDeps = {},
): Promise<ShiftCloseResult> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "POST",
    path: "/api/counter/shift/close",
    body: input,
    idempotencyKey: deps.key,
    ...base(deps),
  });

  return {
    shift: asShift(response.body?.shift as Record<string, unknown>)!,
    expected_cash: Number(response.body?.expected_cash ?? 0),
    counted_cash: Number(response.body?.counted_cash ?? 0),
    variance: Number(response.body?.variance ?? 0),
    reconciliation: (response.body?.reconciliation as Record<string, unknown> | undefined) ?? null,
    message: String(response.body?.message ?? ""),
  };
}

/** A float taken in or a drop sent out — the two figures no document records. */
export async function recordShiftMovement(
  input: { pin: string; kind: "cash_in" | "cash_drop"; amount: number; reason?: string | null },
  deps: ShiftWriteDeps = {},
): Promise<{ shift: ServerShift; expected_cash: number; message: string }> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "POST",
    path: "/api/counter/shift/movement",
    body: input,
    idempotencyKey: deps.key,
    ...base(deps),
  });

  return {
    shift: asShift(response.body?.shift as Record<string, unknown>)!,
    expected_cash: Number(response.body?.expected_cash ?? 0),
    message: String(response.body?.message ?? ""),
  };
}
