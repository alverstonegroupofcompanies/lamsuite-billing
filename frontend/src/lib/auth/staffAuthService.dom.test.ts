import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { staffAuthService } from "./staffAuthService";
import { storeDeviceService } from "./storeDeviceService";
import { counterSequenceService } from "./counterSequenceService";
import { sqliteStorage } from "../db/sqliteStorage";

/** Staff doors are counter-authorised: the terminal has to hold a device token. */
function claimTerminal() {
  vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({
    "X-Device-Token": "test-device-token",
  } as any);
}

const TEST_CASHIER_PIN = "6153";
const TEST_MANAGER_PASSWORD = "test-manager-pass-91";
const TEST_ADMIN_PIN = "9071";

async function seedTestStaff(): Promise<void> {
  const existing = await sqliteStorage.findAll<any>("staff_users");
  for (const user of existing || []) {
    if (user.id.startsWith("test_usr_")) {
      await sqliteStorage.deleteRecord("staff_users", user.id);
    }
  }

  const records = [
    {
      id: "test_usr_admin",
      username: "test_admin",
      full_name: "Test Administrator",
      role: "admin",
    },
    {
      id: "test_usr_manager",
      username: "test_manager",
      full_name: "Test Manager",
      role: "manager",
    },
    {
      id: "test_usr_cashier",
      username: "test_cashier",
      full_name: "Test Cashier",
      role: "cashier",
    },
  ];

  for (const record of records) {
    await sqliteStorage.insertRecord("staff_users", record.id, {
      id: record.id,
      store_id: "1",
      username: record.username,
      full_name: record.full_name,
      role: record.role,
      // ONL-008: the mirror is a roster, not a credential store.
      password_hash: "",
      pin_hash: "",
      is_active: 1,
      must_change_password: 0,
      biometric_registered: 0,
      failed_attempts: 0,
      locked_until: null,
      permissions_json: JSON.stringify(record.role === "cashier" ? ["pos.bill", "bills.view"] : ["*"]),
      enabled_menus_json: JSON.stringify(["pos", "bills"]),
      updated_at: Date.now(),
    });
  }
}

function loginReply(user: Record<string, unknown>, status = 200) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ success: status === 200, user: { id: "test_usr_cashier", ...user } }),
  }));
}

