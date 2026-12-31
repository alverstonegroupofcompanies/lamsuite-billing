import { getResolvedApiBaseUrl } from "../../config/env";
import { APP_VERSION } from "../../config/version";
import { dropStaleAfterWrite } from "./writeInvalidation";

/**
 * ONL-005 / R4 — one door to the server for the data seam.
 *
 * Two kinds of failure must never be confused:
 *  - `ServerRefusal`: the server answered, and the answer is no. Retrying the
 *    same body changes nothing; the reason is shown.
 *  - `TransportError`: no answer arrived (off, dropped, timed out). The write
 *    may or may not have committed; only `GET /api/writes/{key}` can say.
 */

export interface ApiIdentity {
  headers: Record<string, string>;
}

export type IdentityProvider = () => Promise<ApiIdentity>;

export class ServerRefusal extends Error {
  readonly code: string;
  readonly status: number;
  readonly body: Record<string, unknown> | null;
  /** True when the fix is an owner action, not an edit to the request. */
  readonly billingBlocked: boolean;

  constructor(
    message: string,
    code: string,
    status: number,
    body: Record<string, unknown> | null = null,
    billingBlocked = false,
  ) {
    super(message);
    this.name = "ServerRefusal";
    this.code = code;
    this.status = status;
    this.body = body;
    this.billingBlocked = billingBlocked;
  }
}

export class TransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransportError";
  }
}

const BILLING_BLOCK_CODES = new Set([
  "STORE_DISABLED",
  "COUNTER_REVOKED",
  "COUNTER_LOCKED",
  "APP_VERSION_TOO_OLD",
]);

const DEFAULT_TIMEOUT_MS = 20000;

let identityProvider: IdentityProvider | null = null;

/** Tests and phase-2 wiring replace the identity source, not the transport. */
export function setApiIdentityProvider(provider: IdentityProvider | null): void {
  identityProvider = provider;
}

async function defaultIdentity(): Promise<ApiIdentity> {
  const headers: Record<string, string> = {};

  try {
    const { storeRegistryService } = await import("../auth/storeRegistryService");
    const activeId = storeRegistryService.getActiveStore()?.id;
    if (activeId && !/^store_/i.test(String(activeId))) {
      headers["X-Store-Id"] = String(activeId);
      headers["Store-Id"] = String(activeId);
    }
  } catch {
    // Unregistered install: the server will refuse a tenant write honestly.
  }

  try {
    const { storeDeviceService } = await import("../auth/storeDeviceService");
    const deviceHeaders = await storeDeviceService.getDeviceAuthHeaders();
    for (const [name, value] of Object.entries(deviceHeaders)) {
      if (value) headers[name] = value;
    }
  } catch {
    // Same as above: no credential means no counter write, not a crash.
  }

  return { headers };
}

export interface ApiRequestOptions {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  idempotencyKey?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  identity?: ApiIdentity;
  fetchFn?: typeof fetch;
  now?: () => number;
}

export interface ApiResponse<T> {
  body: T;
  status: number;
  latencyMs: number;
}

function buildUrl(base: string, path: string, query?: ApiRequestOptions["query"]): string {
  const url = new URL(`${base.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`);
  for (const [name, value] of Object.entries(query ?? {})) {
    if (value === undefined) continue;
    url.searchParams.set(name, String(value));
  }
  return url.toString();
}

export interface RequestTraceEntry {
  at: number;
  method: string;
  path: string;
  status: number | "NETWORK_ERROR";
  hasDeviceToken: boolean;
  error?: string;
}

const MAX_REQUEST_TRACE = 20;
const recentRequests: RequestTraceEntry[] = [];
let lastAuthError: { at: number; status: number; path: string; message: string } | null = null;

function pushRequestTrace(entry: RequestTraceEntry): void {
  recentRequests.unshift(entry);
  if (recentRequests.length > MAX_REQUEST_TRACE) {
    recentRequests.length = MAX_REQUEST_TRACE;
  }
  if (entry.status === 401 || entry.status === 403) {
    lastAuthError = {
      at: entry.at,
      status: entry.status,
      path: entry.path,
      message: entry.error || `HTTP ${entry.status}`,
    };
    console.warn(`[Auth ${entry.status}] ${entry.method} ${entry.path}: ${lastAuthError.message} (tokenPresent=${entry.hasDeviceToken})`);
  }
}

export function getRecentRequests(): RequestTraceEntry[] {
  return [...recentRequests];
}

export function getLastAuthError(): { at: number; status: number; path: string; message: string } | null {
  return lastAuthError;
}

export function clearRequestDiagnostics(): void {
  recentRequests.length = 0;
  lastAuthError = null;
}

/**
 * The transport honours the version gate the way the server does: the till
 * states its build on every call, so a stale install is told before it types a
 * bill it cannot save.
 */
export async function apiRequest<T = unknown>(options: ApiRequestOptions): Promise<ApiResponse<T>> {
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ?? (() => Date.now());
  const identity = options.identity ?? (await (identityProvider ?? defaultIdentity)());
  const hasDeviceToken = Boolean(identity.headers["X-Device-Token"] || identity.headers["Authorization"]);

  const headers: Record<string, string> = {
    Accept: "application/json",
    "X-App-Version": APP_VERSION,
    ...identity.headers,
  };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.idempotencyKey) headers["X-Idempotency-Key"] = options.idempotencyKey;

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener("abort", () => controller.abort(), { once: true });
  }

  const startedAt = now();
  let response: Response;
  try {
    response = await fetchFn(buildUrl(getResolvedApiBaseUrl(), options.path, options.query), {
      method: options.method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
    });
  } catch (error) {
    const reason = controller.signal.aborted
      ? `The server did not answer within ${Math.round(timeoutMs / 1000)} seconds.`
      : "The server could not be reached.";
    pushRequestTrace({
      at: startedAt,
      method: options.method,
      path: options.path,
      status: "NETWORK_ERROR",
      hasDeviceToken,
      error: reason,
    });
    throw new TransportError(reason);
  } finally {
    clearTimeout(timer);
    // Answered or not, a write may have changed what is held.
    if (options.method !== "GET") dropStaleAfterWrite(options.path);
  }

  const latencyMs = Math.max(0, now() - startedAt);
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (!response.ok) {
    const code =
      (typeof body?.code === "string" && body.code) ||
      (typeof body?.error === "string" && body.error) ||
      `HTTP_${response.status}`;
    const message =
      (typeof body?.message === "string" && body.message) ||
      (typeof body?.error === "string" && body.error) ||
      `The server refused the request (${response.status}).`;

    pushRequestTrace({
      at: startedAt,
      method: options.method,
      path: options.path,
      status: response.status,
      hasDeviceToken,
      error: message,
    });
    throw new ServerRefusal(message, code, response.status, body, BILLING_BLOCK_CODES.has(code));
  }

  pushRequestTrace({
    at: startedAt,
    method: options.method,
    path: options.path,
    status: response.status,
    hasDeviceToken,
  });

  return { body: body as T, status: response.status, latencyMs };
}

/** The last measured round trip, for the connection banner and diagnostics. */
let lastLatencyMs: number | null = null;
let lastCheckedAt: number | null = null;

export function recordLatency(latencyMs: number, at: number = Date.now()): void {
  lastLatencyMs = latencyMs;
  lastCheckedAt = at;
}

export function getLastLatency(): { latencyMs: number | null; checkedAt: number | null } {
  return { latencyMs: lastLatencyMs, checkedAt: lastCheckedAt };
}
