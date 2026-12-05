import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatExpiryDisplay,
  isBatchExpired,
  isBatchSelectable,
  parseExpiryDateParts,
  productsStore,
  type ProductBatch,
  type ProductItem,
} from "./productsStore";
import { memoryCache } from "../data/memoryCache";
import { mastersServer, type MastersServer } from "../../test/mastersServer";

/**
 * ProductsStore against the store server (MST-001, POS-001, POS-002 → ONL-006).
 *
 * A scan and a type-ahead used to be answered by the device's own copy of the
 * catalogue. They are the server's doors now: an exact barcode match including the
 * extra codes, and a prefix match on the indexed columns so a keystroke stays
 * inside the search budget. The pure expiry rules below are the parts the till keeps
 * deciding for itself, because they are arithmetic on the answer it was given.
 */

const AMOX: Record<string, unknown> = {
  id: 41,
  name: "Amoxicillin 500mg",
  barcode: "8901001",
  secondary_barcodes: ["BOX-8901001", "STRIP-8901001"],
  hsn_sac_code: "3004",
  mrp: "65.00",
  sel_rate: "55.00",
  gst_percent: "12.00",
  units_per_pack: 10,
  generic_name: "Amoxicillin Trihydrate",
  strength: "500 mg",
  unit_name: "Capsule",
  sub_unit_name: "Capsule",
  is_active: 1,
  store_id: 7,
};

const AUGMENTIN: Record<string, unknown> = {
  id: 42,
  name: "Augmentin 625mg",
  generic_name: "Amoxycillin and Potassium Clavulanate",
  barcode: "8902002",
  hsn_sac_code: "30041010",
  mrp: 200,
  sel_rate: 180,
  gst_percent: 12,
  units_per_pack: 10,
  is_active: true,
  store_id: 7,
};

