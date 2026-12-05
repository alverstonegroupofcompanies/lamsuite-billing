import { apiRequest, getLastLatency, recordLatency, type ApiRequestOptions } from "./transport";

/**
 * ONL-002 — "is the server there?" is a measured question, not a guess.
 *
 * The probe reads one ungated route the till already needs (its own profile
 * watermark) and reports how long the answer took. A slow server is still a
 * server: `slow` keeps saving open, it only tells the operator why the screen
 * pauses.
 */

export type ConnectionState = "online" | "slow" | "offline";

export interface ServerHealth {
  state: ConnectionState;
  latencyMs: number | null;
  checkedAt: number;
  error: string | null;
}

export interface HealthProbeDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
  /** Above this the link is called slow; below it, online. */
  slowAfterMs?: number;
  now?: () => number;
}

export const DEFAULT_SLOW_AFTER_MS = 1500;

export async function probeServer(deps: HealthProbeDeps = {}): Promise<ServerHealth> {
  const now = deps.now ?? (() => Date.now());
  const checkedAt = now();

  try {
    const response = await apiRequest<Record<string, unknown>>({
      method: "GET",
      path: "/api/counter/profile-version",
      fetchFn: deps.fetchFn,
      identity: deps.identity,
      timeoutMs: deps.timeoutMs ?? 8000,
      now,
    });

    recordLatency(response.latencyMs, checkedAt);
    const threshold = deps.slowAfterMs ?? DEFAULT_SLOW_AFTER_MS;

    return {
      state: response.latencyMs > threshold ? "slow" : "online",
      latencyMs: response.latencyMs,
      checkedAt,
      error: null,
    };
  } catch (error) {
    const refusal = error as { status?: number; code?: string; message?: string };
    if (typeof refusal?.status === "number") {
      // The server answered, so the link is up even though this call failed.
      const measured = getLastLatency().latencyMs;
      return {
        state: "online",
        latencyMs: measured,
        checkedAt,
        error: refusal.code ?? null,
      };
    }

    return {
      state: "offline",
      latencyMs: null,
      checkedAt,
      error: refusal?.message ?? "The server could not be reached.",
    };
  }
}
