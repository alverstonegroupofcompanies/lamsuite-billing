import { API_BASE_URL } from "../../config/env";
import { APP_VERSION } from "../../config/version";
import { storeRegistryService } from "./storeRegistryService";
import { storeDeviceService } from "./storeDeviceService";

/**
 * PRF-005 / B8a — the counter's idle lock, counted on the till.
 *
 * The owner sets the minutes and the counter's unlock PIN in the admin panel;
 * `/api/counter/context` hands this till both, and the screen locks when the
 * counter has been untouched for that long. What opens it again is the
 * counter's own PIN — never a staff or approver PIN, because the only credential
 * that opens this counter is the one the server holds for it (IS6). ONL-008:
 * nothing is cached or compared here, so with no store server in reach the
 * counter stays locked and the owner's PIN is what opens it.
 */

export const DEFAULT_IDLE_LOCK_MINUTES = 5;

const LOCKING_TABLE = "counter_locking";

const WRONG_PIN_MESSAGE = "That is not this counter's unlock PIN.";
const NO_SERVER_MESSAGE =
  "The store server cannot be reached to check this counter's unlock PIN. Reconnect and try again.";
const OWNER_RESET_MESSAGE =
  "Too many wrong attempts on this counter. The store owner must reset its unlock PIN.";

/**
 * The answers `/api/counter/unlock` gives to a PIN attempt — opened, wrong,
 * not set, locked out, or this workstation not on a counter. Anything else the
 * server returns (an error page, a 404 from a build that has no such route, a
 * gateway or 5xx) says nothing about the PIN, so it is not reported as one: the
 * lock stays closed and the message says the server could not be reached.
 */
const SERVER_VERDICT_CODES = new Set([
  "INVALID_UNLOCK_PIN",
  "counter_unlock_locked",
  "counter_unlock_pin_not_set",
  "counter_pin_required",
  "counter_unclaimed",
]);

/**
 * The unlock door sits behind the workstation's own credential (`device.auth`)
 * and the build floor (`app.version`). A refusal from either was reached and
 * answered: it says nothing about the PIN, but it is not "cannot be reached"
 * either, and telling a cashier to reconnect sends them after the wrong fault.
 * The lock stays closed and the message names what actually refused.
 */
const NO_CREDENTIAL_MESSAGE =
  "This workstation has no store credential to check the unlock PIN with. Log out and activate this counter again with a code from the store owner.";
const CREDENTIAL_REFUSED_MESSAGE =
  "The store server refused this workstation's credential, so it could not check the unlock PIN. Log out and activate this counter again with a code from the store owner.";
const UPDATE_REQUIRED_MESSAGE =
  "This desktop build is older than the store accepts, so it cannot check the unlock PIN. Install the update to continue.";

export interface CounterContextPayload {
  counter?: { id?: number | string | null; counter_code?: string | null; counter_name?: string | null } | null;
  store?: { id?: number | string | null } | null;
  locking?: {
    idle_lock_minutes?: number | string | null;
    unlock?: { pin_set?: boolean; failed_attempts?: number; locked_until?: string | null } | null;
  } | null;
}

export interface CounterLockingState {
  counterId: string | null;
  storeId: string | null;
  counterName: string;
  counterCode: string;
  idleLockMinutes: number;
  pinSet: boolean;
  /** True while the counter itself is locked out until the owner resets it. */
  ownerResetRequired: boolean;
  isLocked: boolean;
  /** Why the screen is locked: the app was just opened, or the counter sat idle (or was locked by hand). */
  lockReason: "launch" | "idle" | "manual" | null;
}

export interface CounterUnlockResult {
  success: boolean;
  code?: string;
  error?: string;
  remainingAttempts?: number;
  verifiedBy?: "server";
}

interface LockingRow {
  counter_id: string;
  store_id: string | null;
  counter_name: string;
  counter_code: string;
  idle_lock_minutes: number;
  pin_set: boolean;
  locked_until: string | null;
  updated_at: number;
}

function defaultState(): CounterLockingState {
  return {
    counterId: null,
    storeId: null,
    counterName: "this counter",
    counterCode: "",
    idleLockMinutes: DEFAULT_IDLE_LOCK_MINUTES,
    pinSet: true,
    ownerResetRequired: false,
    isLocked: false,
    lockReason: null,
  };
}

function minutes(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_IDLE_LOCK_MINUTES;
}

function isFuture(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const at = Date.parse(String(iso));
  return Number.isFinite(at) && at > Date.now();
}