describe("ProductsStore & FEFO Batch Engine", () => {
  let server: MastersServer;

  beforeEach(() => {
    memoryCache.clear();
    server = mastersServer({
      products: [{ ...AMOX }, { ...AUGMENTIN }, { id: 43, name: "Product Without Barcode", barcode: null, mrp: 50, sel_rate: 45, gst_percent: 5, units_per_pack: 1, is_active: true, store_id: 7 }],
      batches: [
        { id: 1, product_id: 41, batch_no: "D28", expiry_date: "2028-05-31", stock_qty: 50, store_id: 7 },
        { id: 2, product_id: 41, batch_no: "D26", expiry_date: "2026-11-30", stock_qty: 20, store_id: 7 },
        { id: 3, product_id: 41, batch_no: "D00", expiry_date: "2026-08-31", stock_qty: 0, store_id: 7 },
      ],
    });
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks the server for a scanned code, primary or secondary", async () => {
    const byPrimary = await productsStore.findProductByBarcode("8901001");
    expect(byPrimary?.id).toBe("41");
    expect(byPrimary?.mrp).toBe(65);
    expect(byPrimary?.secondary_barcodes).toEqual(["BOX-8901001", "STRIP-8901001"]);

    expect((await productsStore.findProductByBarcode("BOX-8901001"))?.id).toBe("41");
    expect((await productsStore.findProductByBarcode("STRIP-8901001"))?.id).toBe("41");

    const scans = server.calls.filter((call) => call.query.barcode);
    expect(scans).toHaveLength(3);
    expect(scans.every((call) => call.query.q === undefined)).toBe(true);
    expect(await productsStore.findProductByBarcode("nope")).toBeNull();
  });

  it("asks for the store's rows without naming a store, because the token is the store", async () => {
    await productsStore.getAllProducts();
    await productsStore.searchProducts("Amox");
    await productsStore.findProductByBarcode("8901001");
    await productsStore.getBatchesForProduct("41", true);

    expect(server.calls.length).toBeGreaterThan(1);
    for (const call of server.calls) {
      expect(call.query.store_id).toBeUndefined();
      expect(call.query.active_store_id).toBeUndefined();
      expect(call.body?.store_id).toBeUndefined();
    }
  });

  it("returns batches sorted strictly FEFO, and can show the empty ones", async () => {
    const available = await productsStore.getBatchesForProduct("41", true);

    expect(available.map((batch) => batch.batch_no)).toEqual(["D26", "D28"]);
    expect(await productsStore.getEarliestExpiringBatch("41")).toMatchObject({ batch_no: "D26" });

    const every = await productsStore.getBatchesForProduct("41", false);
    expect(every.map((batch) => batch.batch_no)).toEqual(["D00", "D26", "D28"]);

    const ask = server.calls.find((call) => call.path === "/api/till/masters/batches");
    expect(ask?.query.product_id).toBe("41");
  });

  it("narrowing a search is the server's question, ranked where the prefix cannot reach", async () => {
    const byName = await productsStore.searchProducts("Augmentin");
    expect(byName.map((row) => row.id)).toEqual(["42"]);
    expect(server.calls.some((call) => call.query.q === "Augmentin")).toBe(true);

    // A term in the middle of a field is no index the server can use, so the list
    // this screen already holds is scanned instead of the request being widened.
    const byGeneric = await productsStore.searchProducts("clavulanate");
    expect(byGeneric.map((row) => row.name)).toEqual(["Augmentin 625mg"]);

    expect((await productsStore.searchProducts("8902002")).map((row) => row.id)).toEqual(["42"]);
    expect((await productsStore.searchProducts("Without Barcode")).map((row) => row.id)).toEqual(["43"]);
    expect(await productsStore.searchProducts("NonExistentItem999")).toEqual([]);
    expect(await productsStore.searchProducts("   ")).toEqual([]);
  });

  it("folds a row the till saved into the held list rather than refetching it", async () => {
    const listed = await productsStore.getAllProducts();
    const edited: ProductItem = { ...listed.find((row) => row.id === "41")!, mrp: 70 };

    await productsStore.upsertProduct(edited);

    const again = await productsStore.getAllProducts();
    expect(again.find((row) => row.id === "41")?.mrp).toBe(70);
    expect(server.calls.filter((call) => call.method === "GET")).toHaveLength(1);

    await productsStore.deactivateProduct("41");
    expect((await productsStore.getAllProducts()).map((row) => row.id)).not.toContain("41");
  });

  it("mirrors a batch onto that product's list without a second read", async () => {
    await productsStore.getBatchesForProduct("41", false);
    const edited: ProductBatch = {
      id: "2",
      product_id: "41",
      batch_no: "D26",
      expiry_date: "2026-11-30",
      stock_qty: 7,
    };

    await productsStore.upsertBatch(edited);

    const after = await productsStore.getBatchesForProduct("41", true);
    expect(after.find((batch) => batch.batch_no === "D26")?.stock_qty).toBe(7);
  });

  it("reads a product the held page does not carry by its own door", async () => {
    server.set("products", []);

    expect(await productsStore.getProductById("41")).toBeNull();

    server.set("products", [{ ...AMOX }]);
    expect((await productsStore.getProductById("41"))?.name).toBe("Amoxicillin 500mg");
    expect(server.calls.some((call) => call.path === "/api/products/41")).toBe(true);
  });

  it("accurately detects expired and selectable batches", () => {
    const refDate = new Date("2026-09-30T12:00:00Z");

    expect(isBatchExpired("2026-08-31", refDate)).toBe(true);
    expect(isBatchExpired("2026-08", refDate)).toBe(true);
    expect(isBatchExpired("2026-09-30", refDate)).toBe(false);
    expect(isBatchExpired("2026-10", refDate)).toBe(false);
    expect(isBatchExpired("2027-12-31", refDate)).toBe(false);

    const validBatch: ProductBatch = {
      id: "b1",
      product_id: "p1",
      batch_no: "B1",
      expiry_date: "2027-01-01",
      stock_qty: 15,
    };
    expect(isBatchSelectable(validBatch, refDate)).toBe(true);

    const outOfStockBatch: ProductBatch = { ...validBatch, id: "b2", stock_qty: 0 };
    expect(isBatchSelectable(outOfStockBatch, refDate, true)).toBe(true);
    expect(isBatchSelectable(outOfStockBatch, refDate, false)).toBe(false);

    const expiredBatch: ProductBatch = {
      ...validBatch,
      id: "b3",
      expiry_date: "2025-12-31",
      stock_qty: 25,
    };
    expect(isBatchSelectable(expiredBatch, refDate)).toBe(false);
    expect(isBatchSelectable(expiredBatch, refDate, true, true)).toBe(true);
  });

  it("formats raw ISO expiry timestamps as MM/YY without 1-day UTC conversion shift", () => {
    const rawIsoTimestamp = "2027-10-09T18:30:00.000000Z";
    expect(formatExpiryDisplay(rawIsoTimestamp)).toBe("10/27");

    const parts = parseExpiryDateParts(rawIsoTimestamp);
    expect(parts?.month).toBe("10");
    expect(parts?.year).toBe("27");
    expect(parts?.fullDateStr).toBe("2027-10-10");

    expect(formatExpiryDisplay("2027-12-31")).toBe("12/27");
    expect(formatExpiryDisplay("2028-05")).toBe("05/28");
    expect(formatExpiryDisplay("06/29")).toBe("06/29");
    expect(formatExpiryDisplay(null)).toBe("—");
  });
});
