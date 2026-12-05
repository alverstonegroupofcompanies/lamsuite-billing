import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { purchaseOrderService } from "./purchaseOrderService";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { storeDeviceService } from "../auth/storeDeviceService";

const lines = [
  { product_id: "p1", product_name: "Amoxicillin", ordered_qty: 10, purchase_rate: 100, gst_percent: 12 },
];

/** The order door: the server numbers the row, totals it and answers with its own copy. */
const stubOrderServer = () => {
  const calls: Array<{ url: string; method: string; body: any }> = [];
  let seq = 1;

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: any, init: any) => {
      const method = String(init?.method ?? "GET");
      const body = init?.body ? JSON.parse(init.body) : null;
      calls.push({ url: String(url), method, body });

      if (method === "GET") return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };

      const issued = seq;
      seq += 1;
      return {
        ok: true,
        status: 201,
        json: async () => ({
          success: true,
          purchase_order: {
            id: 40 + issued,
            external_id: body?.external_id,
            module_key: body?.module_key === "pr" ? "order" : "purchase_order",
            // the till's own key is what it sent; the number is what the server drew
            invoice_number: `PO-26-27-${String(issued).padStart(4, "0")}`,
            po_number: `PO-26-27-${String(issued).padStart(4, "0")}`,
            supplier_id: 5,
            supplier_name: body?.supplier_name,
            po_date: "2026-10-01",
            expected_delivery_date: body?.expected_delivery_date ?? null,
            total_amount: 1120,
            status: "pending",
            notes: body?.notes ?? null,
            items: (body?.items ?? []).map((it: any) => ({
              product_id: 9,
              product_name: it.product_name,
              hsn_code: it.hsn_code ?? null,
              ordered_qty: it.ordered_qty,
              received_qty: 0,
              purchase_rate: it.purchase_rate,
              gst_percent: it.gst_percent,
              total_amount: 1120,
            })),
          },
        }),
      };
    })
  );

  return calls;
};

describe("PurchaseOrderService", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("files the order with the server and prints the number it drew", async () => {
    const calls = stubOrderServer();

    const res = await purchaseOrderService.createPO({
      module_key: "po",
      supplier_id: "sup_1",
      supplier_name: "Apex Healthcare",
      po_date: "2026-10-01",
      expected_delivery_date: "2026-10-10",
      items: lines,
      notes: "Reorder before stock-out",
    });

    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    const write = calls.find((c) => c.method === "POST")!;
    expect(write.url).toContain("/api/purchase-orders");
    expect(write.body.external_id).toMatch(/^purchase_order_/);
    // The till names its own row but neither numbers nor totals it.
    expect(write.body).not.toHaveProperty("po_number");
    expect(write.body).not.toHaveProperty("id");
    expect(write.body).not.toHaveProperty("total_amount");
    expect(write.body.items[0]).toMatchObject({ product_id: "p1", ordered_qty: 10, purchase_rate: 100 });

    expect(res.success).toBe(true);
    expect(res.poNumber).toBe("PO-26-27-0001");

    const stored = await sqliteStorage.findById<any>("purchase_orders", res.poId);
    expect(stored.server_id).toBe("41");
    expect(stored.po_number).toBe("PO-26-27-0001");
    expect(stored.total_amount).toBe(1120);
    expect(stored.status).toBe("pending");
    expect(stored.notes).toBe("Reorder before stock-out");

    const items = await sqliteStorage.findAll<any>("purchase_order_items");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ po_id: res.poId, ordered_qty: 10, received_qty: 0 });

    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });

  it("takes each number from the server rather than counting its own book", async () => {
    stubOrderServer();

    const first = await purchaseOrderService.createPO({
      supplier_id: "sup_1",
      supplier_name: "Apex Healthcare",
      po_date: "2026-10-01",
      items: lines,
    });
    const second = await purchaseOrderService.createPO({
      supplier_id: "sup_1",
      supplier_name: "Apex Healthcare",
      po_date: "2026-10-02",
      items: lines,
    });

    expect(first.poNumber).toBe("PO-26-27-0001");
    expect(second.poNumber).toBe("PO-26-27-0002");
  });

  it("records nothing when the server refuses the order", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 422,
        json: async () => ({
          success: false,
          message: "This supplier does not belong to this store.",
        }),
      }))
    );

    await expect(
      purchaseOrderService.createPO({
        supplier_id: "sup_other",
        supplier_name: "Someone Else",
        po_date: "2026-10-01",
        items: lines,
      })
    ).rejects.toThrow(/does not belong to this store/i);

    expect(await sqliteStorage.findAll("purchase_orders")).toHaveLength(0);
    expect(await sqliteStorage.findAll("purchase_order_items")).toHaveLength(0);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });

  it("reads the order book from the server and mirrors what it shows", async () => {
    const reads: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        reads.push(String(url));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: [
              {
                id: 88,
                external_id: "po_from_admin",
                module_key: "purchase_order",
                po_number: "PO-26-27-0009",
                supplier_id: 5,
                supplier_name: "Apex Healthcare",
                po_date: "2026-10-05",
                total_amount: 1120,
                status: "partially_received",
                created_at: "2026-10-05T10:00:00.000000Z",
                items: [
                  {
                    product_id: 9,
                    product_name: "Amoxicillin",
                    ordered_qty: 10,
                    received_qty: 4,
                    purchase_rate: 100,
                    gst_percent: 12,
                    total_amount: 1120,
                  },
                ],
              },
            ],
          }),
        };
      })
    );

    const orders = await purchaseOrderService.getAllOrders();

    expect(reads.filter((u) => u.includes("/api/purchase-orders"))).toHaveLength(1);
    expect(orders).toHaveLength(1);
    expect(orders[0].server_id).toBe("88");
    expect(orders[0].status).toBe("partially_received");
    expect(orders[0].items[0]).toMatchObject({ ordered_qty: 10, received_qty: 4 });

    // The receipt the server reports is what the till now holds.
    const stored = await sqliteStorage.findById<any>("purchase_orders", "po_from_admin");
    expect(stored.status).toBe("partially_received");
    const items = await sqliteStorage.findAll<any>("purchase_order_items");
    expect(items[0].received_qty).toBe(4);
  });

  it("still shows the orders it mirrored when the server cannot be reached", async () => {
    stubOrderServer();
    const res = await purchaseOrderService.createPO({
      supplier_id: "sup_1",
      supplier_name: "Apex Healthcare",
      po_date: "2026-10-01",
      items: lines,
    });

    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));

    const orders = await purchaseOrderService.getAllOrders();
    expect(orders.map((o) => o.po_number)).toEqual(["PO-26-27-0001"]);
    expect(orders[0].id).toBe(res.poId);
    expect(orders[0].items[0].product_name).toBe("Amoxicillin");
  });
});
