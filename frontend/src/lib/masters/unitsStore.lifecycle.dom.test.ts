import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryCache } from "../data/memoryCache";
import { LookupInUse } from "../data/serverMasters";
import { DEFAULT_UNITS, unitsStore } from "./unitsStore";
import { mastersServer, type MastersServer } from "../../test/mastersServer";

/**
 * The unit lifecycle, from the till's side (P-STORE-SCOPE R12 → ONL-001).
 *
 * Store scoping, seeding, the delete guard and the reassignment used to be code in
 * this module reading and writing the device's `master_lookups`. All four are the
 * server's now: the store comes from the counter's token, the defaults are seeded
 * by the read that finds them missing, and a unit a product still names is refused
 * with the products and the replacements named back. What is tested here is that
 * the till asks the right door, carries a key, and shows the server's answer — not
 * that it enforces any of it itself.
 */

const asRows = () =>
  DEFAULT_UNITS.map((unit, index) => ({
    id: index + 1,
    type: "unit" as const,
    name: unit.name,
    code: unit.symbol,
    config: { precision: unit.precision },
    is_active: true,
    store_id: 7,
  }));

describe("unitsStore lifecycle through the server", () => {
  let server: MastersServer;

  beforeEach(() => {
    memoryCache.clear();
    server = mastersServer({ lookups: asRows() as unknown as Record<string, unknown>[] });
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("never names a store in what it sends, because the token is the store", async () => {
    await unitsStore.getAllUnits(true);

    for (const call of server.calls) {
      expect(call.query.store_id).toBeUndefined();
      expect(call.query.active_store_id).toBeUndefined();
      expect(call.body?.store_id).toBeUndefined();
    }
  });

  it("reads the guard lists from the server before it offers a delete", async () => {
    server.set("lookups", [
      { id: 30, type: "unit", name: "Vial", code: "VIL", config: {}, is_active: true, store_id: 7 },
    ]);
    server.rows.references = {
      references: ["Inj Alpha", "Inj Beta"],
      candidates: [{ id: 6, name: "Box" }],
    };

    expect(await unitsStore.getUnitReferences("30")).toEqual(["Inj Alpha", "Inj Beta"]);
    expect(server.calls.some((call) => call.path.endsWith("/lookups/30/references"))).toBe(true);
  });

  it("reassigns with one keyed delete that names the replacement", async () => {
    server.rows.reassigned = 2;
    const vial = await unitsStore.upsertUnit({ name: "Vial", symbol: "VIL" });
    const box = (await unitsStore.getAllUnits(false)).find((unit) => unit.name === "Box")!;

    const moved = await unitsStore.reassignUnit(vial.id, box.id);

    expect(moved).toBe(2);
    const write = server.calls.find((call) => call.method === "DELETE");
    expect(write?.path).toBe(`/api/till/masters/lookups/${vial.id}`);
    expect(write?.body).toEqual({ reassign_to: box.id });
    expect(write?.idempotencyKey).toBeTruthy();
    expect(await unitsStore.getUnitById(vial.id)).toBeNull();
  });

  it("refuses to reassign a unit onto itself without asking the server", async () => {
    const vial = await unitsStore.upsertUnit({ name: "Vial", symbol: "VIL" });
    const before = server.calls.length;

    await expect(unitsStore.reassignUnit(vial.id, vial.id)).rejects.toThrow(/different/i);
    expect(server.calls.slice(before)).toHaveLength(0);
  });

  it("carries a refused delete back as the products and the units that can take them", async () => {
    server.rows.refuseDelete = {
      message: 'Unit "Vial" is assigned to 2 product(s).',
      references: ["Inj Alpha", "Inj Beta"],
      candidates: [{ id: 6, name: "Box" }],
    };

    await expect(unitsStore.deleteUnit("30")).rejects.toBeInstanceOf(LookupInUse);
    expect(await unitsStore.getUnitById("30")).toBeNull();
  });

  it("resets on the server's answer and refetches the set behind it", async () => {
    server.rows.reset = { seeded: ["Strip"], removed: ["Dropper"], kept: ["Vial"] };
    await unitsStore.getAllUnits();

    const summary = await unitsStore.resetToDefaults();

    expect(summary).toEqual({ seeded: ["Strip"], removed: ["Dropper"], kept: ["Vial"] });
    const write = server.calls.find((call) => call.method === "POST");
    expect(write?.path).toBe("/api/till/masters/lookups/reset-units");
    expect(write?.idempotencyKey).toBeTruthy();

    // The list the screen shows next is read again: the reset made the held copy wrong.
    await unitsStore.getAllUnits();
    expect(server.calls.filter((call) => call.method === "GET")).toHaveLength(2);
  });

  it("finds a unit the server created under the name the cashier typed", async () => {
    const created = await unitsStore.ensureUnitExists("Dropper");

    expect(created.symbol).toBe("DROP");
    expect((await unitsStore.findUnitByNameOrSymbol("dropper"))?.id).toBe(created.id);
  });
});
