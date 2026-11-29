import { describe, it, expect, beforeEach } from "vitest";
import {
  applyVersionGate,
  assertBillingAllowed,
  billingBlockedReason,
  BillingReadOnlyError,
  getVersionGate,
  isBillingReadOnly,
  subscribeVersionGate,
  __resetVersionGate,
  type AppVersionGate,
} from "./readOnlyMode";

/**
 * SYNC-008 / T7.6 — the till's side of the build gate: the heartbeat says the
 * app is too old and billing stops; the next beat that says otherwise lifts it.
 */

const outdated: AppVersionGate = {
  version: "2.3.9",
  min_version: "2.4.0",
  read_only_billing: true,
  reason: "outdated",
};

describe("read-only mode", () => {
  beforeEach(() => __resetVersionGate());

  it("turns billing read-only when the heartbeat says the build is too old", () => {
    applyVersionGate(outdated);

    expect(isBillingReadOnly()).toBe(true);
    expect(billingBlockedReason()).toBe("Update the app to 2.4.0 or newer to bill.");
  });

  it("allows billing again as soon as a supported build reports in", () => {
    applyVersionGate(outdated);
    applyVersionGate({ version: "2.4.1", min_version: "2.4.0", read_only_billing: false, reason: null });

    expect(isBillingReadOnly()).toBe(false);
    expect(billingBlockedReason()).toBeNull();
  });

  it("explains a version the till could not prove", () => {
    applyVersionGate({ version: null, min_version: "2.4.0", read_only_billing: true, reason: "version_unknown" });

    expect(isBillingReadOnly()).toBe(true);
    expect(billingBlockedReason()).toMatch(/could not report/i);
  });

  it("stays permissive until the server has said anything at all", () => {
    expect(getVersionGate()).toBeNull();
    expect(isBillingReadOnly()).toBe(false);
    expect(billingBlockedReason()).toBeNull();
  });

  it("notifies subscribers and stops after they unsubscribe", () => {
    const seen: boolean[] = [];
    const off = subscribeVersionGate((gate) => seen.push(gate.read_only_billing));

    applyVersionGate(outdated);
    off();
    applyVersionGate({ version: "2.4.1", min_version: "2.4.0", read_only_billing: false, reason: null });

    expect(seen).toEqual([true]);
  });

  it("refuses a new bill with the reason, and allows it once the build is supported", () => {
    expect(() => assertBillingAllowed()).not.toThrow();

    applyVersionGate(outdated);
    expect(() => assertBillingAllowed()).toThrow(BillingReadOnlyError);
    expect(() => assertBillingAllowed()).toThrow(/2\.4\.0/);

    applyVersionGate({ version: "2.4.1", min_version: "2.4.0", read_only_billing: false, reason: null });
    expect(() => assertBillingAllowed()).not.toThrow();
  });
});