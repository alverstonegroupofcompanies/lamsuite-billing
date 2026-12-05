import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_UNITS, unitsStore } from "./unitsStore";
import { memoryCache } from "../data/memoryCache";
import { mastersServer, type MastersServer } from "../../test/mastersServer";

/**
 * T3.1 — the unit master is the server's rows, read through the till's door.
 *
 * These behaviours (find by name, create on demand, move products before a delete)
 * are what the till used to answer out of its own `master_lookups` table. The
 * answers are the same; the authority is not. A store with no units is seeded by
 * the server, which `TillMasterReadTest` proves, so what is checked here is that
 * the till asks rather than that it writes.
 */

const UNIT_ROWS = DEFAULT_UNITS.map((unit, index) => ({
  id: index + 1,
  type: "unit",
  name: unit.name,
  code: unit.symbol,
  config: { precision: unit.precision },
  is_active: true,
  store_id: 3,
}));

describe("UnitsStore", () => {
  let server: MastersServer;

  beforeEach(() => {
    memoryCache.clear();
    server = mastersServer({ lookups: UNIT_ROWS.map((row) => ({ ...row })) });
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the units the server holds, symbol and precision included", async () => {
    const units = await unitsStore.getAllUnits(true);

    expect(units).toHaveLength(DEFAULT_UNITS.length);
    const strip = units.find((unit) => unit.name === "Strip");
    expect(strip?.symbol).toBe("STP");
    expect(units.find((unit) => unit.name === "Kilogram")?.precision).toBe(3);
    expect(
      server.calls.some((call) => call.path === "/api/till/masters/lookups" && call.query.type === "unit"),
    ).toBe(true);
  });

  it("asks the server for the defaults instead of writing its own set", async () => {
    server.set("lookups", []);

    const units = await unitsStore.seedDefaultsIfEmpty();

    expect(units).toEqual([]);
    expect(server.calls.filter((call) => call.method === "POST")).toHaveLength(0);
  });

  it("retrieves a unit the server created by its server id", async () => {
    const created = await unitsStore.upsertUnit({
      name: "Blister",
      symbol: "BLS",
      precision: 0,
      is_active: true,
    });

    expect(server.rows.lookups?.some((row) => String(row.id) === created.id)).toBe(true);

    const found = await unitsStore.getUnitById(created.id);
    expect(found?.name).toBe("Blister");
    expect(found?.symbol).toBe("BLS");
  });

  it("finds a unit by name or symbol case-insensitively", async () => {
    await unitsStore.upsertUnit({ name: "Ampoule", symbol: "AMP", precision: 0, is_active: true });

    expect((await unitsStore.findUnitByNameOrSymbol("ampoule"))?.name).toBe("Ampoule");
    expect((await unitsStore.findUnitByNameOrSymbol("AMP"))?.name).toBe("Ampoule");
  });

  it("returns an existing unit from ensureUnitExists without a second write", async () => {
    const before = server.calls.length;

    const unit = await unitsStore.ensureUnitExists("strip");

    expect(unit.name).toBe("Strip");
    expect(server.calls.slice(before).filter((call) => call.method === "POST")).toHaveLength(0);
  });

  it("creates a missing unit on the server from ensureUnitExists", async () => {
    const foundBefore = await unitsStore.findUnitByNameOrSymbol("Sachet");
    expect(foundBefore).toBeNull();

    const created = await unitsStore.ensureUnitExists("Sachet", "SCH", 0);

    expect(created.name).toBe("Sachet");
    expect(created.symbol).toBe("SCH");
    expect(created.is_active).toBe(true);

    const write = server.calls.find((call) => call.method === "POST");
    expect(write?.body).toMatchObject({ type: "unit", name: "Sachet", code: "SCH" });
    expect(write?.idempotencyKey).toBeTruthy();

    const foundAfter = await unitsStore.findUnitByNameOrSymbol("Sachet");
    expect(foundAfter?.id).toBe(created.id);
  });

  it("updates and deletes a unit on the server", async () => {
    const created = await unitsStore.upsertUnit({ name: "Temporary Unit", symbol: "TEMP", precision: 1 });

    await unitsStore.upsertUnit({ ...created, name: "Updated Temp Unit", precision: 2 });
    expect(server.calls.some((call) => call.method === "PUT" && call.path.endsWith(`/lookups/${created.id}`))).toBe(true);

    const updated = await unitsStore.getUnitById(created.id);
    expect(updated?.name).toBe("Updated Temp Unit");
    expect(updated?.precision).toBe(2);

    expect(await unitsStore.deleteUnit(created.id)).toBe(true);
    expect(await unitsStore.getUnitById(created.id)).toBeNull();
  });

  it("keeps one read per screen and refetches after a write", async () => {
    await unitsStore.getAllUnits();
    await unitsStore.getAllUnits();
    const reads = server.calls.filter((call) => call.method === "GET").length;
    expect(reads).toBe(1);

    await unitsStore.upsertUnit({ name: "Sprinkle", symbol: "SPR" });
    await unitsStore.getAllUnits();

    expect(server.calls.filter((call) => call.method === "GET").length).toBe(reads + 1);
  });
});
