import { sqliteStorage } from "../db/sqliteStorage";
import { storeDeviceService } from "./storeDeviceService";
import { deviceSessionService } from "../devices/deviceSessionService";
import { API_BASE_URL } from "../../config/env";
import { getOrCreateClientDeviceUuid, detectDeviceFriendlyName } from "./clientDeviceIdentifier";
import { publicIpService } from "../network/publicIpService";
import { validatePassword, validatePin } from "./credentialPolicy";
import {
  createStaffAccount,
  deleteStaffAccount,
  fetchStaffAccounts,
  fetchStaffRoster,
  resetStaffPin as resetStaffPinOnServer,
  unlockStaffAccount,
  updateStaffAccount,
} from "../data/serverStaff";
import {
  canAccessMenu as canAccessMenuForSubject,
  hasModulePermission,
  type PermissionSet,
} from "./accessControl";

export interface StaffUser {
  id: string;
  store_id: string;
  username: string;
  full_name: string;
  role:
    | "super_admin"
    | "admin"
    | "store_owner"
    | "manager"
    | "pharmacist"
    | "cashier"
    | "support"
    | "accountant"
    | "operator";
  is_active: boolean;
  must_change_password: boolean;
  biometric_registered: boolean;
  failed_attempts: number;
  locked_until: number | null;
  permissions: PermissionSet;
  enabled_menus?: string[];
}

export interface ActiveStaffSession {
  sessionId: string;
  counterId: string;
  counterName: string;
  counterCode: string;
  user: StaffUser;
  authenticatedAt: number;
  isLocked: boolean;
  lastActivityAt: number;
}

export interface StaffSessionConflict {
  activeSession?: {
    id: string;
    device_uuid?: string | null;
    device_name?: string | null;
    counter_id?: string | null;
    counter_name?: string | null;
    last_active_at?: string | null;
  };
  canForceOut: boolean;
}

export interface StaffAuthResult {
  success: boolean;
  error?: string;
  mustChangePassword?: boolean;
  user?: StaffUser;
  conflict?: StaffSessionConflict;
}

export interface StaffAuthOptions {
  forceOut?: boolean;
}

export interface ManageableStaffUser {
  id: string;
  name: string;
  email: string;
  username: string | null;
  role: string;
  store_id: string | null;
  allowed_store_ids?: number[] | null;
  permissions: Record<string, unknown> | string[] | null;
  locked_until: string | null;
  failed_login_attempts?: number;
  must_change_password?: boolean;
  is_biometric_enabled?: boolean;
  store?: { id: number; name: string; code: string } | null;
}

export interface ManageableStaffInput {
  name?: string;
  email?: string;
  username?: string | null;
  password?: string;
  pin?: string;
  role?: string;
  store_id?: string | number | null;
  permissions?: Record<string, unknown> | null;
}

const isNumericId = (val: string) => /^\d+$/.test(val);

/** ONL-008: with no store server in reach a credential check simply does not happen. */
const NO_SERVER_MESSAGE =
  "No connection to the store server. Sign-in is checked there, so reconnect and try again.";

export class StaffAuthService {
  private currentSession: ActiveStaffSession | null = null;
  private idleTimeoutMs = 5 * 60 * 1000; // 5 mins default
  private sessionListeners: Array<(session: ActiveStaffSession | null) => void> = [];

