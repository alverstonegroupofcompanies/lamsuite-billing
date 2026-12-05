import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { salespersonStore, type SalespersonMaster } from "./salespersonStore";
import { memoryCache } from "../data/memoryCache";
import { mastersServer, type MastersServer } from "../../test/mastersServer";

/**
 * GAP-01 / PHR-004 / T3.1 — who may vouch, read from the server.
 *
 * The till no longer keeps a roster it decides the rules against. It asks the
 * eligible door, which already carries the server's verdict on each registration,
 * and the list below only selects among the rows that answer.
 */

const person = (overrides: Partial<SalespersonMaster> = {}): Record<string, unknown> => ({
  id: 11,
  store_id: 4,
  name: "Dr. Firoza Ali",
  code: "SP-01",
  is_active: true,
  is_pharmacist: true,
  ...overrides,
});

describe("SalespersonStore.pharmacists", () => {
  let server: MastersServer;

  beforeEach(() => {
    memoryCache.clear();
    server = mastersServer({ salespeople: [] });
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the registered pharmacists and drops the rest of the staff", async () => {
    server.set("salespeople", [
      person({ reg_no: "KPK-2019-45512" }),
      person({
        id: 12,
        name: "Dr. Naseem Backer",
        registration_valid: false,
        registration_refusal: "Their registration expired on 2029-05-31.",
      }),
      person({ id: 13, name: "Rithika", is_pharmacist: false }),
      person({ id: 14, name: "Sameer", is_active: false }),
      person({ id: 15, name: "Haleema", archived_at: "2026-10-01 09:00:00" }),
    ]);

    const mayConfirm = await salespersonStore.pharmacists();

    expect(mayConfirm.map((row) => row.name)).toEqual(["Dr. Firoza Ali"]);
    expect(server.calls.map((call) => call.path)).toEqual(["/api/till/masters/salespeople"]);
    expect(server.calls.every((call) => call.method === "GET")).toBe(true);
  });

  /**
   * SPR-006 restricts who a counter may sell as; PHR-004 asks who may vouch,
   * and a registration belongs to the store, not to a counter.
   */
  it("does not limit a pharmacist to the counters they are listed to sell at", async () => {
    server.set("salespeople", [person({ id: 21, counter_ids: [7] })]);

    const mayConfirm = await salespersonStore.pharmacists();

    expect(mayConfirm.map((row) => row.id)).toEqual(["21"]);
    // The counter the operator signed in at is not part of the question, so it is
    // not part of the request either.
    expect(server.calls[0].query.counter_id).toBeUndefined();
  });

  it("sorts the list the way a cashier reads a queue", async () => {
    server.set("salespeople", [
      person({ id: 31, name: "Dr. Yaseen Ali" }),
      person({ id: 32, name: "Dr. Ashifa Rahman" }),
    ]);

    const mayConfirm = await salespersonStore.pharmacists();

    expect(mayConfirm.map((row) => row.name)).toEqual(["Dr. Ashifa Rahman", "Dr. Yaseen Ali"]);
  });

  it("leaves a registration the server never judged to the server", async () => {
    // A row the door has no verdict on carries no registration_valid, and a stale
    // local flag is not what decides — the refusal that comes back on the bill is.
    server.set("salespeople", [person({ id: 41, reg_no: undefined })]);

    const mayConfirm = await salespersonStore.pharmacists();

    expect(mayConfirm.map((row) => row.id)).toEqual(["41"]);
  });

  it("reads the pharmacists once and reuses the copy for the rest of the screen", async () => {
    server.set("salespeople", [person({ id: 51 }), person({ id: 52, name: "Dr. Ashfa" })]);

    await salespersonStore.pharmacists();
    await salespersonStore.getAll();
    await salespersonStore.selectableForCounter("7");

    expect(server.calls).toHaveLength(1);

    server.set("salespeople", [person({ id: 53, name: "Dr. Shabana" })]);
    const refreshed = await salespersonStore.getAll(true);

    expect(refreshed.map((row) => row.id)).toEqual(["53"]);
    expect(server.calls).toHaveLength(2);
  });
});
