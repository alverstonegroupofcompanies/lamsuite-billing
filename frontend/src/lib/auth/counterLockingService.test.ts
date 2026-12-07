import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { CounterLockingService } from "./counterLockingService";
import { storeDeviceService } from "./storeDeviceService";
import { APP_VERSION } from "../../config/version";

/**
 * PRF-005 / ONL-008 — what the lock screen says when the PIN check does not open it.
 *
 * v3.2.0 regression: a till whose device token was missing or refused reached
 * the store server, got 401 DEVICE_AUTH_FAILED from `device.auth` (before the
 * PIN was ever compared), and told the cashier the server "cannot be reached".
 * Staff sign-in kept working because `/api/staff/login` is not behind the
 * device credential, so the message pointed at the network while the network
 * was fine. Only a request that got no answer may say "cannot be reached".
 */

const NO_SERVER = /cannot be reached/i;

type Reply = { status: number; body?: unknown; throws?: boolean };

function stubFetch(reply: Reply) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (reply.throws) throw new TypeError("Failed to fetch");
      return {
        ok: reply.status >= 200 && reply.status < 300,
        status: reply.status,
        json: async () => reply.body ?? {},
      };
    }),
  );
  return calls;
}

function lockedService(): CounterLockingService {
  const service = new CounterLockingService();
  service.lockOnLaunch();
  return service;
}

describe("Counter unlock PIN check (PRF-005)", () => {
  beforeEach(() => {
    vi.stubGlobal("navigator", { onLine: true });
    vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({
      "X-Device-Token": "lsd_test_counter_token",
      "X-Device-UUID": "dev-test",
      "X-Store-Id": "7",
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens on the server's yes, sending the device token and the build to /api/counter/unlock", async () => {
    const calls = stubFetch({ status: 200, body: { success: true, counter_id: 12 } });
    const service = lockedService();

    const result = await service.unlock("582913");

    expect(result).toMatchObject({ success: true, verifiedBy: "server" });
    expect(service.state().isLocked).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/\/api\/counter\/unlock$/);
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["X-Device-Token"]).toBe("lsd_test_counter_token");
    expect(headers["X-App-Version"]).toBe(APP_VERSION);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ pin: "582913" });
  });

  it("a wrong PIN still says the PIN is wrong, with the attempts left", async () => {
    stubFetch({
      status: 422,
      body: { success: false, code: "INVALID_UNLOCK_PIN", error: "That is not this counter's unlock PIN.", remaining_attempts: 3 },
    });
    const service = lockedService();

    const result = await service.unlock("999999");

    expect(result).toMatchObject({ success: false, code: "INVALID_UNLOCK_PIN", remainingAttempts: 3 });
    expect(result.error).toBe("That is not this counter's unlock PIN.");
    expect(service.state().isLocked).toBe(true);
  });

  it("a request that gets no answer still says the store server cannot be reached", async () => {
    stubFetch({ status: 0, throws: true });
    const service = lockedService();

    const result = await service.unlock("582913");

    expect(result.code).toBe("unlock_server_unreachable");
    expect(result.error).toMatch(NO_SERVER);
    expect(service.state().isLocked).toBe(true);
  });

  it("a gateway or 5xx page still says the store server cannot be reached", async () => {
    stubFetch({ status: 502, body: {} });
    const service = lockedService();

    expect((await service.unlock("582913")).error).toMatch(NO_SERVER);
  });

  it("regression: a refused device credential (401 DEVICE_AUTH_FAILED) is not reported as an unreachable server", async () => {
    stubFetch({
      status: 401,
      body: { success: false, error: "DEVICE_AUTH_FAILED", message: "Device token is unrecognized or expired." },
    });
    const service = lockedService();

    const result = await service.unlock("582913");

    expect(result.success).toBe(false);
    expect(result.code).toBe("unlock_device_credential_refused");
    expect(result.error).not.toMatch(NO_SERVER);
    expect(result.error).toMatch(/refused this workstation's credential/);
    expect(result.error).toContain("Device token is unrecognized or expired.");
    expect(service.state().isLocked).toBe(true);
  });

  it("regression: a revoked workstation (403 DEVICE_AUTH_FAILED) is not reported as an unreachable server", async () => {
    stubFetch({
      status: 403,
      body: { success: false, error: "DEVICE_AUTH_FAILED", message: "This workstation has been revoked or locked by the store administrator." },
    });

    const result = await lockedService().unlock("582913");

    expect(result.code).toBe("unlock_device_credential_refused");
    expect(result.error).not.toMatch(NO_SERVER);
  });

  it("regression: with no device token on this machine the PIN is not sent and the message says why", async () => {
    vi.mocked(storeDeviceService.getDeviceAuthHeaders).mockResolvedValue({ "X-Device-UUID": "dev-test" });
    const calls = stubFetch({ status: 200, body: { success: true } });
    const service = lockedService();

    const result = await service.unlock("582913");

    expect(calls).toHaveLength(0);
    expect(result.code).toBe("unlock_no_device_credential");
    expect(result.error).not.toMatch(NO_SERVER);
    expect(service.state().isLocked).toBe(true);
  });

  it("an update-required answer (426) says to update, not to reconnect", async () => {
    stubFetch({
      status: 426,
      body: { success: false, error: "APP_VERSION_TOO_OLD", message: "Update required. This desktop build is older than 3.3.0." },
    });

    const result = await lockedService().unlock("582913");

    expect(result.code).toBe("APP_VERSION_TOO_OLD");
    expect(result.error).toMatch(/Update required/);
    expect(result.error).not.toMatch(NO_SERVER);
  });
});
