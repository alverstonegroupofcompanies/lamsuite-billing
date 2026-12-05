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

const ROSTER = [
  {
    id: "test_usr_admin",
    store_id: 1,
    name: "Test Administrator",
    username: "test_admin",
    role: "admin",
    permissions: ["*"],
    enabled_menus: ["pos", "bills"],
  },
  {
    id: "test_usr_manager",
    store_id: 1,
    name: "Test Manager",
    username: "test_manager",
    role: "manager",
    permissions: ["*"],
    enabled_menus: ["pos", "bills"],
  },
  {
    id: "test_usr_cashier",
    store_id: 1,
    name: "Test Cashier",
    username: "test_cashier",
    role: "cashier",
    permissions: ["pos.bill", "bills.view"],
    enabled_menus: ["pos", "bills"],
  },
];

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

/**
 * T3.2: the roster is a server read. A test that needs a person to exist answers
 * `/api/till/staff` — there is nothing on the device to seed any more.
 */
function stubRoster() {
  claimTerminal();
  return vi.fn(async (url: any, init?: any) => {
    if (String(url).includes("/api/till/staff")) {
      if ((init?.method ?? "GET") === "GET") return jsonResponse({ data: ROSTER, current_page: 1, last_page: 1 });
      return jsonResponse({ id: 44, name: "Test Cashier", must_change_password: false });
    }
    return jsonResponse({ id: "test_usr_cashier", username: "test_cashier", name: "Test Cashier", role: "cashier" });
  });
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
    await sqliteStorage.clearTable("staff_users");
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
    // The roster the till reads says nothing about credentials.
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
    claimTerminal();

    const fetchMock = vi.fn(async (url: any) => {
      if (String(url).includes("/api/staff/admin-unlock")) {
        return jsonResponse({ success: true });
      }
      if (String(url).includes("/api/till/staff")) {
        return jsonResponse({ data: ROSTER, current_page: 1, last_page: 1 });
      }
      return jsonResponse(
        {
          success: false,
          message: "Account locked for 15 minutes due to 5 failed attempts. Contact Admin to unlock immediately.",
          remaining_attempts: 0,
        },
        423
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await staffAuthService.authenticateWithPin("test_cashier", "0000");
    expect(res.success).toBe(false);
    expect(res.error).toContain("Account locked for 15 minutes");
    expect(res.error).not.toContain("no connection");

    // T3.2: the till keeps no roster and no attempt counter of its own, so there
    // is no row on this machine for a failed PIN to move.
    expect(await sqliteStorage.findAll("staff_users")).toHaveLength(0);

    // An administrator unlock is a server call; the till has no local answer for it.
    const unlock = await staffAuthService.adminUnlock("test_admin", TEST_ADMIN_PIN, "test_cashier");
    expect(unlock.success).toBe(true);
    expect(
      fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/staff/admin-unlock"))
    ).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it("rejects weak password and PIN changes", async () => {
    process.env.NODE_ENV = "development";
    const fetchMock = stubRoster();
    vi.stubGlobal("fetch", fetchMock);

    const weakPin = await staffAuthService.changePasswordOrPin("test_usr_cashier", undefined, "1234");
    expect(weakPin.success).toBe(false);
    expect(weakPin.error).toContain("sequence");

    const weakPassword = await staffAuthService.changePasswordOrPin("test_usr_cashier", "short", undefined);
    expect(weakPassword.success).toBe(false);
    expect(weakPassword.error).toContain("at least 8");

    // A credential the till can already reject is never sent to the register.
    const writes = fetchMock.mock.calls.filter((c) => String(c[1]?.method ?? "GET") !== "GET");
    expect(writes).toHaveLength(0);
    vi.unstubAllGlobals();
  });

  it("files a credential change on the store under a command id", async () => {
    process.env.NODE_ENV = "development";
    claimTerminal();
    const calls: Array<{ url: string; init: any }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        calls.push({ url: String(url), init });
        if (String(url).includes("/api/till/staff") && (init?.method ?? "GET") === "GET") {
          return jsonResponse({ data: ROSTER, current_page: 1, last_page: 1 });
        }
        return jsonResponse({ id: 44, name: "Test Cashier", must_change_password: false });
      })
    );

    const res = await staffAuthService.changePasswordOrPin("test_usr_cashier", "brand-new-pass-12", "2574");
    expect(res.success).toBe(true);

    const write = calls.find((c) => c.init.method === "PUT");
    expect(write?.url).toContain("/api/till/staff/test_usr_cashier");
    expect(write?.init.headers["X-Idempotency-Key"]).toBeTruthy();
    const body = JSON.parse(write!.init.body);
    expect(body).toEqual({ password: "brand-new-pass-12", pin: "2574" });
    // The register hashes; the till never ships a hash of its own choosing.
    expect(body.password_hash).toBeUndefined();
    expect(body.pin_hash).toBeUndefined();

    // And it keeps nothing: no roster row, and no work queued for a later sync.
    expect(await sqliteStorage.findAll("staff_users")).toHaveLength(0);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
    vi.unstubAllGlobals();
  });

  it("keeps the signed-in person's session on the server's answer", async () => {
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

    const roster = stubRoster();
    vi.stubGlobal("fetch", roster);
    // The roster's cashier is the signed-in person; the store now says they must
    // change the credential on next sign-in.
    roster.mockImplementation(async (url: any, init?: any) =>
      String(url).includes("/api/till/staff") && (init?.method ?? "GET") === "GET"
        ? jsonResponse({ data: [{ ...ROSTER[2], must_change_password: true }], current_page: 1, last_page: 1 })
        : jsonResponse({ id: 44, name: "Renamed Cashier", must_change_password: true })
    );

    const res = await staffAuthService.changePasswordOrPin("test_usr_cashier", undefined, "2574");
    expect(res.success).toBe(true);

    expect(staffAuthService.getCurrentSession()?.user.must_change_password).toBe(true);
    expect(await sqliteStorage.findAll("staff_users")).toHaveLength(0);
    vi.unstubAllGlobals();
  });

  it("changes nothing local when the server refuses the credential change", async () => {
    process.env.NODE_ENV = "development";
    const roster = stubRoster();
    vi.stubGlobal("fetch", roster);
    roster.mockImplementation(async (url: any, init?: any) =>
      String(url).includes("/api/till/staff") && (init?.method ?? "GET") === "GET"
        ? jsonResponse({ data: ROSTER, current_page: 1, last_page: 1 })
        : jsonResponse({ message: "This PIN has been used before on this account." }, 422)
    );

    const res = await staffAuthService.changePasswordOrPin("test_usr_cashier", undefined, "2574");
    expect(res.success).toBe(false);
    expect(res.error).toContain("used before");

    // Nothing is held back for a later sync, and no copy of the person is kept.
    expect(await sqliteStorage.findAll("staff_users")).toHaveLength(0);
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
