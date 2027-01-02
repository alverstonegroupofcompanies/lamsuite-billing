import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { render, screen } from "@testing-library/react";
import { LockOverlay } from "./LockOverlay";
import {
  CounterLockingService,
  counterLockingService,
  type CounterContextPayload,
} from "../lib/auth/counterLockingService";
import { storeDeviceService } from "../lib/auth/storeDeviceService";

/**
 * PRF-005 — opening or reloading the till always starts behind the counter PIN.
 * The lock lives only in memory, so before this a reload (or a fresh start with
 * the workstation still claimed) went straight to the screens.
 */

const COUNTER_PIN = "582913";

function context(pinSet = true): CounterContextPayload {
  return {
    counter: { id: 12, counter_code: "C01", counter_name: "Front Counter" },
    store: { id: 7 },
    locking: {
      idle_lock_minutes: 2,
      unlock: { pin_set: pinSet, failed_attempts: 0, locked_until: null },
    },
  };
}

describe("The counter's launch lock (PRF-005)", () => {
  beforeEach(() => {
    counterLockingService.unload();
    vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({
      "X-Device-Token": "test-counter-device-token",
    });
    Object.defineProperty(window.navigator, "onLine", { value: true, configurable: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("starts locked on every launch, so a reload cannot skip the counter PIN", async () => {
    // A fresh service stands for a fresh page load: nothing survives in memory.
    const launch = new CounterLockingService();
    launch.lockOnLaunch();
    expect(launch.state().isLocked).toBe(true);
    expect(launch.state().lockReason).toBe("launch");

    // The context arriving afterwards does not open it while a PIN is set.
    await launch.applyContext(context());
    expect(launch.state().isLocked).toBe(true);

    // Only the server's yes opens it.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true }) })),
    );
    expect((await launch.unlock(COUNTER_PIN)).success).toBe(true);
    expect(launch.state().isLocked).toBe(false);

    // A remounted shell in the same launch does not lock it again.
    launch.lockOnLaunch();
    expect(launch.state().isLocked).toBe(false);

    // The next launch locks again.
    const reloaded = new CounterLockingService();
    reloaded.lockOnLaunch();
    expect(reloaded.state().isLocked).toBe(true);
  });

  it("stays locked when the server cannot be reached at launch", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const launch = new CounterLockingService();
    launch.lockOnLaunch();

    await launch.refresh();
    expect(launch.state().isLocked).toBe(true);
    expect((await launch.unlock(COUNTER_PIN)).success).toBe(false);
    expect(launch.state().isLocked).toBe(true);
  });

  it("opens the launch lock only when the server says the counter has no PIN", async () => {
    const launch = new CounterLockingService();
    launch.lockOnLaunch();

    await launch.applyContext(context(false));
    expect(launch.state().isLocked).toBe(false);

    // Nor can it be locked again by idle time.
    expect(launch.lock()).toBe(false);
    expect(launch.state().isLocked).toBe(false);
  });

  it("opens an idle lock once the server says the PIN is gone", async () => {
    const till = new CounterLockingService();
    await till.applyContext(context());
    expect(till.lock()).toBe(true);

    await till.applyContext(context(false));
    expect(till.state().isLocked).toBe(false);
  });

  it("asks for the PIN on the launch lock screen", async () => {
    await counterLockingService.applyContext(context());
    counterLockingService.lockOnLaunch();
    render(<LockOverlay />);

    expect(screen.getByText(/enter the counter pin to start/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/unlock pin/i)).toBeInTheDocument();
  });
});
