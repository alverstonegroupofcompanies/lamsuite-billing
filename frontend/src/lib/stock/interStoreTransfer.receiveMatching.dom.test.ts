import { afterEach, describe, it, expect, beforeEach, vi } from "vitest";
import { sqliteStorage, getMockDatabase } from "../db/sqliteStorage";
import { interStoreTransferService, type InterStoreTransfer } from "./interStoreTransferService";
import { memoryCache } from "../data/memoryCache";
import { withMasters } from "../../test/mastersFixture";

/**
 * P-STORE-SCOPE / T3.5: a till receives a transfer into ITS OWN store on the
 * server. The transfer lines reference the sending store's product ids; the
 * SERVER resolves each line to the receiving store's product, credits its
 * shelf and reports the resolution. The till records that answer and moves no
 * device shelf of its own.
 */
describe("InterStoreTransferService receive matching (P-STORE-SCOPE)", () => {
  beforeEach(() => {
    getMockDatabase().reset();
    memoryCache.clear();
    window.localStorage.setItem("lamsuite_active_store_id", "store_B");
    getMockDatabase().setStore("store_B");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function draftTransfer(overrides: Partial<InterStoreTransfer> = {}): InterStoreTransfer {
    return {
      id: "st_draft_1",
      transfer_no: "DRAFT-00001",
      transfer_date: "2026-12-04",
      source_store_id: "store_A",
      source_store_name: "Store A",
      source_store_gstin: "",
      source_store_address: "",
      source_store_state_code: "32",
      destination_store_id: "store_B",
      destination_store_name: "Store B",
      destination_store_gstin: "",
      destination_store_address: "",
      destination_store_state_code: "32",
      transport_details: {},
      status: "draft",
      default_rate_basis: "sel_rate",
      gst_treatment: "intra_state",
      lines: [],
      item_count: 0,
      total_transfer_qty: 0,
      total_transfer_packs: 0,
      taxable_subtotal: 0,
      total_tax: 0,
      cgst_total: 0,
      sgst_total: 0,
      igst_total: 0,
      grand_total: 0,
      audit_logs: [],
      created_at: Date.now(),
      updated_at: Date.now(),
      ...overrides,
    } as InterStoreTransfer;
  }

  const serverRow = (overrides: Record<string, any> = {}) => ({
    id: 700,
    from_store_id: "store_A",
    to_store_id: "store_B",
    transfer_number: "TRF-FE-1",
    status: "dispatched",
    created_at: "2026-12-04T09:00:00",
    fromStore: { id: "store_A", name: "Store A" },
    toStore: { id: "store_B", name: "Store B" },
    items: [
      {
        id: 9101,
        product_id: "prod_src_1",
        batch_no: "B1",
        qty: 5,
        received_qty: null,
        short_qty: null,
        product: { id: "prod_src_1", name: "Paracetamol 500mg", barcode: "SRC-100" },
      },
    ],
    ...overrides,
  });

  type StubReply = { status: number; body: Record<string, any> };

  function stubServer(options: { transfers?: Record<string, any>[]; draft?: InterStoreTransfer; receive?: StubReply } = {}) {
    const calls: Array<{ url: string; init: any }> = [];
    const drafts = options.draft ? [options.draft] : [];

    vi.stubGlobal(
      "fetch",
      withMasters(
        vi.fn(async (url: any, init: any) => {
          const target = String(url);
          calls.push({ url: target, init });
          const method = String(init?.method ?? "GET").toUpperCase();
          const path = new URL(target, "http://localhost").pathname;
          const reply = (body: Record<string, any>, status = 200) => ({
            ok: status < 400,
            status,
            json: async () => body,
          });

          if (path === "/api/drafts" && method === "GET") {
            return reply({ success: true, drafts: [] });
          }
          const draftOne = path.match(/^\/api\/drafts\/([^/]+)$/);
          if (draftOne) {
            const found = drafts.find((candidate) => candidate.id === decodeURIComponent(draftOne[1]));
            return found
              ? reply({
                  draft: {
                    id: found.id,
                    kind: "stock_transfer",
                    cart_payload: { transfer: found },
                    items_count: found.item_count,
                    grand_total: found.grand_total,
                    customer_name: found.destination_store_name,
                    version: 1,
                    status: "open",
                    updated_at: new Date().toISOString(),
                  },
                })
              : reply({ message: "Not found" }, 404);
          }

          if (path === "/api/stock/transfers" && method === "GET") {
            return reply({ success: true, data: options.transfers ?? [] });
          }

          if (path.endsWith("/receive") && method === "POST") {
            const answer = options.receive ?? { status: 500, body: { message: "unexpected receive" } };
            return reply(answer.body, answer.status);
          }

          return reply({ message: "unexpected call" }, 404);
        })
      )
    );
    return calls;
  }

  const receivedReply = (resolution: Record<string, any>) => ({
    status: 200,
    body: {
      success: true,
      id: 700,
      transfer_id: 700,
      transfer_no: "TRF-FE-1",
      status: "received",
      received_at: "2026-12-05 10:00:00",
      resolutions: [
        {
          item_id: 9101,
          source_product_id: "prod_src_1",
          qty: 5,
          short_qty: 0,
          batch_no: "B1",
          ...resolution,
        },
      ],
    },
  });

  it("records the destination product the server resolved and credits no shelf of its own", async () => {
    await sqliteStorage.insertRecord("products", "prod_mine_1", {
      id: "prod_mine_1",
      name: "My Paracetamol",
      barcode: "SRC-100",
      gst_percent: 12,
      units_per_pack: 10,
      mrp: 25.5,
      sel_rate: 22,
      current_stock: 0,
      store_id: "store_B",
      sync_state: "synced",
    });

    const calls = stubServer({
      transfers: [serverRow()],
      receive: receivedReply({ dest_product_id: "prod_mine_1", received_qty: 5 }),
    });

    const received = await interStoreTransferService.receiveTransfer(
      "700",
      [{ line_id: "9101", received_packs: 0, received_loose: 5 }],
      "Receiver"
    );

    expect(received.status).toBe("received");
    expect(received.lines[0].dest_product_id).toBe("prod_mine_1");
    expect(received.lines[0].dest_match).toBe("barcode");

    const receiveCall = calls.find((c) => c.url.includes("/receive"))!;
    expect(receiveCall.url).toContain("/api/stock/transfers/700/receive");
    const sent = JSON.parse(receiveCall.init.body);
    expect(sent.lines).toEqual([{ item_id: "9101", received_qty: 5, shortage_reason: null }]);

    // T3.5: the store credits this store's shelf; the till keeps no copy of it.
    const mine = await sqliteStorage.findById<any>("products", "prod_mine_1");
    expect(mine.current_stock).toBe(0);
    const batch = (await sqliteStorage.findAll<any>("product_batches")).find((b) => b.batch_no === "B1");
    expect(batch).toBeUndefined();
    expect(await sqliteStorage.findAll<any>("stock_transactions")).toHaveLength(0);
  });

  it("does not invent stock for a product the server created in this store", async () => {
    stubServer({
      transfers: [serverRow()],
      receive: receivedReply({ dest_product_id: "prod_created_9", received_qty: 5 }),
    });

    const received = await interStoreTransferService.receiveTransfer(
      "700",
      [{ line_id: "9101", received_packs: 0, received_loose: 5 }],
      "Receiver"
    );

    expect(received.status).toBe("received");
    expect(received.lines[0].dest_product_id).toBe("prod_created_9");

    // The catalog pull brings the server-created product's row and stock; the
    // till does not fashion a local copy of its own.
    const stray = (await sqliteStorage.findAll<any>("product_batches")).filter((b) => b.batch_no === "B1");
    expect(stray).toHaveLength(0);
    expect(await sqliteStorage.findAll<any>("stock_transactions")).toHaveLength(0);
  });

  it("shows the server's identity refusal and keeps the shelf untouched", async () => {
    await sqliteStorage.insertRecord("products", "prod_twin_1", {
      id: "prod_twin_1",
      name: "Glow Face Cream 50g",
      barcode: "SRC-100",
      hsn_sac_code: "33049910",
      gst_percent: 18,
      units_per_pack: 1,
      mrp: 499,
      sel_rate: 449,
      current_stock: 0,
      store_id: "store_B",
      sync_state: "synced",
    });

    stubServer({
      transfers: [serverRow()],
      receive: {
        status: 422,
        body: {
          success: false,
          error: "TRANSFER_MAPPING_REQUIRED",
          message: 'No product in this store matches "Paracetamol 500mg" (barcode SRC-100, batch B1).',
        },
      },
    });

    await expect(
      interStoreTransferService.receiveTransfer("700", [{ line_id: "9101", received_packs: 0, received_loose: 5 }], "Receiver")
    ).rejects.toThrow(/No product in this store matches/);

    const twin = await sqliteStorage.findById<any>("products", "prod_twin_1");
    expect(twin.current_stock).toBe(0);
    expect(await sqliteStorage.findAll<any>("stock_transactions")).toHaveLength(0);
  });

  it("refuses to receive a transfer that never reached the server", async () => {
    stubServer({ draft: draftTransfer() });

    await expect(
      interStoreTransferService.receiveTransfer("st_draft_1", [{ line_id: "line_1", received_packs: 0, received_loose: 5 }], "Receiver")
    ).rejects.toThrow(/has not reached the server/);
  });

  it("never mutates a foreign store's product", async () => {
    getMockDatabase().setStore("store_A");
    await sqliteStorage.insertRecord("products", "prod_foreign_1", {
      id: "prod_foreign_1",
      name: "Store A Paracetamol",
      barcode: "SRC-100",
      current_stock: 42,
      store_id: "store_A",
    });
    await sqliteStorage.insertRecord("product_batches", "batch_foreign_1", {
      id: "batch_foreign_1",
      product_id: "prod_foreign_1",
      batch_no: "B1",
      expiry_date: "2030-06-30",
      stock_qty: 42,
      store_id: "store_A",
    });
    getMockDatabase().setStore("store_B");

    stubServer({
      transfers: [serverRow()],
      receive: receivedReply({ dest_product_id: "prod_foreign_1", received_qty: 5 }),
    });

    await interStoreTransferService.receiveTransfer(
      "700",
      [{ line_id: "9101", received_packs: 0, received_loose: 5 }],
      "Receiver"
    );

    getMockDatabase().setStore("store_A");
    const foreign = await sqliteStorage.findById<any>("products", "prod_foreign_1");
    expect(foreign.current_stock).toBe(42);
    const foreignBatch = await sqliteStorage.findById<any>("product_batches", "batch_foreign_1");
    expect(foreignBatch.stock_qty).toBe(42);
    getMockDatabase().setStore("store_B");
  });
});
