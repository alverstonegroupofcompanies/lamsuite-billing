import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { productsStore } from "./productsStore";
import { memoryCache } from "../data/memoryCache";
import { mastersServer, type MastersServer } from "../../test/mastersServer";

/**
 * ONL-006 / T3.1 — whether this counter can sell a thing is answered by the
 * server's rows, not by a copy of the catalogue kept on the device.
 *
 * These are the shapes the availability question actually arrives in: Laravel
 * hands decimals back as strings and booleans as 0/1, a scanner's code is a
 * number, a store that has imported nothing has no products at all — and the till
 * must say so instead of showing a demo row it made up.
 */

const PARACETAMOL = {
  id: 201,
  name: "Paracetamol 500mg Tablet",
  barcode: "890001",
  mrp: "20.00",
  sel_rate: "18.00",
  gst_percent: "12.00",
  units_per_pack: 10,
  is_active: true,
  store_id: 4,
};

describe("product availability read from the server", () => {
  let server: MastersServer;

  beforeEach(() => {
    memoryCache.clear();
    server = mastersServer({ products: [] });
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("answers an empty store as an empty store, with nothing fabricated", async () => {
    expect(await productsStore.getAllProducts()).toEqual([]);
    expect(await productsStore.searchProducts("paracetamol")).toEqual([]);
    expect(await productsStore.findProductByBarcode("890001")).toBeNull();

    const bootstrap = await productsStore.ensureCatalogPopulated("4");
    expect(bootstrap).toEqual({ populated: false, count: 0, source: "server" });

    // Every answer cost a question to the server, and none of it a write.
    expect(server.calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("reads 1, true and an omitted flag as active, and false as withdrawn", async () => {
    server.set("products", [
      { ...PARACETAMOL, id: 201, name: "Paracetamol 500mg Tablet", is_active: true },
      { ...PARACETAMOL, id: 202, name: "Paracetamol 650mg Tablet", is_active: 1 },
      { ...PARACETAMOL, id: 203, name: "Paracetamol Suspension 60ml" },
      { ...PARACETAMOL, id: 204, name: "Paracetamol Discontinued", is_active: false },
    ]);

    const listed = await productsStore.getAllProducts();
    expect(listed.map((row) => row.is_active)).toEqual([true, true, true, false]);

    const searched = await productsStore.searchProducts("paracetamol");
    expect(searched.map((row) => row.id).sort()).toEqual(["201", "202", "203"]);

    // A master screen still has to show the row it withdrew.
    expect(listed.map((row) => row.id)).toContain("204");
  });

  it("coerces the decimals and the pack size the server returns as text", async () => {
    server.set("products", [PARACETAMOL]);

    const row = (await productsStore.getAllProducts())[0];

    expect(row.mrp).toBe(20);
    expect(row.sel_rate).toBe(18);
    expect(row.gst_percent).toBe(12);
    expect(row.units_per_pack).toBe(10);
    expect(typeof row.mrp).toBe("number");
  });

  it("takes a scanned code from a numeric keyboard, and trims what the scanner adds", async () => {
    server.set("products", [{ ...PARACETAMOL, barcode: "8901234567890" }]);

    expect((await productsStore.findProductByBarcode("8901234567890"))?.id).toBe("201");
    expect((await productsStore.findProductByBarcode("  8901234567890  ") as never)?.id).toBe("201");
    expect((await productsStore.findProductByBarcode(8901234567890 as never))?.id).toBe("201");

    const scans = server.calls.filter((call) => call.query.barcode);
    // The code is sent whole and trimmed, and the answer is held — a scanner that
    // reads the same packet twice is one question, not three.
    expect(scans.map((call) => call.query.barcode)).toEqual(["8901234567890"]);
  });

  it("still answers a scan of a withdrawn product so the counter is told why it is refused", async () => {
    server.set("products", [{ ...PARACETAMOL, is_active: false }]);

    const scanned = await productsStore.findProductByBarcode("890001");

    expect(scanned?.id).toBe("201");
    expect(scanned?.is_active).toBe(false);
    expect(await productsStore.findProductByBarcode("")).toBeNull();
  });
});
