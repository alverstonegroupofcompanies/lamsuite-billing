import { describe, it, expect, vi } from "vitest";
import {
  createStaffAccount,
  deleteStaffAccount,
  fetchStaffAccounts,
  fetchStaffRoster,
  resetStaffPin,
  unlockStaffAccount,
  updateStaffAccount,
} from "./serverStaff";
import { ServerRefusal } from "./transport";

/**
 * T3.2 — the roster is the store's answer and every change to it is a command.
 */

const identity = { headers: { "X-Device-Token": "device-staff-token" } };

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const row = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  store_id: 4,
  name: `Cashier ${id}`,
  email: `cashier${id}@test.in`,
  username: `cashier${id}`,
  role: "cashier",
  is_active: true,
  must_change_password: false,
  is_biometric_enabled: true,
  failed_login_attempts: 2,
  locked_until: "2026-12-05T10:30:00.000Z",
  permissions: JSON.stringify({ pos: ["bill"] }),
  enabled_menus: '["pos","bills"]',
  ...extra,
});

describe("serverStaff — the counter's people (ONL-008, ONL-004)", () => {
  it("reads the roster page by page and maps the state the screens show", async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.searchParams.get("page") === "2") {
        return jsonResponse({ data: [row(2)], current_page: 2, last_page: 2 });
      }
      return jsonResponse({ data: [row(1)], current_page: 1, last_page: 2 });
    });

    const roster = await fetchStaffRoster({ fetchFn, identity });

    expect(roster.map((u) => u.id)).toEqual(["1", "2"]);
    expect(roster[0].store_id).toBe("4");
    expect(roster[0]).toMatchObject({
      username: "cashier1",
      full_name: "Cashier 1",
      role: "cashier",
      is_active: true,
      biometric_registered: true,
      failed_attempts: 2,
      locked_until: Date.parse("2026-12-05T10:30:00.000Z"),
    });
    // Both JSON columns arrive parsed, so a screen never parses a device cache.
    expect(roster[0].permissions).toEqual({ pos: ["bill"] });
    expect(roster[0].enabled_menus).toEqual(["pos", "bills"]);

    const firstCall = new URL(String(fetchFn.mock.calls[0][0]));
    expect(firstCall.pathname).toBe("/api/till/staff");
    expect(firstCall.searchParams.get("per_page")).toBe("100");
    // IS1: the token names the branch — no store id is sent to choose one.
    expect(firstCall.searchParams.has("store_id")).toBe(false);
    const readHeaders = (fetchFn.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(readHeaders["X-Device-Token"]).toBe("device-staff-token");
  });

  it("refuses to call an unanswered roster an empty branch", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ message: "Claim this terminal to a counter." }));

    await expect(fetchStaffRoster({ fetchFn, identity })).rejects.toThrow();
  });

  it("keeps the panel's rows as the server sent them", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ data: [{ id: 7, store_id: null, name: "Owner", email: "o@test.in", role: "store_owner", allowed_store_ids: [4, 9] }] })
    );

    const accounts = await fetchStaffAccounts({ fetchFn, identity });

    expect(accounts[0]).toMatchObject({ id: "7", store_id: null, role: "store_owner", allowed_store_ids: [4, 9] });
  });

  it("files every staff change under a command id", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ id: 11, email: "new@test.in" }, 201));

    await createStaffAccount({ name: "New", email: "new@test.in", role: "cashier" }, { fetchFn, identity });
    await updateStaffAccount("11", { role: "manager" }, { fetchFn, identity });
    await deleteStaffAccount("11", { fetchFn, identity });
    await unlockStaffAccount("11", { fetchFn, identity });
    await resetStaffPin("11", "246813", { fetchFn, identity });

    expect(fetchFn).toHaveBeenCalledTimes(5);
    for (const [, init] of fetchFn.mock.calls) {
      const headers = (init as RequestInit).headers as Record<string, string>;
      expect(headers["X-Idempotency-Key"]).toBeTruthy();
    }
    expect(String(fetchFn.mock.calls[4][0])).toContain("/api/till/staff/11/reset-pin");
    expect(JSON.parse(String((fetchFn.mock.calls[4][1] as RequestInit).body))).toEqual({ pin: "246813" });
  });

  it("replays the same action under the key it was given", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ id: 12, email: "once@test.in" }, 201));

    await createStaffAccount({ email: "once@test.in" }, { fetchFn, identity, key: "staff-create-1" });
    await createStaffAccount({ email: "once@test.in" }, { fetchFn, identity, key: "staff-create-1" });

    const keys = fetchFn.mock.calls.map(
      ([, init]) => (init as RequestInit).headers!["X-Idempotency-Key"] as unknown as string
    );
    expect(keys).toEqual(["staff-create-1", "staff-create-1"]);
  });

  it("passes a refusal through with the server's reason", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ message: "A till cannot create a Super Admin account.", code: "FORBIDDEN" }, 403)
    );

    await expect(
      createStaffAccount({ role: "super_admin" }, { fetchFn, identity })
    ).rejects.toBeInstanceOf(ServerRefusal);
  });
});
