import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { purchaseOrderService } from "./purchaseOrderService";
import { purchaseLine, purchaseRow, purchaseServer } from "../../test/purchaseServer";

/**
 * T3.4 / ONL-001: a purchase order is the store's row.
 *
 * The till mirrored every order into its own `purchase_orders`/`purchase_order_items` tables and
 * fell back to that copy when the store did not answer, so an order raised next door was missing
 * here, a receipt the store recorded against this till's order never arrived, and a screen could
 * show an order the store had already cancelled. Both doors are the store's now: the number is drawn
 * from the store's own `PO-…`/`PRQ-…` book, and the book is read rather than remembered.
 */

const PARTIES = [{ id: 5, external_id: "sup_apex_po", name: "Apex Healthcare" }];
const PRODUCTS = [{ id: 9, external_id: "p1", name: "Amoxicillin 500mg Capsule", gst_percent: 12 }];

const lines = [
  {
    product_id: "p1",
    product_name: "Amoxicillin 500mg Capsule",
    ordered_qty: 10,
    purchase_rate: 100,
    gst_percent: 12,
  },
];

/** An order another counter raised and the store has since received part of. */
function orderRow(overrides: Record<string, unknown> = {}) {
  return purchaseRow({
    id: 88,
    external_id: null,
    module_key: "purchase_order",
    supplier_id: 5,
    supplier_name: "Apex Healthcare",
    invoice_number: "PO-26-27-0009",
    document_number: "PO-26-27-0009",
    po_number: "PO-26-27-0009",
    invoice_date: "2026-10-05",
    po_date: "2026-10-05",
    grand_total: 1120,
    total_amount: 1120,
    status: "partially_received",
    created_at: "2026-10-05T10:00:00.000000Z",
    items: [
      purchaseLine({
        id: 301,
        product_id: 9,
        product_name: "Amoxicillin 500mg Capsule",
        qty: 10,
        pack_qty: 10,
        units_per_pack: 1,
        received_qty: 4,
        purchase_rate: 100,
        gst_percent: 12,
        taxable_amount: 1000,
        total_amount: 1120,
      }),
    ],
    ...overrides,
  });
}

function stubStore(options: Parameters<typeof purchaseServer>[0] = {}) {
  const store = purchaseServer({
    parties: PARTIES,
    products: PRODUCTS,
    series: "PUR/2026-27/",
    dnSeries: "DN/2026-27/",
    poSeries: "PO-26-27-",
    prSeries: "PRQ-26-27-",
    purchases: [orderRow()],
    ...options,
  });
  store.install();

  return store;
}

async function deviceRows(table: string) {
  return await sqliteStorage.findAll(table);
}

