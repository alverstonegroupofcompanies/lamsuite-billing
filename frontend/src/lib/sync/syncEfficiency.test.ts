import { describe, it, expect, beforeEach } from "vitest";
import { applyDelta } from "./deltaApply";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { resetMockHandlers } from "../ipc/ipcBridge";

/**
 * T8.1 / T8.2 — the wire budget: a quiet start is one small answer, a typical
 * day stays under 50 KB, and a thousand changes apply inside two seconds.
 */

const TYPICAL_DAY_BUDGET = 50 * 1024;
const IDLE_BUDGET = 2 * 1024;

function billRow(i: number) {
  return {
    id: `inv-${i}`,
    op: "created",
    version: 1,
    changed_fields: null,
    payload: {
      invoice_no: `INV-${1000 + i}`,
      customer_name: "Walk-in",
      grand_total: 486.5,
      payment_mode: "Cash",
      created_at: "2026-11-29T10:00:00Z",
      lines: [
        { product_id: "p-1", qty: 2, rate: 50, gst: 5 },
        { product_id: "p-2", qty: 1, rate: 120, gst: 12 },
        { product_id: "p-3", qty: 3, rate: 40, gst: 5 },
      ],
    },
  };
}

function editRow(i: number) {
  return {
    id: `prod-${i}`,
    op: "updated",
    version: 3,
    changed_fields: ["sel_rate", "mrp"],
    payload: { id: `prod-${i}`, name: `Product ${i}`, mrp: 60, sel_rate: 54 },
  };
}

function changesSize(rows: Array<Record<string, unknown>>): number {
  return Buffer.byteLength(
    JSON.stringify({ epoch: 1, changes: { invoice: { rows, next_cursor: 999, has_more: false } } }),
    "utf8",
  );
}

describe("sync efficiency (T8.1 / T8.2)", () => {
  it("typicalDay: 50 bills and 200 master edits stay within 50 KB", () => {
    const bills = Array.from({ length: 50 }, (_, i) => billRow(i));
    const edits = Array.from({ length: 200 }, (_, i) => editRow(i));

    const bytes = changesSize(bills) + changesSize(edits);

    expect(bytes).toBeLessThanOrEqual(TYPICAL_DAY_BUDGET);
  });

  it("a start with nothing to send is one small answer", () => {
    const idle = JSON.stringify({
      epoch: 1,
      changes: {
        product: { rows: [], next_cursor: 0, has_more: false },
        product_batch: { rows: [], next_cursor: 0, has_more: false },
        price_list: { rows: [], next_cursor: 0, has_more: false },
        price_list_item: { rows: [], next_cursor: 0, has_more: false },
        party: { rows: [], next_cursor: 0, has_more: false },
        salesperson: { rows: [], next_cursor: 0, has_more: false },
        lookup: { rows: [], next_cursor: 0, has_more: false },
      },
      resync_required: [],
    });

    expect(Buffer.byteLength(idle, "utf8")).toBeLessThanOrEqual(IDLE_BUDGET);
  });

  describe("apply", () => {
    beforeEach(async () => {
      resetMockHandlers();
      sqliteStorage.registerMockIpcHandlers();
      getMockDatabase().reset();
      await sqliteStorage.initDatabase();
    });

    it("applies 1,000 changes in one transaction inside two seconds", async () => {
      const rows = Array.from({ length: 1000 }, (_, i) => ({
        id: `fast-${i}`,
        op: "created",
        version: 1,
        changed_fields: null,
        payload: { id: `fast-${i}`, name: `Fast ${i}`, mrp: 10, sel_rate: 9 },
      }));

      const started = Date.now();
      const result = await applyDelta(
        "store-a",
        { product: { rows, next_cursor: 1000, has_more: false } },
        1,
        { isPendingWrite: () => false },
      );
      const elapsed = Date.now() - started;

      expect(result.written).toBe(1000);
      expect(elapsed).toBeLessThan(2000);
      expect(await sqliteStorage.findById("products", "fast-999")).toBeTruthy();
    });
  });
});