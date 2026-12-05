import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryCache } from "../data/memoryCache";
import { DEFAULT_CHARGE_HEADS, chargeHeadsStore, type ChargeHeadMaster } from "./chargeHeadsStore";
import { mastersServer, type MastersServer } from "../../test/mastersServer";

/**
 * The charge-head lifecycle, from the till's side (R12 → ONL-001).
 *
 * A head's presets are stored by the server nested under `config` and flattened
 * here because the POS grid reads them flat; the guard that will not delete a head
 * a posted bill used, and the reassignment that moves those lines, are the server's
 * write. The till's job is to send one keyed request and to refuse locally what the
 * server would refuse anyway — an unknown treatment, a four-digit SAC.
 */

const HEAD_ROWS = DEFAULT_CHARGE_HEADS.map((head, index) => ({
  id: index + 1,
  type: "charge_head",
  name: head.name,
  code: head.code,
  is_active: true,
  store_id: 7,
  config: {
    sac_code: head.sac_code ?? null,
    ledger_type: head.ledger_type,
    gst_percent: head.gst_percent,
    include_in_assessable: head.include_in_assessable,
    default_treatment: head.default_treatment,
    default_spread_method: head.default_spread_method,
    default_itc_eligibility: head.default_itc_eligibility,
    allowed_sign: head.allowed_sign,
    seeded: true,
  },
}));

describe("chargeHeadsStore through the server", () => {
  let server: MastersServer;

  beforeEach(() => {
    memoryCache.clear();
    server = mastersServer({ lookups: HEAD_ROWS as unknown as Record<string, unknown>[] });
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("flattens the presets the grid needs out of the server's config", async () => {
    const heads = await chargeHeadsStore.getAllHeads(true);
    const freight = heads.find((head: ChargeHeadMaster) => head.name === "Freight")!;

    expect(freight.sac_code).toBe("996731");
    expect(freight.default_treatment).toBe("add_to_cost");
    expect(freight.default_spread_method).toBe("value");
    expect(freight.allowed_sign).toBe("positive");
    expect(freight.seeded).toBe(true);
    expect(heads).toHaveLength(DEFAULT_CHARGE_HEADS.length);
  });

  it("offers only one direction's active heads", async () => {
    const income = await chargeHeadsStore.getHeadsForDirection("income");

    expect(income.length).toBeGreaterThan(0);
    expect(income.every((head) => head.ledger_type === "income" && head.is_active)).toBe(true);
    expect(income.map((head) => head.name)).toContain("Courier Charges Collected");
  });

  it("reads the bills that still use a head from the server's guard lists", async () => {
    server.rows.references = {
      references: [
        { purchase_id: "pur_1", invoice_number: "PUR-001", amount: 100.26 },
        { purchase_id: "pur_2", invoice_number: "PUR-002", amount: 49.75 },
      ],
      candidates: [{ id: 4, name: "Other" }],
    };
    const freight = (await chargeHeadsStore.getAllHeads(true)).find((head) => head.name === "Freight")!;

    const refs = await chargeHeadsStore.getHeadReferences(freight.id);

    expect(refs).toEqual([
      { purchase_id: "pur_1", invoice_number: "PUR-001", amount: 100.26 },
      { purchase_id: "pur_2", invoice_number: "PUR-002", amount: 49.75 },
    ]);
  });

  it("reassigns with one keyed delete and returns the lines the server moved", async () => {
    server.rows.reassigned = 2;
    const cartage = await chargeHeadsStore.upsertHead({ name: "Cartage", code: "CART" });
    const freight = (await chargeHeadsStore.getAllHeads(false)).find((head) => head.name === "Freight")!;

    expect(await chargeHeadsStore.reassignHead(cartage.id, freight.id)).toBe(2);

    const write = server.calls.find((call) => call.method === "DELETE");
    expect(write?.path).toBe(`/api/till/masters/lookups/${cartage.id}`);
    expect(write?.body).toEqual({ reassign_to: freight.id });
    expect(write?.idempotencyKey).toBeTruthy();
    expect(await chargeHeadsStore.getHeadById(cartage.id)).toBeNull();
  });

  it("refuses a reassignment onto the same head without reaching the server", async () => {
    const cartage = await chargeHeadsStore.upsertHead({ name: "Cartage", code: "CART" });
    const before = server.calls.length;

    await expect(chargeHeadsStore.reassignHead(cartage.id, cartage.id)).rejects.toThrow(/different/i);
    expect(server.calls.slice(before)).toHaveLength(0);
  });

  it("refuses an invalid SAC or treatment locally, so the server is not asked to store one", async () => {
    await expect(
      chargeHeadsStore.upsertHead({ name: "Bad SAC", code: "SAC1", sac_code: "9967" }),
    ).rejects.toThrow(/SAC/i);

    await expect(
      chargeHeadsStore.upsertHead({
        name: "Bad Treatment",
        code: "BAD",
        default_treatment: "capitalise" as never,
      }),
    ).rejects.toThrow(/must be one of/i);

    expect(server.calls.filter((call) => call.method === "POST")).toHaveLength(0);
  });

  it("writes a new head with its presets under config and queues nothing", async () => {
    const head = await chargeHeadsStore.upsertHead({
      name: "Cold Chain",
      code: "COLD",
      sac_code: "996799",
      default_treatment: "expense",
      allowed_sign: "both",
    });

    const write = server.calls.find((call) => call.method === "POST");
    expect(write?.path).toBe("/api/till/masters/lookups");
    expect(write?.idempotencyKey).toBeTruthy();
    expect(write?.body).toMatchObject({
      type: "charge_head",
      name: "Cold Chain",
      code: "COLD",
      config: { sac_code: "996799", allowed_sign: "both", default_treatment: "expense" },
    });
    expect(server.calls.some((call) => call.path.startsWith("/api/sync/push"))).toBe(false);

    const reread = await chargeHeadsStore.getHeadById(head.id);
    expect(reread?.sac_code).toBe("996799");

    expect(await chargeHeadsStore.deleteHead(head.id)).toBe(true);
    expect(await chargeHeadsStore.getHeadById(head.id)).toBeNull();
  });

  it("keeps the seeded flag and the untouched presets when a default head is edited", async () => {
    const freight = (await chargeHeadsStore.getAllHeads(true)).find((head) => head.name === "Freight")!;

    const updated = await chargeHeadsStore.upsertHead({
      id: freight.id,
      name: "Freight",
      code: "FREIGHT",
      default_itc_eligibility: "blocked",
    });

    expect(updated.seeded).toBe(true);
    expect(updated.sac_code).toBe("996731");
    expect(updated.default_itc_eligibility).toBe("blocked");

    const write = server.calls.find((call) => call.method === "PUT");
    expect(write?.body).toMatchObject({ config: { seeded: true, default_itc_eligibility: "blocked" } });
    expect((await chargeHeadsStore.getAllHeads(false)).length).toBe(DEFAULT_CHARGE_HEADS.length);
  });

  it("makes an assessable head a cost addition, the rule the server applies too", async () => {
    const head = await chargeHeadsStore.upsertHead({
      name: "Insurance",
      code: "INSURANCE",
      include_in_assessable: true,
      default_treatment: "expense",
    });

    expect(head.default_treatment).toBe("add_to_cost");
  });
});