describe("purchaseOrderService - the order is the store's row", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("files the order on the store and prints the number the store drew", async () => {
    const store = stubStore();

    const res = await purchaseOrderService.createPO({
      module_key: "po",
      supplier_id: "sup_apex_po",
      supplier_name: "Apex Healthcare",
      po_date: "2026-10-01",
      expected_delivery_date: "2026-10-10",
      items: lines,
      notes: "Reorder before stock-out",
    });

    const filed = store.sent("POST", "/api/purchase-orders");
    expect(filed).toHaveLength(1);
    expect(filed[0].idempotencyKey).toMatch(/^purchase_order_/);
    expect(filed[0].body?.external_id).toBe(filed[0].idempotencyKey);
    // The till names its own row but neither numbers nor totals it.
    expect(filed[0].body).not.toHaveProperty("po_number");
    expect(filed[0].body).not.toHaveProperty("id");
    expect(filed[0].body).not.toHaveProperty("total_amount");
    expect(filed[0].body?.items[0]).toMatchObject({ product_id: "p1", ordered_qty: 10, purchase_rate: 100 });

    expect(res.success).toBe(true);
    expect(res.poNumber).toBe("PO-26-27-0001");
    expect(store.find(res.poId)?.po_number).toBe("PO-26-27-0001");

    // The store resolved the party by the key this till holds, priced the line and filed the row.
    const row = store.find(res.poId);
    expect(row).toMatchObject({ supplier_id: 5, status: "pending", total_amount: 1120 });
    expect(row?.items[0]).toMatchObject({ product_id: 9, qty: 10, received_qty: 0 });

    // No order book beside the store's for a later counter to disagree with.
    expect(await deviceRows("purchase_orders")).toHaveLength(0);
    expect(await deviceRows("purchase_order_items")).toHaveLength(0);
    expect(await deviceRows("sync_queue")).toHaveLength(0);
  });

  it("takes each number from the store's own books, order and requisition", async () => {
    const store = stubStore();

    const first = await purchaseOrderService.createPO({
      supplier_id: "sup_apex_po",
      supplier_name: "Apex Healthcare",
      po_date: "2026-10-01",
      items: lines,
    });
    const second = await purchaseOrderService.createPO({
      supplier_id: "sup_apex_po",
      supplier_name: "Apex Healthcare",
      po_date: "2026-10-02",
      items: lines,
    });
    const requisition = await purchaseOrderService.createPO({
      module_key: "pr",
      supplier_id: "sup_apex_po",
      supplier_name: "Apex Healthcare",
      po_date: "2026-10-03",
      items: lines,
    });

    expect(first.poNumber).toBe("PO-26-27-0001");
    expect(second.poNumber).toBe("PO-26-27-0002");
    // A requisition is a different book: it does not consume an order number.
    expect(requisition.poNumber).toBe("PRQ-26-27-0001");
    expect(store.find(requisition.poId)?.module_key).toBe("order");
    expect(store.find(requisition.poId)?.status).toBe("draft");
  });

  it("refuses an order with no lines before asking the store", async () => {
    const store = stubStore();

    await expect(
      purchaseOrderService.createPO({
        supplier_id: "sup_apex_po",
        supplier_name: "Apex Healthcare",
        po_date: "2026-10-01",
        items: [],
      })
    ).rejects.toThrow(/at least one line item/);
    expect(store.calls).toHaveLength(0);
  });

  it("shows the store's refusal and files nothing", async () => {
    const store = stubStore();

    await expect(
      purchaseOrderService.createPO({
        supplier_id: "999",
        supplier_name: "Someone Else",
        po_date: "2026-10-01",
        items: lines,
      })
    ).rejects.toThrow(/does not belong to this store/i);

    expect(store.purchases.filter((row) => row.module_key === "purchase_order")).toHaveLength(1);
    expect(await deviceRows("purchase_orders")).toHaveLength(0);
    expect(await deviceRows("purchase_order_items")).toHaveLength(0);
  });

  it("reads the store's book, including a receipt this till never saw", async () => {
    const store = stubStore();

    const orders = await purchaseOrderService.getAllOrders();

    const asked = store.sent("GET", "/api/purchase-orders");
    expect(asked).toHaveLength(1);
    expect(asked[0].query).not.toHaveProperty("store_id");

    expect(orders).toHaveLength(1);
    expect(orders[0].id).toBe("88");
    expect(orders[0].po_number).toBe("PO-26-27-0009");
    expect(orders[0].po_date).toBe("2026-10-05");
    expect(orders[0].module_key).toBe("po");
    expect(orders[0].status).toBe("partially_received");
    // What came in is the store's figure, not the quantity this till last typed.
    expect(orders[0].items[0]).toMatchObject({ ordered_qty: 10, received_qty: 4, purchase_rate: 100 });
    expect(await deviceRows("purchase_orders")).toHaveLength(0);
    expect(await deviceRows("purchase_order_items")).toHaveLength(0);
  });

  it("shows this till's order beside another counter's, newest first", async () => {
    const store = stubStore();

    const res = await purchaseOrderService.createPO({
      supplier_id: "sup_apex_po",
      supplier_name: "Apex Healthcare",
      po_date: "2026-10-01",
      items: lines,
    });

    const orders = await purchaseOrderService.getAllOrders();
    expect(orders.map((o) => o.po_number)).toEqual(["PO-26-27-0001", "PO-26-27-0009"]);
    expect(orders[0].id).toBe(res.poId);
    expect(store.purchases.filter((row) => row.module_key === "purchase_order")).toHaveLength(2);
  });

  it("fails closed when the store will not answer the book", async () => {
    stubStore({ refuse: [{ method: "GET", path: "/api/purchase-orders", status: 503 }] });

    // An order book nobody read is not a book with no orders in it, and not this machine's copy either.
    await expect(purchaseOrderService.getAllOrders()).rejects.toThrow();
    expect(await deviceRows("purchase_orders")).toHaveLength(0);
  });

  it("rejects when the store cannot be reached at all", async () => {
    stubStore();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      })
    );

    await expect(purchaseOrderService.getAllOrders()).rejects.toThrow(/could not be reached/);
  });

  it("writes no device table from this module", async () => {
    const source = readFileSync(join(process.cwd(), "src/lib/purchases/purchaseOrderService.ts"), "utf8");

    expect(source).not.toContain("sqliteStorage");
    expect(source).not.toContain("../db/");
    expect(source).not.toContain("insertRecord");
    expect(source).not.toContain("updateRecord");
    expect(source).not.toContain("sync_state");
    expect(source).not.toContain("serverActionsBlocked");
  });
});
