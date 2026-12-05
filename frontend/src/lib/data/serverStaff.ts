import { apiRequest, type ApiIdentity } from "./transport";
import { newCommandKey } from "./commands";

/**
 * T3.2 — the people who work at this counter are the store's records.
 *
 * The till used to keep a `staff_users` table of its own so the PIN pad and the
 * Staff panel still had names offline. That mirror decided who could be signed
 * in when the store could not be asked, and it held rows an older build had
 * filled with credential hashes. Both are gone: the roster is read when a screen
 * shows it, and every change to an account carries a command id so a create whose
 * answer was lost cannot leave a second cashier.
 *
 * Nothing here names a store or a counter — the device token already said which
 * branch this is, and the server answers for that branch alone.
 */

export interface StaffReadDeps {
  fetchFn?: typeof fetch;
  identity?: ApiIdentity;
  timeoutMs?: number;
}

export interface StaffWriteDeps extends StaffReadDeps {
  /** The key for this action. Retrying the same action passes the same key. */
  key?: string;
}

/** One person on this counter's branch, read the way the till's screens need it. */
export interface StaffRosterEntry {
  id: string;
  store_id: string;
  username: string;
  full_name: string;
  role: string;
  is_active: boolean;
  must_change_password: boolean;
  biometric_registered: boolean;
  failed_attempts: number;
  /** Milliseconds since the epoch, or null when the account is not on a timer. */
  locked_until: number | null;
  permissions: unknown;
  enabled_menus: string[];
}

/** The store pages a roster; a till with 60 staff must not silently show 50. */
const ROSTER_PAGE_SIZE = 100;
const ROSTER_PAGE_LIMIT = 20;

function asRows(body: Record<string, unknown> | unknown[] | null): Record<string, unknown>[] {
  if (Array.isArray(body)) return body as Record<string, unknown>[];
  const data = body?.data;
  return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
}

/** The server may send a JSON string or the parsed value, depending on the column. */
function asList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function asPermissions(value: unknown): unknown {
  if (typeof value === "string" && value.trim()) {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value ?? null;
}

function fromWire(row: Record<string, unknown>, fallbackStoreId: string): StaffRosterEntry {
  const username = String(row.username ?? row.email ?? "");
  const stored = row.store_id;
  return {
    id: String(row.id),
    store_id: stored === null || stored === undefined ? fallbackStoreId : String(stored),
    username,
    full_name: String(row.name || username || "Staff"),
    role: String(row.role || "cashier"),
    is_active: row.is_active === undefined ? true : Boolean(row.is_active),
    must_change_password: Boolean(row.must_change_password),
    biometric_registered: Boolean(row.is_biometric_enabled),
    failed_attempts: Number(row.failed_login_attempts ?? 0) || 0,
    locked_until: row.locked_until ? Date.parse(String(row.locked_until)) || null : null,
    permissions: asPermissions(row.permissions),
    enabled_menus: asList(row.enabled_menus),
  };
}

/**
 * The branch's staff list, read whole. A response that is not a list throws
 * rather than answering "nobody works here": the PIN pad must not go blank
 * because one page came back oddly.
 */
export async function fetchStaffRoster(
  deps: StaffReadDeps & { search?: string } = {}
): Promise<StaffRosterEntry[]> {
  const seen: StaffRosterEntry[] = [];

  for (let page = 1; page <= ROSTER_PAGE_LIMIT; page++) {
    const response = await apiRequest<Record<string, unknown> | unknown[]>({
      method: "GET",
      path: "/api/till/staff",
      query: {
        per_page: ROSTER_PAGE_SIZE,
        page,
        ...(deps.search && deps.search.trim() ? { search: deps.search.trim() } : {}),
      },
      fetchFn: deps.fetchFn,
      identity: deps.identity,
      timeoutMs: deps.timeoutMs,
    });

    const body = response.body;
    if (!Array.isArray(body) && !Array.isArray((body as Record<string, unknown>)?.data)) {
      throw new Error("The store did not answer with a staff list.");
    }

    const rows = asRows(body);
    for (const row of rows) seen.push(fromWire(row, ""));

    const lastPage = Number((body as Record<string, unknown>)?.last_page ?? 1) || 1;
    if (rows.length === 0 || page >= lastPage) break;
  }

  return seen;
}

/** A staff account as the panel edits it: the server's row with string ids. */
export async function fetchStaffAccounts(
  deps: StaffReadDeps & { search?: string } = {}
): Promise<Array<Record<string, unknown>>> {
  const response = await apiRequest<Record<string, unknown> | unknown[]>({
    method: "GET",
    path: "/api/till/staff",
    query: {
      per_page: ROSTER_PAGE_SIZE,
      ...(deps.search && deps.search.trim() ? { search: deps.search.trim() } : {}),
    },
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  return asRows(response.body).map((row) => ({
    ...row,
    id: String(row.id),
    store_id: row.store_id === null || row.store_id === undefined ? null : String(row.store_id),
  }));
}

async function staffWrite<T>(
  method: "POST" | "PUT" | "DELETE",
  path: string,
  deps: StaffWriteDeps,
  body?: unknown
): Promise<T> {
  const response = await apiRequest<T>({
    method,
    path,
    body,
    idempotencyKey: deps.key ?? newCommandKey(),
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });
  return response.body;
}

export function createStaffAccount(
  input: Record<string, unknown>,
  deps: StaffWriteDeps = {}
): Promise<Record<string, unknown>> {
  return staffWrite<Record<string, unknown>>("POST", "/api/till/staff", deps, input);
}

export function updateStaffAccount(
  id: string,
  input: Record<string, unknown>,
  deps: StaffWriteDeps = {}
): Promise<Record<string, unknown>> {
  return staffWrite<Record<string, unknown>>("PUT", `/api/till/staff/${encodeURIComponent(id)}`, deps, input);
}

export function deleteStaffAccount(id: string, deps: StaffWriteDeps = {}): Promise<unknown> {
  return staffWrite("DELETE", `/api/till/staff/${encodeURIComponent(id)}`, deps);
}

export function unlockStaffAccount(id: string, deps: StaffWriteDeps = {}): Promise<unknown> {
  return staffWrite("POST", `/api/till/staff/${encodeURIComponent(id)}/unlock`, deps);
}

export function resetStaffPin(id: string, pin: string, deps: StaffWriteDeps = {}): Promise<unknown> {
  return staffWrite("POST", `/api/till/staff/${encodeURIComponent(id)}/reset-pin`, deps, { pin });
}
