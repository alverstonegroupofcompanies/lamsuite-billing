import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryCache } from "../data/memoryCache";
import { DiscountSchemaEngine, type DiscountRule } from "./discountSchemaEngine";
import { mastersServer, type MastersServer } from "../../test/mastersServer";

/**
 * T3.1 — an offer the store runs is a store master (ONL-001).
 *
 * A rule used to live in this device's `master_lookups`, so a rule written at counter one
 * did not price a cart at counter two until the next pull. These tests pin the replacement:
 * the rule is authored on the lookup door with a key, edited on the row the store already
 * has, and folded into what this till prices with only after the server has agreed.
 */

const RULE: DiscountRule = {
  rule_id: "rule_fest_26",
  name: "Festive 8%",
  rule_type: "percentage",
  discount_percent: 8,
  min_quantity: 2,
  free_quantity: 0,
  is_active: true,
};

describe("a discount rule is the store's master", () => {
  let server: MastersServer;
  let engine: DiscountSchemaEngine;

  beforeEach(() => {
    memoryCache.clear();
    server = mastersServer({ lookups: [] });
    vi.stubGlobal("fetch", server.fetch);
    engine = new DiscountSchemaEngine();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("authors the rule on the store's lookup door, keyed, and names no store", async () => {
    await engine.registerRule(RULE);

    const write = server.calls.find((call) => call.method === "POST")!;
    expect(write.path).toBe("/api/till/masters/lookups");
    expect(write.idempotencyKey, "a dropped answer must not file a second rule").toBeTruthy();
    expect(write.body).toMatchObject({
      type: "discount_schema",
      code: "rule_fest_26",
      name: "Festive 8%",
      is_active: true,
    });
    expect(write.body!.config).toMatchObject({
      rule_type: "percentage",
      discount_percent: 8,
      min_quantity: 2,
      free_quantity: 0,
    });
    expect(write.body!.store_id).toBeUndefined();
  });

  it("edits the row the store already has instead of filing a second rule", async () => {
    server.set("lookups", [
      {
        id: 41,
        type: "discount_schema",
        code: "rule_fest_26",
        name: "Festive 8%",
        config: { rule_type: "percentage", discount_percent: 8, min_quantity: 2, free_quantity: 0 },
        is_active: true,
        store_id: 7,
      },
    ]);

    await engine.registerRule({ ...RULE, name: "Festive 10%", discount_percent: 10 });

    expect(server.calls.some((call) => call.method === "POST"), "one rule, one row").toBe(false);
    const edit = server.calls.find((call) => call.method === "PUT")!;
    expect(edit.path).toBe("/api/till/masters/lookups/41");
    expect(edit.body).toMatchObject({ name: "Festive 10%", config: { discount_percent: 10 } });
    expect(engine.getAllRules().find((rule) => rule.rule_id === "rule_fest_26")?.discount_percent).toBe(10);
  });

  it("reads the store's rows back, whether the config arrived parsed or as text", async () => {
    server.set("lookups", [
      {
        id: 41,
        type: "discount_schema",
        code: "rule_fest_26",
        name: "Festive 8%",
        config: '{"rule_type":"percentage","discount_percent":8,"min_quantity":2,"free_quantity":0}',
        is_active: 1,
      },
      {
        id: 42,
        type: "discount_schema",
        code: "rule_bogo",
        name: "Buy 2 get 1",
        config: { rule_type: "buy_x_get_y", discount_percent: 0, min_quantity: 3, free_quantity: 1 },
        is_active: false,
      },
    ]);

    const rules = await engine.loadRules();

    const festive = rules.find((rule) => rule.rule_id === "rule_fest_26")!;
    expect(festive).toMatchObject({ name: "Festive 8%", discount_percent: 8, min_quantity: 2, is_active: true });

    const bogo = rules.find((rule) => rule.rule_id === "rule_bogo")!;
    expect(bogo).toMatchObject({ rule_type: "buy_x_get_y", free_quantity: 1, is_active: false });

    expect(rules.find((rule) => rule.rule_id === "rule_def_01"), "the till's own default stays until the store says otherwise").toBeTruthy();
  });

  it("deletes the store's row, and the till stops applying the rule", async () => {
    server.set("lookups", [
      {
        id: 41,
        type: "discount_schema",
        code: "rule_fest_26",
        name: "Festive 8%",
        config: { rule_type: "percentage", discount_percent: 8 },
        is_active: true,
      },
    ]);
    await engine.loadRules();

    await engine.deleteRule("rule_fest_26");

    expect(server.calls.some((call) => call.method === "DELETE" && call.path === "/api/till/masters/lookups/41")).toBe(true);
    expect(engine.getAllRules().some((rule) => rule.rule_id === "rule_fest_26")).toBe(false);
  });

  it("a refused save leaves the till pricing as it did", async () => {
    server.rows.refuseLookup = { message: "A rule must name a product or a category.", status: 422 };
    const before = engine.getAllRules().map((rule) => rule.rule_id);

    await expect(engine.registerRule(RULE)).rejects.toThrow(/name a product or a category/);

    expect(server.rows.lookups, "nothing filed behind the refusal").toEqual([]);
    expect(engine.getAllRules().map((rule) => rule.rule_id)).toEqual(before);
  });

  it("a door that never answers leaves the list this till is already pricing with", async () => {
    const before = engine.getAllRules().map((rule) => rule.rule_id);
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("offline"))));

    expect((await engine.loadRules()).map((rule) => rule.rule_id)).toEqual(before);
  });
});
