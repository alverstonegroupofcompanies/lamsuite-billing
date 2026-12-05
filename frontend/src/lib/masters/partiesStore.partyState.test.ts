import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryCache } from "../data/memoryCache";
import { mastersServer, type MastersServer } from "../../test/mastersServer";

/**
 * MST-01 — the state a new customer is filed under comes from the GSTIN, then from
 * what the cashier chose, then from the store's own state, and the till posts it so
 * the server's `place_of_supply` on the bill can never disagree with the GSTIN.
 *
 * (T3.1: the create is the party door's, so this asserts what the door was told.)
 */

vi.mock("../../config/env", () => ({
  getResolvedApiBaseUrl: () => "http://api.test",
}));

vi.mock("../settings/companySettingsService", () => ({
  companySettingsService: {
    getSettings: () => ({ state_code: "33" }),
  },
}));

import { partiesStore } from "./partiesStore";

function lastPosted(): Record<string, unknown> {
  const post = server.calls.filter((call) => call.method === "POST").at(-1);
  return post?.body ?? {};
}

let server: MastersServer;

describe("partiesStore.quickCreateCustomer — party state (MST-01)", () => {
  beforeEach(() => {
    memoryCache.clear();
    server = mastersServer({ parties: [] });
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("takes the state from the GSTIN prefix and posts it", async () => {
    const created = await partiesStore.quickCreateCustomer({
      name: "Karnataka Trader",
      gstin: "29ABCDE1234F1Z5",
    });

    expect(created.state_code).toBe("29");
    expect(created.place_of_supply).toBe("29-Karnataka");
    expect(lastPosted().state_code).toBe("29");
  });

  it("falls back to the store's own state when there is no GSTIN", async () => {
    const created = await partiesStore.quickCreateCustomer({
      name: "Local Buyer",
      phone: "9876543210",
    });

    expect(created.state_code).toBe("33");
    expect(created.place_of_supply).toBe("33-Tamil Nadu");
    expect(lastPosted().state_code).toBe("33");
  });

  it("honours an explicit state choice that has no GSTIN", async () => {
    const created = await partiesStore.quickCreateCustomer({
      name: "Maharashtra Buyer",
      state_code: "27",
    });

    expect(created.state_code).toBe("27");
    expect(created.place_of_supply).toBe("27-Maharashtra");
    expect(lastPosted().state_code).toBe("27");
  });

  it("never posts a garbage state value", async () => {
    const created = await partiesStore.quickCreateCustomer({
      name: "Bad State Buyer",
      state_code: "3232",
    });

    expect(created.state_code).toBe("33");
    expect(lastPosted().state_code).toBe("33");
  });

  it("carries the standing discount the bill prints to the server row", async () => {
    const created = await partiesStore.quickCreateCustomer({
      name: "Regular Buyer",
      default_discount_percent: 7.5,
    });

    expect(lastPosted().default_discount_percent).toBe(7.5);
    expect(created.default_discount_percent).toBe(7.5);
  });

  it("tells the cashier the server's reason when the store forbids the party", async () => {
    server.rows.refuseParty = {
      message: "Clinical party types are strictly permitted for Pharmacy stores only.",
    };

    await expect(
      partiesStore.quickCreateCustomer({ name: "Blocked Buyer", state_code: "33" }),
    ).rejects.toThrow(/Pharmacy/);
  });
});