describe("StaffAuthService and Multi-Counter Sequencing", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(async () => {
    await sqliteStorage.initDatabase();
    await seedTestStaff();
    staffAuthService.logout();
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("authenticates a cashier with the PIN the server checked", async () => {
    process.env.NODE_ENV = "development";
    vi.stubGlobal(
      "fetch",
      loginReply({
        store_id: "1",
        username: "test_cashier",
        name: "Test Cashier",
        role: "cashier",
        permissions: ["pos.bill", "bills.view"],
        enabled_menus: ["pos", "bills"],
      })
    );

    const res = await staffAuthService.authenticateWithPin("test_cashier", TEST_CASHIER_PIN);
    expect(res.success).toBe(true);
    expect(res.user?.username).toBe("test_cashier");
    expect(res.user?.role).toBe("cashier");
    // The mirror the till keeps answers nothing about credentials.
    expect(res.user?.password_hash).toBeUndefined();
    expect(res.user?.pin_hash).toBeUndefined();

    const session = staffAuthService.getCurrentSession();
    expect(session).not.toBeNull();
    expect(session?.user.username).toBe("test_cashier");
    expect(session?.isLocked).toBe(false);
  });

  it("authenticates a manager on the server's password verdict", async () => {
    process.env.NODE_ENV = "development";
    vi.stubGlobal(
      "fetch",
      loginReply({
        store_id: "1",
        username: "test_manager",
        name: "Test Manager",
        role: "manager",
        permissions: ["*"],
        enabled_menus: ["pos", "bills"],
      })
    );

    const res = await staffAuthService.authenticateWithPassword("test_manager", TEST_MANAGER_PASSWORD);
    expect(res.success).toBe(true);
    expect(res.user?.role).toBe("manager");
  });

  it("carries the server's lockout answer and counts no attempts of its own", async () => {
    process.env.NODE_ENV = "development";
    const before = await sqliteStorage.findById<any>("staff_users", "test_usr_cashier");

    const fetchMock = vi.fn(async (url: any) => {
      if (String(url).includes("/api/staff/admin-unlock")) {
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      }
      return {
        ok: false,
        status: 423,
        json: async () => ({
          success: false,
          message: "Account locked for 15 minutes due to 5 failed attempts. Contact Admin to unlock immediately.",
          remaining_attempts: 0,
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await staffAuthService.authenticateWithPin("test_cashier", "0000");
    expect(res.success).toBe(false);
    expect(res.error).toContain("Account locked for 15 minutes");
    expect(res.error).not.toContain("no connection");

    const after = await sqliteStorage.findById<any>("staff_users", "test_usr_cashier");
    expect(after.failed_attempts).toBe(before.failed_attempts);
    expect(after.locked_until).toBe(before.locked_until);

    // An administrator unlock is a server call; the till has no local answer for it.
    claimTerminal();
    const unlock = await staffAuthService.adminUnlock("test_admin", TEST_ADMIN_PIN, "test_cashier");
    expect(unlock.success).toBe(true);
    expect(
      fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/staff/admin-unlock"))
    ).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it("rejects weak password and PIN changes", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const weakPin = await staffAuthService.changePasswordOrPin("test_usr_cashier", undefined, "1234");
    expect(weakPin.success).toBe(false);
    expect(weakPin.error).toContain("sequence");

    const weakPassword = await staffAuthService.changePasswordOrPin("test_usr_cashier", "short", undefined);
    expect(weakPassword.success).toBe(false);
    expect(weakPassword.error).toContain("at least 8");

    // A credential the till can already reject is never sent to the register.
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("hands a credential change to the server and keeps the server's answer", async () => {
    claimTerminal();
    const calls: Array<{ url: string; init: any }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        calls.push({ url: String(url), init });
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 44, name: "Test Cashier", must_change_password: false }),
        };
      })
    );

    const res = await staffAuthService.changePasswordOrPin("test_usr_cashier", "brand-new-pass-12", "2574");
    expect(res.success).toBe(true);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/api/till/staff/test_usr_cashier");
    expect(calls[0].init.method).toBe("PUT");
    const body = JSON.parse(calls[0].init.body);
    expect(body).toEqual({ password: "brand-new-pass-12", pin: "2574" });
    // The register hashes; the till never ships a hash of its own choosing.
    expect(body.password_hash).toBeUndefined();
    expect(body.pin_hash).toBeUndefined();

    // And it keeps none either: the mirror the change touches holds no credential.
    const server = await sqliteStorage.findById<any>("staff_users", "test_usr_cashier");
    expect(server.password_hash).toBe("");
    expect(server.pin_hash).toBe("");

    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
    vi.unstubAllGlobals();
  });

  it("keeps the signed-in person's session on the server's answer", async () => {
    claimTerminal();
    process.env.NODE_ENV = "development";
    vi.stubGlobal(
      "fetch",
      loginReply({
        store_id: "1",
        username: "test_cashier",
        name: "Test Cashier",
        role: "cashier",
        permissions: ["pos.bill"],
        enabled_menus: ["pos"],
      })
    );
    await staffAuthService.authenticateWithPin("test_cashier", TEST_CASHIER_PIN);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ id: 44, name: "Renamed Cashier", must_change_password: true }),
      }))
    );

    const res = await staffAuthService.changePasswordOrPin("test_usr_cashier", undefined, "2574");
    expect(res.success).toBe(true);

    const session = staffAuthService.getCurrentSession();
    const server = await sqliteStorage.findById<any>("staff_users", "test_usr_cashier");
    expect(session?.user.must_change_password).toBe(Boolean(server.must_change_password));
    expect(session?.user.must_change_password).toBe(true);
    vi.unstubAllGlobals();
  });

  it("changes nothing local when the server refuses the credential change", async () => {
    claimTerminal();
    const before = await sqliteStorage.findById<any>("staff_users", "test_usr_cashier");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 422,
        json: async () => ({ message: "This PIN has been used before on this account." }),
      }))
    );

    const res = await staffAuthService.changePasswordOrPin("test_usr_cashier", undefined, "2574");
    expect(res.success).toBe(false);
    expect(res.error).toContain("used before");

    const after = await sqliteStorage.findById<any>("staff_users", "test_usr_cashier");
    expect(after.must_change_password).toBe(before.must_change_password);
    expect(after.password_hash).toBe("");
    expect(after.pin_hash).toBe("");

    // Nothing is held back for a later sync either.
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
    vi.unstubAllGlobals();
  });

  it("generates distinct, collision-free numbering sequences for two concurrent counters", async () => {
    const fy = "2026-27";
    // Counter 01 bills 3 invoices
    const c1Num1 = await counterSequenceService.getNextDocumentNumber("cntr_01", "C01", "invoice", fy);
    const c1Num2 = await counterSequenceService.getNextDocumentNumber("cntr_01", "C01", "invoice", fy);
    const c1Num3 = await counterSequenceService.getNextDocumentNumber("cntr_01", "C01", "invoice", fy);

    // Counter 02 bills 2 invoices
    const c2Num1 = await counterSequenceService.getNextDocumentNumber("cntr_02", "C02", "invoice", fy);
    const c2Num2 = await counterSequenceService.getNextDocumentNumber("cntr_02", "C02", "invoice", fy);

    expect(c1Num1).toBe("C01-INV-1001");
    expect(c1Num2).toBe("C01-INV-1002");
    expect(c1Num3).toBe("C01-INV-1003");

    expect(c2Num1).toBe("C02-INV-1001");
    expect(c2Num2).toBe("C02-INV-1002");

    // All 5 invoice numbers are guaranteed unique
    const set = new Set([c1Num1, c1Num2, c1Num3, c2Num1, c2Num2]);
    expect(set.size).toBe(5);
  });
});
