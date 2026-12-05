import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { staffAuthService } from "./staffAuthService";
import { storeDeviceService } from "./storeDeviceService";
import { sqliteStorage } from "../db/sqliteStorage";

/**
 * ONL-008 / SEC-001 — a credential is checked by the store server and nowhere
 * else. The till keeps a staff mirror for its screens, and that mirror carries no
 * hash, so with no link the answer is a refusal rather than a local comparison.
 */

const CASHIER_LOGIN = {
  success: true,
  token: "never-kept",
  user: {
    id: "srv_cashier_9",
    store_id: "1",
    username: "server_cashier",
    name: "Server Cashier",
    role: "cashier",
    permissions: ["pos.bill"],
    enabled_menus: ["pos"],
  },
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function seedHashedCashier(): Promise<void> {
  await sqliteStorage.insertRecord("staff_users", "legacy_cashier", {
    id: "legacy_cashier",
    store_id: "1",
    username: "legacy_cashier",
    full_name: "Legacy Cashier",
    role: "cashier",
    password_hash: "$2y$10$eddzfvbKkdbJLhchDI4GOOXY9U32xweVKUbxXyZk0O5B.w1GmCG3a",
    pin_hash: "$2y$10$hTzMsa5MFZkXttfaY0htQeiuj8fWX6Wei0rR0jOO497evXtbTU38S",
    is_active: 1,
    must_change_password: 0,
    biometric_registered: 0,
    failed_attempts: 0,
    locked_until: null,
    permissions_json: JSON.stringify(["pos.bill"]),
    enabled_menus_json: JSON.stringify(["pos"]),
    updated_at: Date.now(),
  });
}

describe("StaffAuthService server-only credentials (ONL-008)", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(async () => {
    await sqliteStorage.initDatabase();
    const existing = await sqliteStorage.findAll<any>("staff_users");
    for (const user of existing || []) {
      await sqliteStorage.deleteRecord("staff_users", user.id);
    }
    staffAuthService.logout();

    // Out of the unit-test runner, where the network branch is skipped by design.
    process.env.NODE_ENV = "development";
    vi.spyOn(storeDeviceService, "getDeviceProfile").mockResolvedValue({
      store_id: "1",
      counter_id: "C01",
      counter_code: "C01",
      counter_name: "Front Counter",
      device_uuid: "device_offline_vault",
    } as any);
    vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({
      "X-Device-Token": "test-counter-device-token",
    } as any);
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    staffAuthService.logout();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("signs in and unlocks on the server's verdict", async () => {
    const calls = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/staff/login")) return jsonResponse(CASHIER_LOGIN);
      throw new TypeError(`Network disabled in test: ${url}`);
    });
    vi.stubGlobal("fetch", calls);

    const ok = await staffAuthService.authenticateWithPin("server_cashier", "4826");
    expect(ok.success).toBe(true);
    expect(ok.user?.id).toBe("srv_cashier_9");

    // A bearer token for the person is kept nowhere (B8b).
    expect(localStorage.getItem("staff_token")).toBeNull();
    expect(JSON.stringify(staffAuthService.getCurrentSession())).not.toContain("never-kept");

    staffAuthService.lockCurrentSession();
    const unlocked = await staffAuthService.unlockCurrentSession("4826");
    expect(unlocked.success).toBe(true);
    expect(staffAuthService.getCurrentSession()?.isLocked).toBe(false);
    expect(calls.mock.calls.filter((c) => String(c[0]).includes("/api/staff/login"))).toHaveLength(2);
  });

  it("refuses a sign-in, an admin unlock and a session unlock when the server cannot answer", async () => {
    await seedHashedCashier();
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("Failed to fetch: connection reset");
    }));

    const pin = await staffAuthService.authenticateWithPin("legacy_cashier", "4826");
    expect(pin.success).toBe(false);
    expect(pin.error).toMatch(/no connection to the store server/i);
    expect(staffAuthService.getCurrentSession()).toBeNull();

    const password = await staffAuthService.authenticateWithPassword("legacy_cashier", "StoreCashier@2026!");
    expect(password.success).toBe(false);
    expect(password.error).toMatch(/no connection/i);

    const unlock = await staffAuthService.adminUnlock("legacy_cashier", "4826", "legacy_cashier");
    expect(unlock.success).toBe(false);

    const session = await staffAuthService.authenticateWithPin("server_cashier", "4826");
    expect(session.success).toBe(false);
    staffAuthService.lockCurrentSession();
    expect((await staffAuthService.unlockCurrentSession("4826")).success).toBe(false);
  });

  it("caches no credential, and clears what an older build left behind", async () => {
    await seedHashedCashier();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/till/staff")) {
          return jsonResponse({
            data: [
              {
                id: 9,
                store_id: 1,
                name: "Server Cashier",
                username: "server_cashier",
                role: "cashier",
                password: "$2y$10$leaked",
                pin_hash: "$2y$10$leakedpin",
                must_change_password: false,
                is_biometric_enabled: false,
                failed_login_attempts: 0,
                locked_until: null,
                permissions: null,
                enabled_menus: ["pos"],
              },
            ],
          });
        }
        throw new TypeError(`Network disabled in test: ${url}`);
      })
    );

    const roster = await staffAuthService.syncStaffFromBackend("1");
    expect(roster.map((u) => u.username)).toEqual(["server_cashier"]);
    expect(JSON.stringify(roster)).not.toContain("$2y$10$");

    const rows = await sqliteStorage.findAll<any>("staff_users");
    expect(rows).toHaveLength(1);
    expect(rows[0].password_hash).toBe("");
    expect(rows[0].pin_hash).toBe("");
    // The legacy row carried a hash the till could compare; it is gone with the sync.
    expect(rows.find((r) => r.id === "legacy_cashier")).toBeUndefined();
  });

  it("uploads security audit events the till logged while it had no link", async () => {
    const existingLogs = await sqliteStorage.findAll<any>("security_audit_logs");
    for (const log of existingLogs || []) {
      await sqliteStorage.deleteRecord("security_audit_logs", log.id);
    }

    await sqliteStorage.insertRecord("security_audit_logs", "test_audit_1", {
      id: "test_audit_1",
      event_type: "LOGIN_SUCCESS",
      user_id: "srv_cashier_9",
      user_name: "Server Cashier",
      counter_id: "C01",
      details: "Signed in",
      ip_address: "127.0.0.1",
      created_at: Date.now(),
      synced: 0,
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/sync/push/security-audit")) {
        return jsonResponse({ success: true, ingested_count: 1 });
      }
      throw new TypeError(`Network disabled in test: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const uploaded = await staffAuthService.flushOfflineAudit();
    expect(uploaded).toBe(1);

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    expect(body.events[0].event_type).toBe("LOGIN_SUCCESS");
    expect(body.events[0].id).toBe("test_audit_1");

    const stored = await sqliteStorage.findById<any>("security_audit_logs", "test_audit_1");
    expect(stored?.synced).toBe(1);

    expect(await staffAuthService.flushOfflineAudit()).toBe(0);
  });
});