  constructor() {
    // B8b: an older build left the signed-in operator — with their credential
    // hashes — and their bearer token in browser storage. Nothing reads them
    // back any more, and whatever is still there is erased on boot (IS5).
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.removeItem("active_staff_session");
        localStorage.removeItem("staff_token");
      }
    } catch (_) {}
  }

  /**
   * ONL-008 / SEC-001: the counter's people are read from the store each time a
   * screen needs them, and nothing about them is kept here. A 2.5.x till cached a
   * credential hash per person, so a roster read wipes that table rather than
   * leaving it readable. A failure is the caller's to report: an empty list must
   * never be mistaken for a branch with nobody on it.
   */
  async listActiveStaff(): Promise<StaffUser[]> {
    try {
      await sqliteStorage.clearTable("staff_users");
    } catch (_) {
      // A till with no local database has nothing to wipe.
    }

    const profile = await storeDeviceService.getDeviceProfile().catch(() => null);
    const fallbackStoreId = String(profile?.store_id || "1");

    return (await fetchStaffRoster()).map((entry) => {
      const menus = entry.enabled_menus.length ? entry.enabled_menus : ["pos", "bills"];
      return {
        id: entry.id,
        store_id: entry.store_id || fallbackStoreId,
        username: entry.username,
        full_name: entry.full_name,
        role: entry.role as StaffUser["role"],
        is_active: entry.is_active,
        must_change_password: entry.must_change_password,
        biometric_registered: entry.biometric_registered,
        failed_attempts: entry.failed_attempts,
        locked_until: entry.locked_until,
        permissions: this.parseCachedPermissions(entry.permissions, entry.role),
        enabled_menus: menus,
      };
    });
  }

  onSessionChange(listener: (session: ActiveStaffSession | null) => void): () => void {
    this.sessionListeners.push(listener);
    return () => {
      this.sessionListeners = this.sessionListeners.filter((l) => l !== listener);
    };
  }

  private notifySessionChange() {
    for (const listener of this.sessionListeners) {
      listener(this.currentSession ? { ...this.currentSession } : null);
    }
  }

  getCurrentSession(): ActiveStaffSession | null {
    return this.currentSession ? { ...this.currentSession } : null;
  }

  setIdleTimeoutMinutes(minutes: number) {
    this.idleTimeoutMs = Math.max(1, minutes) * 60 * 1000;
  }

  getIdleTimeoutMs(): number {
    return this.idleTimeoutMs;
  }

  /**
   * Older builds cached a ["*"] wildcard for every role. Drop it for non-admins
   * so the role baseline (and any new override) is what actually applies.
   */
  private parseCachedPermissions(raw: unknown, role: unknown): PermissionSet {
    let parsed: PermissionSet = null;
    try {
      parsed = typeof raw === "string" ? JSON.parse(raw) : ((raw as PermissionSet) ?? null);
    } catch (_) {
      return null;
    }
    if (
      Array.isArray(parsed) &&
      parsed.length === 1 &&
      parsed[0] === "*" &&
      String(role || "") !== "super_admin"
    ) {
      return null;
    }
    return parsed;
  }

  async authenticateWithPin(
    usernameOrId: string,
    pin: string,
    options?: StaffAuthOptions
  ): Promise<StaffAuthResult> {
    const profile = await storeDeviceService.getDeviceProfile();
    const activeStore = profile?.store_id || "1";
    const localUser = await this.findStaff(usernameOrId);

    // 1. ONLINE FIRST: Authenticate with Cloud Backend API if in browser and online (skip in unit test runner)
    if (typeof window !== "undefined" && navigator.onLine && (typeof process === "undefined" || process.env.NODE_ENV !== "test")) {
      let onlineSuccessStaff: StaffUser | null = null;

      try {
        const targetUserId = localUser?.id || (isNumericId(usernameOrId) ? usernameOrId : undefined);
        const targetUsername = localUser?.username || (!isNumericId(usernameOrId) ? usernameOrId : undefined);
        const resolvedCounterId = profile?.counter_id || profile?.counter_code || "C01";
        const clientUuid = profile?.device_uuid || getOrCreateClientDeviceUuid();
        const clientDevName = profile?.device_name || detectDeviceFriendlyName();
        const publicIp = await publicIpService.getPublicIp().catch(() => null);

        const res = await fetch(`${API_BASE_URL}/api/staff/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "X-Device-UUID": clientUuid,
            ...(profile?.device_token ? { "X-Device-Token": profile.device_token } : {}),
          },
          body: JSON.stringify({
            store_id: activeStore,
            user_id: targetUserId,
            username: targetUsername,
            pin: pin,
            counter_id: resolvedCounterId,
            device_uuid: clientUuid,
            device_name: clientDevName,
            public_ip: publicIp || undefined,
            force_out: options?.forceOut === true,
          }),
        });

        if (res.ok) {
          const body = await res.json();
          if (body.success && body.user) {
            onlineSuccessStaff = {
              id: String(body.user.id),
              store_id: String(body.user.store_id || activeStore),
              username: body.user.username,
              full_name: body.user.name || body.user.username,
              role: body.user.role,
              is_active: true,
              must_change_password: Boolean(body.user.must_change_password),
              biometric_registered: false,
              failed_attempts: 0,
              locked_until: null,
              permissions: body.user.permissions || null,
              enabled_menus: body.user.enabled_menus || ["pos", "bills"],
            };
            if (body.settings) {
              try {
                const { companySettingsService } = await import("../settings/companySettingsService");
                await companySettingsService.updateLocalFromRemote(body.settings);
              } catch (_) {}
            }
          }
        } else if (res.status === 409) {
          const err = await res.json().catch(() => ({}));
          return {
            success: false,
            error: err.message || "This account is already signed in on another workstation.",
            conflict: {
              activeSession: err.active_session,
              canForceOut: Boolean(err.can_force_out),
            },
          };
        } else if (res.status === 404) {
          const err = await res.json().catch(() => ({}));
          return {
            success: false,
            error: err.message || "This workstation is not linked to a store on the server. Re-pair it.",
          };
        } else if (res.status === 401 || res.status === 403 || res.status === 422 || res.status === 423) {
          const err = await res.json().catch(() => ({}));
          return { success: false, error: err.message || "Invalid PIN." };
        }
      } catch (_) {
        // The server never answered; the check below is not made locally.
      }

      if (onlineSuccessStaff) {
        // B8b: a person's bearer token is kept nowhere — the counter's own
        // device token authorises what this till asks for.
        return await this.establishSession(onlineSuccessStaff);
      }
    }

    // ONL-008: sign-in is a server verdict. Without it the till compares nothing
    // — no cached hash, no local attempt count, no lockout of its own.
    return { success: false, error: NO_SERVER_MESSAGE };
  }

  async authenticateWithPassword(
    usernameOrId: string,
    password: string,
    options?: StaffAuthOptions
  ): Promise<StaffAuthResult> {
    const profile = await storeDeviceService.getDeviceProfile();
    const activeStore = profile?.store_id || "1";
    const localUser = await this.findStaff(usernameOrId);

    // 1. ONLINE FIRST: Authenticate with Cloud Backend API if in browser and online (skip in unit test runner)
    if (typeof window !== "undefined" && navigator.onLine && (typeof process === "undefined" || process.env.NODE_ENV !== "test")) {
      let onlineSuccessStaff: StaffUser | null = null;

      try {
        const targetUserId = localUser?.id || (isNumericId(usernameOrId) ? usernameOrId : undefined);
        const targetUsername = localUser?.username || (!isNumericId(usernameOrId) ? usernameOrId : undefined);
        const resolvedCounterId = profile?.counter_id || profile?.counter_code || "C01";
        const clientUuid = profile?.device_uuid || getOrCreateClientDeviceUuid();
        const clientDevName = profile?.device_name || detectDeviceFriendlyName();
        const publicIp = await publicIpService.getPublicIp().catch(() => null);

        const res = await fetch(`${API_BASE_URL}/api/staff/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "X-Device-UUID": clientUuid,
            ...(profile?.device_token ? { "X-Device-Token": profile.device_token } : {}),
          },
          body: JSON.stringify({
            store_id: activeStore,
            user_id: targetUserId,
            username: targetUsername,
            password: password,
            counter_id: resolvedCounterId,
            device_uuid: clientUuid,
            device_name: clientDevName,
            public_ip: publicIp || undefined,
            force_out: options?.forceOut === true,
          }),
        });

        if (res.ok) {
          const body = await res.json();
          if (body.success && body.user) {
            onlineSuccessStaff = {
              id: String(body.user.id),
              store_id: String(body.user.store_id || activeStore),
              username: body.user.username,
              full_name: body.user.name || body.user.username,
              role: body.user.role,
              is_active: true,
              must_change_password: Boolean(body.user.must_change_password),
              biometric_registered: false,
              failed_attempts: 0,
              locked_until: null,
              permissions: body.user.permissions || null,
              enabled_menus: body.user.enabled_menus || ["pos", "bills"],
            };
            if (body.settings) {
              try {
                const { companySettingsService } = await import("../settings/companySettingsService");
                await companySettingsService.updateLocalFromRemote(body.settings);
              } catch (_) {}
            }
          }
        } else if (res.status === 409) {
          const err = await res.json().catch(() => ({}));
          return {
            success: false,
            error: err.message || "This account is already signed in on another workstation.",
            conflict: {
              activeSession: err.active_session,
              canForceOut: Boolean(err.can_force_out),
            },
          };
        } else if (res.status === 404) {
          const err = await res.json().catch(() => ({}));
          return {
            success: false,
            error: err.message || "This workstation is not linked to a store on the server. Re-pair it.",
          };
        } else if (res.status === 401 || res.status === 403 || res.status === 422 || res.status === 423) {
          const err = await res.json().catch(() => ({}));
          return { success: false, error: err.message || "Invalid credentials." };
        }
      } catch (_) {
        // The server never answered; the check below is not made locally.
      }

      if (onlineSuccessStaff) {
        // B8b: a person's bearer token is kept nowhere — the counter's own
        // device token authorises what this till asks for.
        return await this.establishSession(onlineSuccessStaff);
      }
    }

    // ONL-008: same as the PIN path — the verdict comes from the server or not
    // at all.
    return { success: false, error: NO_SERVER_MESSAGE };
  }

  async adminUnlock(
    adminUsername: string,
    adminPinOrPassword: string,
    targetUsername: string
  ): Promise<{ success: boolean; error?: string }> {
    const target = await this.findStaff(targetUsername);

    // 1. ONLINE FIRST: Call backend cloud unlock API if connected
    if (typeof window !== "undefined" && navigator.onLine && (typeof process === "undefined" || process.env.NODE_ENV !== "test")) {
      try {
        const deviceHeaders = await storeDeviceService.getDeviceAuthHeaders();
        const res = await fetch(`${API_BASE_URL}/api/staff/admin-unlock`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            ...deviceHeaders,
          },
          body: JSON.stringify({
            admin_username: adminUsername.trim(),
            admin_password: adminPinOrPassword,
            user_id: target?.id || targetUsername.trim(),
          }),
        });

        if (res.ok) {
          return { success: true };
        }

        const err = await res.json().catch(() => ({}));
        // Device is unpaired/revoked: the server cannot scope the request. That
        // is said plainly rather than as a bad PIN, and the account stays locked.
        if (err?.error === "DEVICE_AUTH_FAILED") {
          return {
            success: false,
            error: "This workstation is not paired with a counter the server accepts, so it cannot unlock accounts.",
          };
        }
        return { success: false, error: err.message || "Invalid administrator credentials or unlock denied." };
      } catch (_) {
        // The server never answered the unlock.
      }
    }

    // ONL-008: an account is unlocked by the server, which knows who may do it.
    // A till with no link leaves the account locked rather than trusting a
    // locally-compared administrator PIN.
    return { success: false, error: NO_SERVER_MESSAGE };
  }

  /** ONL-008 / ONL-004: the register hashes the credential; the till files the change and keeps nothing. */
  async changePasswordOrPin(
    userId: string,
    newPassword?: string,
    newPin?: string,
    key?: string
  ): Promise<{ success: boolean; error?: string }> {
    const user = await this.findStaff(userId);
    if (!user) return { success: false, error: "User not found" };

    if (newPassword) {
      const passwordError = validatePassword(newPassword);
      if (passwordError) return { success: false, error: passwordError };
    }

    if (newPin) {
      const pinError = validatePin(newPin);
      if (pinError) return { success: false, error: pinError };
    }

    const payload: Record<string, string> = {};
    if (newPassword) payload.password = newPassword;
    if (newPin) payload.pin = newPin;
    if (Object.keys(payload).length === 0) return { success: false, error: "Nothing to change" };

    let answered: Record<string, unknown>;
    try {
      answered = await updateStaffAccount(user.id, payload, { key });
    } catch (err: any) {
      return { success: false, error: err?.message || "The server refused the credential change." };
    }

    // ONL-008: the credential never comes back to the till — only the state the
    // store now reports for this person, which the live session carries.
    if (answered && typeof answered.must_change_password === "boolean") {
      user.must_change_password = answered.must_change_password;
    }
    user.failed_attempts = 0;
    user.locked_until = null;

    if (this.currentSession && this.currentSession.user.id === user.id) {
      this.currentSession.user = { ...user };
      this.notifySessionChange();
    }

    await this.logAudit("PASSWORD_CHANGE", user, "Staff updated credentials");
    return { success: true };
  }

  async switchUser(
    newUserId: string,
    pin: string
  ): Promise<{ success: boolean; error?: string }> {
    const authRes = await this.authenticateWithPin(newUserId, pin);
    if (!authRes.success) return { success: false, error: authRes.error };

    // Note: Calling switchUser preserves the active cart and held bills!
    await this.logAudit("STAFF_SWITCH", authRes.user!, `Switched cashier to ${authRes.user?.username}`);
    return { success: true };
  }

  lockCurrentSession(): void {
    if (this.currentSession) {
      this.currentSession.isLocked = true;
      this.notifySessionChange();
      this.logAudit("SESSION_LOCKED", this.currentSession.user, "Terminal locked (manual or idle timeout)");
    }
  }

  async unlockCurrentSession(pin: string): Promise<{ success: boolean; error?: string }> {
    if (!this.currentSession) return { success: false, error: "No active session" };

    const user = this.currentSession.user;

    // 1. Online First: Verify PIN with Backend API (skip in unit test runner)
    if (typeof window !== "undefined" && navigator.onLine && (typeof process === "undefined" || process.env.NODE_ENV !== "test")) {
      try {
        const profile = await storeDeviceService.getDeviceProfile();
        const activeStore = profile?.store_id || "1";
        const resolvedCounterId = profile?.counter_id || profile?.counter_code || "C01";
        const clientUuid = profile?.device_uuid || getOrCreateClientDeviceUuid();
        const clientDevName = profile?.device_name || detectDeviceFriendlyName();
        const publicIp = await publicIpService.getPublicIp().catch(() => null);

        const res = await fetch(`${API_BASE_URL}/api/staff/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "X-Device-UUID": clientUuid,
            ...(profile?.device_token ? { "X-Device-Token": profile.device_token } : {}),
          },
          body: JSON.stringify({
            store_id: activeStore,
            user_id: user.id,
            username: user.username,
            pin: pin,
            counter_id: resolvedCounterId,
            device_uuid: clientUuid,
            device_name: clientDevName,
            public_ip: publicIp || undefined,
          }),
        });

        if (res.ok) {
          this.currentSession.isLocked = false;
          this.currentSession.lastActivityAt = Date.now();
          this.notifySessionChange();
          this.logAudit("SESSION_UNLOCKED", user, "Terminal unlocked");
          return { success: true };
        } else if (res.status === 409) {
          const err = await res.json().catch(() => ({}));
          return { success: false, error: err.message || "This account is already signed in on another workstation." };
        } else if (res.status === 401 || res.status === 403 || res.status === 422 || res.status === 423) {
          const err = await res.json().catch(() => ({}));
          return { success: false, error: err.message || "Incorrect PIN" };
        }
      } catch (_) {
        // The server never answered the unlock.
      }
    }

    // ONL-008: a locked screen stays locked without the server's verdict.
    return { success: false, error: NO_SERVER_MESSAGE };
  }

  logout(): void {
    if (this.currentSession) {
      this.logAudit("LOGOUT", this.currentSession.user, "Cashier logged out");
      this.currentSession = null;
      try {
        localStorage.removeItem("active_staff_session");
        localStorage.removeItem("staff_token");
      } catch (_) {}
      deviceSessionService.notifyLogout().catch(() => {});
      this.notifySessionChange();
    }
  }

  /**
   * End the local staff session because the server ended it (force logout or
   * revocation). Device registration and counter pairing stay intact.
   */
  handleDeviceSessionTerminated(reason: string): void {
    const user = this.currentSession?.user;
    this.currentSession = null;
    try {
      localStorage.removeItem("active_staff_session");
      localStorage.removeItem("staff_token");
    } catch (_) {}
    if (user) {
      this.logAudit("SESSION_FORCE_LOGGED_OUT", user, reason);
    }
    this.notifySessionChange();
  }

  recordActivity(): void {
    if (this.currentSession && !this.currentSession.isLocked) {
      this.currentSession.lastActivityAt = Date.now();
    }
  }

  hasPermission(module: string, action: string = "view"): boolean {
    if (!this.currentSession || this.currentSession.isLocked) return false;
    return hasModulePermission(this.currentSession.user, module, action);
  }

  canAccessMenu(menuId: string): boolean {
    if (!this.currentSession || this.currentSession.isLocked) return false;
    return canAccessMenuForSubject(this.currentSession.user, menuId);
  }

  /**
   * B8b: the counter asks, so its device token is what authorises a staff call —
   * and the store that token was issued for is the only branch it can reach.
   */
  private async getStaffAdminContext(): Promise<{ storeId: string | null }> {
    const profile = await storeDeviceService.getDeviceProfile().catch(() => null);
    const profileStore = profile?.store_id ? String(profile.store_id) : "";
    const storeId = profileStore && !/^store_/i.test(profileStore) ? profileStore : null;

    const deviceHeaders = await storeDeviceService.getDeviceAuthHeaders();
    if (!deviceHeaders["X-Device-Token"]) {
      throw new Error("Claim this terminal to a counter before managing staff accounts.");
    }

    return { storeId };
  }

  /**
   * Staff accounts this terminal may edit: its own branch, and never a Super
   * Admin or a multi-branch grant. A16b — the till asks the counter-authorised
   * twin of the panel's user controller, so those rules live in one place.
   */
  async listManageableStaff(search?: string): Promise<ManageableStaffUser[]> {
    const { storeId } = await this.getStaffAdminContext();
    const rows = await fetchStaffAccounts({ search });
    return rows
      .map((u) => u as unknown as ManageableStaffUser)
      // The server list also carries global and multi-branch accounts, and
      // Super Admins, none of which a terminal may edit or delete.
      .filter(
        (u: ManageableStaffUser) =>
          (!storeId || u.store_id === storeId) && u.role !== "super_admin"
      );
  }

  async createStaff(input: ManageableStaffInput, key?: string): Promise<ManageableStaffUser> {
    const { storeId } = await this.getStaffAdminContext();
    const payload: Record<string, unknown> = { ...input };
    delete payload.allowed_store_ids;
    if (storeId) {
      payload.store_id = storeId;
    }
    if (payload.username === "") delete payload.username;

    return (await createStaffAccount(payload, { key })) as unknown as ManageableStaffUser;
  }

  async updateStaff(id: string, input: ManageableStaffInput, key?: string): Promise<ManageableStaffUser> {
    const payload: Record<string, unknown> = { ...input };
    if (payload.password === "") delete payload.password;
    if (payload.pin === "") delete payload.pin;
    if (payload.username === "") payload.username = null;

    return (await updateStaffAccount(id, payload, { key })) as unknown as ManageableStaffUser;
  }

  async deleteStaff(id: string, key?: string): Promise<void> {
    await this.getStaffAdminContext();
    await deleteStaffAccount(id, { key });
  }

  async unlockStaff(id: string, key?: string): Promise<void> {
    await this.getStaffAdminContext();
    await unlockStaffAccount(id, { key });
  }

  async resetStaffPin(id: string, pin: string, key?: string): Promise<void> {
    await this.getStaffAdminContext();
    await resetStaffPinOnServer(id, pin, { key });
  }

  private async findStaff(usernameOrId: string): Promise<StaffUser | null> {
    // The unit runner has no store to ask, and the sign-in paths already refuse
    // there; a resolved name is a convenience, never a credential.
    if (typeof process !== "undefined" && process.env.NODE_ENV === "test") return null;

    const all = await this.listActiveStaff().catch(() => []);
    const clean = usernameOrId.toLowerCase().trim();
    return all.find((u) => u.id === usernameOrId || u.username.toLowerCase() === clean) || null;
  }

  private async establishSession(
    user: StaffUser
  ): Promise<{ success: boolean; mustChangePassword?: boolean; user: StaffUser }> {
    user.failed_attempts = 0;
    user.locked_until = null;

    const device = await storeDeviceService.getDeviceProfile().catch(() => null);
    const counterId = device?.counter_id || "cntr_default_01";
    const counterName = device?.counter_name || "Counter 01";
    const counterCode = device?.counter_code || "C01";

    const sessionId = `sess_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
    this.currentSession = {
      sessionId,
      counterId,
      counterName,
      counterCode,
      user,
      authenticatedAt: Date.now(),
      isLocked: false,
      lastActivityAt: Date.now(),
    };

    // B8b: the session — and the credential hashes it carries — stays in memory.
    // Nothing about a person is left in browser storage (IS5).

    // Record session in counter_sessions
    await sqliteStorage.insertRecord("counter_sessions", sessionId, {
      id: sessionId,
      counter_id: counterId,
      user_id: user.id,
      user_name: user.full_name,
      user_role: user.role,
      started_at: Date.now(),
      status: "active",
      opening_cash: 0,
    }).catch(() => {});

    await this.logAudit("LOGIN_SUCCESS", user, `Cashier signed in on ${counterName}`).catch(() => {});
    this.notifySessionChange();

    return {
      success: true,
      mustChangePassword: user.must_change_password,
      user,
    };
  }

  private async logAudit(eventType: string, user: StaffUser | { id: string; full_name?: string; username?: string }, details: string): Promise<void> {
    try {
      const id = `sec_log_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
      await sqliteStorage.insertRecord("security_audit_logs", id, {
        id,
        event_type: eventType,
        user_id: user.id,
        user_name: user.full_name || user.username || "Unknown",
        counter_id: this.currentSession?.counterId || "Counter Station",
        details,
        ip_address: "127.0.0.1",
        created_at: Date.now(),
        synced: 0,
      });
    } catch (_) {}
  }

  /**
   * Push locally recorded offline security events to the cloud when the link
   * is available. Successfully uploaded rows are marked synced.
   */
  async flushOfflineAudit(): Promise<number> {
    if (typeof fetch !== "function") return 0;
    const logs = (await sqliteStorage.findAll<any>("security_audit_logs").catch(() => [])) || [];
    const pending = logs.filter((entry) => !entry.synced);
    if (pending.length === 0) return 0;

    const batch = pending.slice(0, 100);
    const profile = await storeDeviceService.getDeviceProfile().catch(() => null);

    try {
      const deviceHeaders = await storeDeviceService.getDeviceAuthHeaders();
      const res = await fetch(`${API_BASE_URL}/api/sync/push/security-audit`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...deviceHeaders,
        },
        body: JSON.stringify({
          store_id: profile?.store_id || "1",
          device_uuid: profile?.device_uuid || getOrCreateClientDeviceUuid(),
          events: batch.map((entry) => ({
            id: entry.id,
            event_type: entry.event_type,
            user_id: entry.user_id,
            user_name: entry.user_name,
            counter_id: entry.counter_id,
            details: entry.details,
            ip_address: entry.ip_address,
            created_at: entry.created_at,
          })),
        }),
      });

      if (!res.ok) return 0;

      for (const entry of batch) {
        await sqliteStorage.insertRecord("security_audit_logs", entry.id, {
          ...entry,
          synced: 1,
          synced_at: Date.now(),
        }).catch(() => {});
      }
      return batch.length;
    } catch {
      return 0;
    }
  }
}

export const staffAuthService = new StaffAuthService();
