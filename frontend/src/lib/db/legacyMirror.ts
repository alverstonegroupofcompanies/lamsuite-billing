import { sqliteStorage } from "./sqliteStorage";
import { productsStore, type ProductBatch, type ProductItem } from "../masters/productsStore";
import { partiesStore, type PartyMaster } from "../masters/partiesStore";

/**
 * T3.1 — the masters stopped being a device table.
 *
 * `productsStore.upsert*` and `partiesStore.upsert*` are the cache fold they have to
 * be under the online-only model: the row is the server's, and the till holds a
 * short-lived copy of the answer. Modules that still keep a ledger of their own —
 * the cart's stock decrement, a transfer, an adjustment, a peer snapshot — used to get
 * their device row written by that same call. They write it here first, then fold, so
 * T3.1 changes who owns a master without quietly stopping a stock figure from landing.
 *
 * Each module drops its calls when its own W3 task moves that ledger to the server;
 * this file dies with `lib/db` at T4.2.
 */
async function write(table: "products" | "product_batches" | "customers" | "suppliers" | "doctors" | "patients", row: { id: string | number }): Promise<void> {
  await sqliteStorage.insertRecord(table, String(row.id), row as unknown as Record<string, unknown>);
}

export const legacyMirror = {
  async product(product: ProductItem): Promise<void> {
    await write("products", product);
    await productsStore.upsertProduct(product);
  },

  async batch(batch: ProductBatch): Promise<void> {
    await write("product_batches", batch);
    await productsStore.upsertBatch(batch);
  },

  /** The party kind picks the device table; the door's row carries all four. */
  async party(party: PartyMaster): Promise<void> {
    const table =
      party.type === "supplier"
        ? "suppliers"
        : party.type === "doctor"
          ? "doctors"
          : party.type === "patient"
            ? "patients"
            : "customers";
    await write(table, party);
    await partiesStore.upsertParty(party);
  },
};