export class CounterLockingService {
  private current = defaultState();
  private listeners: Array<(state: CounterLockingState) => void> = [];
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private stopWatch: (() => void) | null = null;
  private launchLockApplied = false;

  state(): CounterLockingState {
    return { ...this.current };
  }

  subscribe(listener: (state: CounterLockingState) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  idleTimeoutMs(): number {
    return this.current.idleLockMinutes * 60_000;
  }

  /** Takes the till back to its own defaults without deleting what is stored. */
  unload(): void {
    if (this.stopWatch) this.stopWatch();
    this.stopWatch = null;
    this.current = defaultState();
    this.notify();
  }

  /** Returns the current in-memory locking state (hydrated from `/api/counter/context`). */
  async hydrate(): Promise<CounterLockingState> {
    return this.state();
  }

  /**
   * The locking block of a `/api/counter/context` answer (or a claim, which
   * carries the same shape). A context that says nothing about locking changes
   * nothing: a till never invents minutes the owner did not set.
   */
  async applyContext(context: CounterContextPayload | null | undefined): Promise<CounterLockingState | null> {
    const locking = context?.locking;
    if (!locking || !locking.unlock) return null;

    const counterId = context?.counter?.id;
    if (counterId === null || counterId === undefined || String(counterId) === "") return null;

    const key = String(counterId);
    const row: LockingRow = {
      counter_id: key,
      store_id: context?.store?.id === undefined || context?.store?.id === null ? null : String(context.store.id),
      counter_name: String(context?.counter?.counter_name ?? ""),
      counter_code: String(context?.counter?.counter_code ?? ""),
      idle_lock_minutes: minutes(locking.idle_lock_minutes),
      pin_set: locking.unlock.pin_set === true,
      locked_until: locking.unlock.locked_until ?? null,
      updated_at: Date.now(),
    };

    const minutesChanged = row.idle_lock_minutes !== this.current.idleLockMinutes;
    const pinChanged = row.pin_set !== this.current.pinSet;

    this.current = {
      ...this.current,
      counterId: key,
      storeId: row.store_id,
      counterName: row.counter_name || this.current.counterName,
      counterCode: row.counter_code || this.current.counterCode,
      idleLockMinutes: row.idle_lock_minutes,
      pinSet: row.pin_set,
      ownerResetRequired: isFuture(row.locked_until),
    };
    this.notify();

    // A lock asks for a PIN the counter does not have only when the server says
    // so plainly; then there is nothing to ask for, so it opens.
    if (!row.pin_set && this.current.isLocked) {
      this.current = { ...this.current, isLocked: false, lockReason: null };
      this.notify();
      if (this.stopWatch) this.armIdleTimer();
    }

    // A context read after the watch started is usually the owner's own minutes
    // arriving for the first time, or a change to them. Waiting for the next
    // keystroke would let a till idle past the lock the owner just asked for.
    // A PIN set after the idle time ran out starts the count again too.
    if ((minutesChanged || pinChanged) && this.stopWatch && !this.current.isLocked) this.armIdleTimer();

    return this.state();
  }

  /** Reads the counter's locking block so the till knows the owner's minutes. */
  async refresh(): Promise<CounterLockingState | null> {
    const headers = { Accept: "application/json", ...(await storeDeviceService.getDeviceAuthHeaders()) };

    let context: CounterContextPayload | null = null;
    try {
      const res = await fetch(`${API_BASE_URL}/api/counter/context`, { method: "GET", headers });
      if (res.ok) context = (await res.json()) as CounterContextPayload;
    } catch {
      return null;
    }

    return await this.applyContext(context);
  }

  /** Starts counting idle time; call once when the till reaches its screens. */
  startIdleWatch(): () => void {
    if (this.stopWatch) this.stopWatch();

    const activity = () => this.recordActivity();
    const events: Array<keyof WindowEventMap> = ["mousemove", "keydown", "click"];
    events.forEach((event) => window.addEventListener(event, activity));

    this.stopWatch = () => {
      events.forEach((event) => window.removeEventListener(event, activity));
      if (this.idleTimer) clearTimeout(this.idleTimer);
      this.idleTimer = null;
    };

    this.armIdleTimer();

    return this.stopWatch;
  }

  recordActivity(): void {
    if (this.current.isLocked) return;
    this.armIdleTimer();
  }

  /** A counter with no PIN is never locked, idle or by hand: the lock screen could only offer "Log out". */
  lock(reason: "idle" | "manual" = "idle"): boolean {
    if (!this.current.pinSet) return false;
    this.closeLock(reason);
    return true;
  }

  /**
   * Locks the counter once per app launch, so opening or reloading the till
   * always asks for the counter PIN. The lock lives only in memory, so without
   * this a reload (or a fresh start with the workstation still claimed) went
   * straight to the screens and skipped the PIN. Later calls in the same launch
   * do nothing, so a remounted shell does not lock again.
   */
  lockOnLaunch(): void {
    if (this.launchLockApplied) return;
    this.launchLockApplied = true;
    this.closeLock("launch");
  }

  private closeLock(reason: "launch" | "idle" | "manual"): void {
    if (this.current.isLocked) return;
    // An admin web sign-in has no counter and so no PIN: a lock could never be opened.
    if (storeRegistryService.getActiveStore()?.counter_code === "ADMIN") return;

    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.current = { ...this.current, isLocked: true, lockReason: reason };
    this.notify();
  }

  /**
   * Answers the lock screen. The counter is named by its device token and by
   * nothing in this request, so the body carries the PIN alone (IS1).
   */
  async unlock(pin: string): Promise<CounterUnlockResult> {
    const digits = String(pin ?? "");
    if (digits === "") return { success: false, error: "Enter this counter's unlock PIN." };

    const answered =
      typeof navigator === "undefined" || navigator.onLine ? await this.unlockOnline(digits) : null;
    if (answered) return answered;

    // ONL-008: an unreachable server leaves the locked action locked. The till
    // holds no copy of the PIN and never makes the comparison itself.
    return { success: false, code: "unlock_server_unreachable", error: NO_SERVER_MESSAGE };
  }

  /** Resets the counter's in-memory lock settings. */
  async clear(_counterId?: string | number | null): Promise<void> {
    this.current = defaultState();
    this.notify();
  }

  private async unlockOnline(pin: string): Promise<CounterUnlockResult | null> {
    try {
      const auth = await storeDeviceService.getDeviceAuthHeaders();
      // The server would only answer 401 to a request without the device
      // token; say so here instead of sending a PIN that cannot be checked.
      if (!auth["X-Device-Token"]) {
        return { success: false, code: "unlock_no_device_credential", error: NO_CREDENTIAL_MESSAGE };
      }

      const headers = {
        "Content-Type": "application/json",
        Accept: "application/json",
        // The door is behind `app.version`; a build that does not state itself
        // counts as below the floor once the store requires the header.
        "X-App-Version": APP_VERSION,
        ...auth,
      };
      const res = await fetch(`${API_BASE_URL}/api/counter/unlock`, {
        method: "POST",
        headers,
        body: JSON.stringify({ pin }),
      });
      const body: any = await res.json().catch(() => ({}));

      if (res.ok && body?.success === true) {
        this.openAgain();
        return { success: true, verifiedBy: "server" };
      }

      const code = String(body?.code ?? body?.error ?? "");

      if ((res.status === 401 || res.status === 403) && code === "DEVICE_AUTH_FAILED") {
        const reason = typeof body?.message === "string" && body.message ? ` Server: ${body.message}` : "";
        return {
          success: false,
          code: "unlock_device_credential_refused",
          error: `${CREDENTIAL_REFUSED_MESSAGE}${reason}`,
        };
      }

      if (res.status === 426 && code === "APP_VERSION_TOO_OLD") {
        return {
          success: false,
          code,
          error: typeof body?.message === "string" && body.message ? body.message : UPDATE_REQUIRED_MESSAGE,
        };
      }

      if (!SERVER_VERDICT_CODES.has(code)) {
        // Reached a server that judged nothing — an error page, a 404 from a
        // build without this route, a gateway. Nothing was said about the PIN,
        // so the lock stays closed rather than being opened on a maybe.
        return null;
      }

      const error = String(body?.error ?? body?.message ?? WRONG_PIN_MESSAGE);

      if (code === "counter_unlock_locked") {
        this.current = { ...this.current, ownerResetRequired: true };
        this.notify();
      }

      return {
        success: false,
        code,
        error: error || OWNER_RESET_MESSAGE,
        remainingAttempts: typeof body?.remaining_attempts === "number" ? body.remaining_attempts : undefined,
      };
    } catch {
      // No answer at all, which says nothing about the PIN.
      return null;
    }
  }

  private openAgain(): void {
    this.current = { ...this.current, isLocked: false, lockReason: null, ownerResetRequired: false, pinSet: true };
    this.notify();
    this.armIdleTimer();
  }

  private armIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.lock(), this.idleTimeoutMs());
  }

  private notify(): void {
    const snapshot = this.state();
    this.listeners.forEach((listener) => listener(snapshot));
  }
}

export const counterLockingService = new CounterLockingService();
