import { sqliteStorage } from "../db/sqliteStorage";
import { storeDeviceService } from "./storeDeviceService";
import { deviceSessionService } from "../devices/deviceSessionService";
import { API_BASE_URL } from "../../config/env";
import { getOrCreateClientDeviceUuid, detectDeviceFriendlyName } from "./clientDeviceIdentifier";
import { publicIpService } from "../network/publicIpService";
import { validatePassword, validatePin } from "./credentialPolicy";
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

  async cleanupSyntheticDemoUsers(): Promise<void> {
    if (typeof process !== "undefined" && process.env.NODE_ENV === "test") {
      return;
    }
    try {
      const all = await sqliteStorage.findAll<any>("staff_users");
      for (const u of all || []) {
        if (
          u.full_name?.includes("Rahul Verma") ||
          u.full_name?.includes("Ananya Nair") ||
          u.full_name?.includes("Naveen Raj") ||
          u.full_name?.includes("Reshma Pillai") ||
          u.full_name?.includes("Deepak Nair") ||
          u.full_name?.includes("Arun Kumar")
        ) {
          await sqliteStorage.deleteRecord("staff_users", u.id);
        }
      }
    } catch (_) {}
  }

  /**
   * ONL-008 / SEC-001: the counter reads its own staff list from the server and
   * mirrors the names, roles and menus its screens show. No credential is part of
   * that mirror, so nothing on this machine can answer a sign-in by itself.
   */
  async syncStaffFromBackend(storeId?: string): Promise<StaffUser[]> {
    if (typeof process !== "undefined" && process.env.NODE_ENV === "test") {
      return [];
    }
    const activeStore = String(storeId || (await storeDeviceService.getDeviceProfile())?.store_id || "1");

    let rows: any[];
    try {
      // The device token already scopes the answer to this counter's branch. A
      // local registry key ("store_main") would be refused as a tenant violation.
      const params = new URLSearchParams({ per_page: "100" });
      if (isNumericId(activeStore)) params.set("store_id", activeStore);
      const data = await this.staffAdminRequest<any>(`/staff?${params.toString()}`);
      // Anything that is not a list says nothing about who works here, and must
      // not be taken as "nobody" and prune the mirror.
      if (!Array.isArray(data?.data) && !Array.isArray(data)) return [];
      rows = Array.isArray(data?.data) ? data.data : data;
    } catch (_) {
      return [];
    }

    const currentLocal = (await sqliteStorage.findAll<any>("staff_users")) || [];
    const incomingIds = new Set<string>();
    const incomingUsernames = new Set<string>();
    const syncedStaff: StaffUser[] = [];

    for (const u of rows) {
      const serverId = String(u.id);
      const username = String(u.username || u.email || "");
      const parsedLock = u.locked_until ? Date.parse(String(u.locked_until)) : NaN;
      const staff: StaffUser = {
        id: serverId,
        store_id: String(u.store_id ?? activeStore),
        username,
        full_name: u.name || username,
        role: (u.role || "cashier") as StaffUser["role"],
        is_active: true,
        must_change_password: Boolean(u.must_change_password),
        biometric_registered: Boolean(u.is_biometric_enabled),
        failed_attempts: Number(u.failed_login_attempts || 0),
        locked_until: Number.isFinite(parsedLock) ? parsedLock : null,
        permissions: u.permissions || null,
        enabled_menus: u.enabled_menus || ["pos", "bills"],
      };

      await sqliteStorage.insertRecord("staff_users", serverId, {
        id: serverId,
        store_id: staff.store_id,
        username,
        full_name: staff.full_name,
        role: staff.role,
        // The columns stay for an upgrading till and stay empty: a credential the
        // till holds is one the till could check without the store server.
        password_hash: "",
        pin_hash: "",
        is_active: 1,
        must_change_password: staff.must_change_password ? 1 : 0,
        biometric_registered: staff.biometric_registered ? 1 : 0,
        failed_attempts: staff.failed_attempts,
        locked_until: staff.locked_until,
        permissions_json: staff.permissions ? JSON.stringify(staff.permissions) : null,
        enabled_menus_json: JSON.stringify(staff.enabled_menus || []),
        cache_synced_at: Date.now(),
        updated_at: Date.now(),
      });

      incomingIds.add(serverId);
      incomingUsernames.add(username.toLowerCase());
      syncedStaff.push(staff);
    }

    // A person the server stopped listing cannot sign in here, and the row the
    // till kept for them — a hash an older build cached included — goes with them.
    for (const u of currentLocal) {
      const localStore = String(u.store_id);
      if (localStore !== activeStore && !syncedStaff.some((x) => x.store_id === localStore)) continue;
      if (incomingIds.has(String(u.id))) continue;
      if (incomingUsernames.has(String(u.username || "").toLowerCase())) continue;
      await sqliteStorage.deleteRecord("staff_users", u.id).catch(() => {});
    }

    this.flushOfflineAudit().catch(() => {});
    return syncedStaff;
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

  async listActiveStaff(
    storeId?: string,
    storeMeta?: { name?: string; code?: string; alias?: string }
  ): Promise<StaffUser[]> {
    await this.cleanupSyntheticDemoUsers();
    const activeStore = String(storeId || (await storeDeviceService.getDeviceProfile())?.store_id || "1");

    // 1. ONLINE FIRST: Attempt to sync real staff users from backend
    try {
      const remoteStaff = await this.syncStaffFromBackend(activeStore);
      if (remoteStaff.length > 0) {
        return remoteStaff;
      }
    } catch (_) {}

    // 2. The mirror of the last server roster, for the screens only.
    let raw = await sqliteStorage.findAll<any>("staff_users");
    // Legacy installs tag the local store with a "store_*" key while synced
    // rows carry the numeric server id. The sqlite file is already per-store,
    // so a local key must not filter the roster down to nothing.
    const isLocalStoreKey = /^store_/i.test(activeStore);
    let storeMatching = (raw || []).filter(
      (u) => Boolean(u.is_active) && (isLocalStoreKey || String(u.store_id) === activeStore)
    );

    return Promise.all(
      storeMatching.map(async (u) => ({
        id: u.id,
        store_id: u.store_id,
        username: u.username,
        full_name: u.full_name,
        role: u.role,
        is_active: Boolean(u.is_active),
        must_change_password: Boolean(u.must_change_password),
        biometric_registered: Boolean(u.biometric_registered),
        failed_attempts: Number(u.failed_attempts || 0),
        locked_until: u.locked_until ? Number(u.locked_until) : null,
        permissions: this.parseCachedPermissions(u.permissions_json, u.role),
        enabled_menus: u.enabled_menus_json ? JSON.parse(u.enabled_menus_json) : [],
      }))
    );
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
          if (target) {
            target.failed_attempts = 0;
            target.locked_until = null;
            await this.persistUserRecord(target).catch(() => {});
          }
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

  /** ONL-001: the register hashes and stores a credential; the till only mirrors its answer. */
  async changePasswordOrPin(
    userId: string,
    newPassword?: string,
    newPin?: string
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

    let answered: any;
    try {
      answered = await this.staffAdminRequest<any>(`/staff/${user.id}`, { method: "PUT", body: payload });
    } catch (err: any) {
      return { success: false, error: err?.message || "The server refused the credential change." };
    }

    // ONL-008: the credential is not copied to the till even after the server
    // takes it — the mirror only tracks the state the server reported.
    if (answered && typeof answered.must_change_password === "boolean") {
      user.must_change_password = answered.must_change_password;
    }
    user.failed_attempts = 0;
    user.locked_until = null;
    await this.persistUserRecord(user);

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
   * Read-only directory of staff cached for the active store. Credentials are
   * never returned.
   */
  async listStaffDirectory(storeId?: string): Promise<Array<{
    id: string;
    full_name: string;
    username: string;
    role: string;
    is_active: boolean;
    is_locked: boolean;
    locked_until: number | null;
    biometric_registered: boolean;
    permission_overrides: number;
  }>> {
    await this.cleanupSyntheticDemoUsers();
    const activeStore = String(storeId || (await storeDeviceService.getDeviceProfile())?.store_id || "1");
    const isLocalStoreKey = /^store_/i.test(activeStore);
    const raw = await sqliteStorage.findAll<any>("staff_users");
    return (raw || [])
      .filter((u) => isLocalStoreKey || String(u.store_id) === activeStore)
      .map((u) => {
        let permissions: PermissionSet = null;
        try {
          permissions = u.permissions_json ? JSON.parse(u.permissions_json) : null;
        } catch (_) {
          permissions = null;
        }
        const lockedUntil = u.locked_until ? Number(u.locked_until) : null;
        return {
          id: String(u.id),
          full_name: String(u.full_name || u.username || "Staff"),
          username: String(u.username || ""),
          role: String(u.role || "cashier"),
          is_active: Boolean(u.is_active),
          is_locked: Boolean(lockedUntil && lockedUntil > Date.now()),
          locked_until: lockedUntil,
          biometric_registered: Boolean(u.biometric_registered),
          permission_overrides:
            permissions && !Array.isArray(permissions) && typeof permissions === "object"
              ? Object.keys(permissions).length
              : 0,
        };
      })
      .sort((a, b) => a.full_name.localeCompare(b.full_name));
  }

  /**
   * Build headers for the staff API. B8b: the counter asks, so its device token
   * is what authorises the call and the store that token was issued for is the
   * only branch it can reach.
   */
  private async getStaffAdminContext(): Promise<{ headers: Record<string, string>; storeId: string | null }> {
    const profile = await storeDeviceService.getDeviceProfile().catch(() => null);
    const profileStore = profile?.store_id ? String(profile.store_id) : "";
    const storeId = profileStore && !/^store_/i.test(profileStore) ? profileStore : null;

    const deviceHeaders = await storeDeviceService.getDeviceAuthHeaders();
    if (!deviceHeaders["X-Device-Token"]) {
      throw new Error("Claim this terminal to a counter before managing staff accounts.");
    }

    return {
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(storeId ? { "X-Store-Id": storeId } : {}),
        ...deviceHeaders,
      },
      storeId,
    };
  }

  private async staffAdminRequest<T>(
    path: string,
    options?: { method?: string; body?: unknown }
  ): Promise<T> {
    const { headers } = await this.getStaffAdminContext();
    // A16b: /api/admin/users answers for a person only. The till calls the
    // counter-authorised twin of the same controller.
    const res = await fetch(`${API_BASE_URL}/api/till${path}`, {
      method: options?.method || "GET",
      headers,
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as any)?.message || `Staff request failed (HTTP ${res.status}).`);
    }
    return data as T;
  }

  /**
   * Staff accounts visible to the signed-in operator (this store plus global
   * administrators). Requires the users.view permission server-side.
   */
  async listManageableStaff(search?: string): Promise<ManageableStaffUser[]> {
    const { storeId } = await this.getStaffAdminContext();
    const params = new URLSearchParams({ per_page: "100" });
    if (search && search.trim()) params.set("search", search.trim());
    if (storeId) params.set("store_id", storeId);

    const data = await this.staffAdminRequest<any>(`/staff?${params.toString()}`);
    const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
    return rows
      .map((u: any) => ({
        ...u,
        id: String(u.id),
        store_id: u.store_id === null || u.store_id === undefined ? null : String(u.store_id),
      }))
      // The server list also carries global and multi-branch accounts, and
      // Super Admins, none of which a terminal may edit or delete.
      .filter(
        (u: ManageableStaffUser) =>
          (!storeId || u.store_id === storeId) && u.role !== "super_admin"
      );
  }

  async createStaff(input: ManageableStaffInput): Promise<ManageableStaffUser> {
    const { storeId } = await this.getStaffAdminContext();
    const payload: Record<string, unknown> = { ...input };
    delete payload.allowed_store_ids;
    if (storeId) {
      payload.store_id = storeId;
    }
    if (payload.username === "") delete payload.username;

    const created = await this.staffAdminRequest<any>("/staff", { method: "POST", body: payload });
    void this.syncStaffFromBackend().catch(() => {});
    return created;
  }

  async updateStaff(id: string, input: ManageableStaffInput): Promise<ManageableStaffUser> {
    const payload: Record<string, unknown> = { ...input };
    if (payload.password === "") delete payload.password;
    if (payload.pin === "") delete payload.pin;
    if (payload.username === "") payload.username = null;

    const updated = await this.staffAdminRequest<any>(`/staff/${id}`, { method: "PUT", body: payload });
    void this.syncStaffFromBackend().catch(() => {});
    return updated;
  }

  async deleteStaff(id: string): Promise<void> {
    await this.staffAdminRequest(`/staff/${id}`, { method: "DELETE" });
    void this.syncStaffFromBackend().catch(() => {});
  }

  async unlockStaff(id: string): Promise<void> {
    await this.staffAdminRequest(`/staff/${id}/unlock`, { method: "POST" });
    void this.syncStaffFromBackend().catch(() => {});
  }

  async resetStaffPin(id: string, pin: string): Promise<void> {
    await this.staffAdminRequest(`/staff/${id}/reset-pin`, { method: "POST", body: { pin } });
    void this.syncStaffFromBackend().catch(() => {});
  }

  private async findStaff(usernameOrId: string): Promise<StaffUser | null> {
    const all = await this.listActiveStaff();
    const clean = usernameOrId.toLowerCase().trim();
    return all.find((u) => u.id === usernameOrId || u.username.toLowerCase() === clean) || null;
  }

  private async establishSession(
    user: StaffUser
  ): Promise<{ success: boolean; mustChangePassword?: boolean; user: StaffUser }> {
    user.failed_attempts = 0;
    user.locked_until = null;
    await this.persistUserRecord(user).catch(() => {});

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

  private async persistUserRecord(user: StaffUser): Promise<void> {
    try {
      // Find if user already exists by username or id and delete to prevent UNIQUE constraint violation
      const all = await sqliteStorage.findAll<any>("staff_users").catch(() => []);
      for (const u of all || []) {
        if (u.username === user.username || String(u.id) === String(user.id)) {
          await sqliteStorage.deleteRecord("staff_users", u.id).catch(() => {});
        }
      }

      await sqliteStorage.insertRecord("staff_users", user.id, {
        id: user.id,
        store_id: user.store_id,
        username: user.username,
        full_name: user.full_name,
        role: user.role,
        // Written empty on purpose: whatever an older build cached here is
        // overwritten the first time this person's row is touched (ONL-008).
        password_hash: "",
        pin_hash: "",
        is_active: user.is_active ? 1 : 0,
        must_change_password: user.must_change_password ? 1 : 0,
        biometric_registered: user.biometric_registered ? 1 : 0,
        failed_attempts: user.failed_attempts || 0,
        locked_until: user.locked_until,
        permissions_json: user.permissions ? JSON.stringify(user.permissions) : null,
        enabled_menus_json: JSON.stringify(user.enabled_menus || []),
        updated_at: Date.now(),
      });
    } catch (e) {
      console.warn("Could not persist staff user record:", e);
    }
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
