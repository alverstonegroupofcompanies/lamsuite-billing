import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { itemsDefinition } from "./definitions/items";
import { customersDefinition, suppliersDefinition } from "./definitions/parties";
import { groupsDefinition, unitsDefinition } from "./definitions/categorisation";

describe("data-exchange registry store scoping", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem("lamsuite_pref_active_store_id", "store_A");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("tags imported rows with the active store preference", () => {
    expect((itemsDefinition.transformRow!({ barcode: "IMP-100", name: "Imported", mrp: 12 }) as any).store_id).toBe("store_A");
    expect((customersDefinition.transformRow!({ name: "Rahul", phone: "9847012345" }) as any).store_id).toBe("store_A");
    expect((suppliersDefinition.transformRow!({ name: "Apex" }) as any).store_id).toBe("store_A");
    expect((groupsDefinition.transformRow!({ name: "Analgesics" }) as any).store_id).toBe("store_A");
    expect((unitsDefinition.transformRow!({ name: "STRIP", symbol: "STP" }) as any).store_id).toBe("store_A");
  });

  it("exportQuery delegates to /api/data-exchange/export/{entity}", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: any) => {
        calls.push(String(input));
        return {
          ok: true,
          status: 200,
          json: async () => ({ rows: [{ id: "1", name: "Store A Row" }] }),
        };
      }),
    );

    const items = await itemsDefinition.exportQuery!();
    const customers = await customersDefinition.exportQuery!();
    const units = await unitsDefinition.exportQuery!();

    expect(items).toHaveLength(1);
    expect(customers).toHaveLength(1);
    expect(units).toHaveLength(1);
    expect(calls[0]).toContain("/api/data-exchange/export/products");
    expect(calls[1]).toContain("/api/data-exchange/export/customers");
    expect(calls[2]).toContain("/api/data-exchange/export/units");
  });
});
