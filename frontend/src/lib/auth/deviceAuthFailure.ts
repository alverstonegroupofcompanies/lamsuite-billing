/**
 * CNT-011 / SYNC-02 — one place decides that a 401/403 came from the device
 * credential rather than from the network.
 *
 * The server answers every device-authentication refusal with the same shape
 * (success:false, error:"DEVICE_AUTH_FAILED"), whether the token is unknown,
 * the counter was retired or the store was suspended. Every caller that talks
 * to a device-authenticated route routes those answers here, so a revoked till
 * is locked once, and a 500 is never mistaken for one.
 */

export interface DeviceAuthFailureBody {
  success?: boolean;
  error?: string;
  code?: string;
  message?: string;
  status?: string;
  action?: string;
}

export type CounterAuthFailureCode =
  | "counter_token_expired"
  | "counter_token_revoked"
  | "unauthenticated";

export function classifyAuthFailureCode(status: number, body: unknown): CounterAuthFailureCode | null {
  if (status !== 401 && status !== 403) return null;
  const answer = (body ?? {}) as DeviceAuthFailureBody;
  if (answer.code === "counter_token_expired" || answer.status === "expired") {
    return "counter_token_expired";
  }
  if (answer.code === "counter_token_revoked" || answer.status === "revoked") {
    return "counter_token_revoked";
  }
  if (answer.code === "unauthenticated" || status === 401 || answer.error === "DEVICE_AUTH_FAILED") {
    return "unauthenticated";
  }
  return null;
}

export function authFailureMessageForCode(code: CounterAuthFailureCode): string {
  if (code === "counter_token_expired") {
    return "Counter session expired, sign in again";
  }
  if (code === "counter_token_revoked") {
    return "Counter access was revoked or rotated by the store owner. Sign in again.";
  }
  return "Authentication check failed. Retrying in the background.";
}

export class DeviceAuthError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "DeviceAuthError";
    this.status = status;
    this.code = code;
  }
}

export function isDeviceAuthFailure(status: number, body: unknown): boolean {
  if (status !== 401 && status !== 403) return false;
  const answer = (body ?? {}) as DeviceAuthFailureBody;
  // A 401 on a device route is always the credential. A 403 must name the
  // device failure so a store-level refusal is not mistaken for revocation.
  return answer.error === "DEVICE_AUTH_FAILED" || status === 401;
}

export function deviceAuthErrorFrom(status: number, body: unknown): DeviceAuthError {
  const answer = (body ?? {}) as DeviceAuthFailureBody;
  return new DeviceAuthError(
    status,
    answer.error || "DEVICE_AUTH_FAILED",
    answer.message || `Device authentication failed (HTTP ${status}).`
  );
}

const SESSION_EXPIRED_KEY = "lamsuite_session_expired_notice";

export function setSessionExpiredNotice(message = "Counter session expired, sign in again"): void {
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(SESSION_EXPIRED_KEY, message);
    }
  } catch {
    // ignore storage errors
  }
}

export function consumeSessionExpiredNotice(): string {
  try {
    if (typeof sessionStorage !== "undefined") {
      const msg = sessionStorage.getItem(SESSION_EXPIRED_KEY) || "";
      if (msg) sessionStorage.removeItem(SESSION_EXPIRED_KEY);
      return msg;
    }
  } catch {
    // ignore
  }
  return "";
}

/**
 * Asks the one authority that already tells revocation, a suspended store and
 * a paused counter apart, rather than duplicating that judgement at the call
 * site. Returns whether the workstation was reset to the claim screen.
 */
export async function handleDeviceAuthFailure(options?: {
  background?: boolean;
  status?: number;
  body?: unknown;
}): Promise<{ locked: boolean; reason?: string; code?: CounterAuthFailureCode | null }> {
  const code = options?.status ? classifyAuthFailureCode(options.status, options.body) : null;

  // A background/optional call returning generic "unauthenticated" must NEVER log the counter out.
  if (options?.background && code === "unauthenticated") {
    return {
      locked: false,
      code,
      reason: authFailureMessageForCode("unauthenticated"),
    };
  }

  const { storeDeviceService } = await import("./storeDeviceService");
  const result = await storeDeviceService
    .validateDeviceSession()
    .catch(() => ({ valid: false, locked: false } as { valid: boolean; locked?: boolean; reason?: string }));

  if (result?.locked) {
    const noticeCode: CounterAuthFailureCode =
      code === "counter_token_revoked" ? "counter_token_revoked" : "counter_token_expired";
    setSessionExpiredNotice(authFailureMessageForCode(noticeCode));
  }

  return { locked: Boolean(result?.locked), reason: result?.reason, code };
}
