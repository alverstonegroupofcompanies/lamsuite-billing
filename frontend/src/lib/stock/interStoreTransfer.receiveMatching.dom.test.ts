import { afterEach, describe, it, expect, beforeEach, vi } from "vitest";
import { sqliteStorage, getMockDatabase } from "../db/sqliteStorage";
import { interStoreTransferService, type InterStoreTransfer } from "./interStoreTransferService";
import { memoryCache } from "../data/memoryCache";
import { withMasters } from "../../test/mastersFixture";

/**
 * P-STORE-SCOPE: a till receives a transfer into ITS OWN store. The transfer
 * lines reference the sending store's product ids; the SERVER resolves each
 * line to the receiving store's product and reports the resolution, and the
 * till only mirrors what that answer credited.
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

  function dispatchedTransfer(
    overrides: Partial<InterStoreTransfer> = {},
    lineOverrides: Partial<InterStoreTransfer["lines"][number]> = {}
  ): InterStoreTransfer {
    return {
      id: "st_trx_1",
      server_id: "700",
      transfer_no: "TRF-FE-1",
      transfer_date: "2026-11-19",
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
      status: "dispatched",
      default_rate_basis: "sel_rate",
      gst_treatment: "intra_state",
      lines: [
        {
          id: "line_1",
          server_item_id: "9101",
          line_no: 1,
          product_id: "prod_src_1",
          product_name: "Paracetamol 500mg",
          barcode: "SRC-100",
          hsn_code: "30049099",
          batch_id: "batch_src_1",
          batch_no: "B1",
          expiry_date: "2030-06-30",
          units_per_pack: 10,
          pack_unit_name: "pack",
          loose_unit_name: "pc",
          available_stock_packs: 0,
          available_stock_loose: 0,
          available_stock_total: 10,
          transfer_packs: 0,
          transfer_loose: 5,
          transfer_total_qty: 5,
          remaining_stock_total: 5,
          rate_basis: "sel_rate",
          unit_rate: 22,
          loose_rate: 2.2,
          mrp: 25.5,
          taxable_amount: 110,
          gst_percent: 12,
          cgst_amount: 0,
          sgst_amount: 0,
          igst_amount: 0,
          total_amount: 110,
          is_near_expiry: false,
          is_expired: false,
          warnings: [],
          ...lineOverrides,
        },
      ],
      item_count: 1,
      total_transfer_qty: 5,
      total_transfer_packs: 0.5,
      taxable_subtotal: 110,
      total_tax: 0,
      cgst_total: 0,
      sgst_total: 0,
      igst_total: 0,
      grand_total: 110,
      audit_logs: [],
      created_at: Date.now(),
      updated_at: Date.now(),
      ...overrides,
    } as InterStoreTransfer;
  }

  async function seedTransfer(overrides: Partial<InterStoreTransfer> = {}, lineOverrides: Partial<InterStoreTransfer["lines"][number]> = {}) {
    const transfer = dispatchedTransfer(overrides, lineOverrides);
    await sqliteStorage.insertRecord("stock_transfers", transfer.id, transfer as unknown as Record<string, unknown>);
    return transfer;
  }

  function stubReceive(body: Record<string, any>, status = 200) {
    const calls: Array<{ url: string; init: any }> = [];
    vi.stubGlobal(
      "fetch",
      withMasters(
        vi.fn(async (url: any, init: any) => {
          calls.push({ url: String(url), init });
          return { ok: status < 400, status, json: async () => body };
        })
      )
    );
    return calls;
  }

  const receivedReply = (resolution: Record<string, any>) => ({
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
  });

  it("credits the destination product the server resolved", async () => {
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

    const calls = stubReceive(receivedReply({ dest_product_id: "prod_mine_1", received_qty: 5 }));
    const transfer = await seedTransfer();

    const received = await interStoreTransferService.receiveTransfer(
      transfer.id,
      [{ line_id: "line_1", received_packs: 0, received_loose: 5 }],
      "Receiver"
    );

    expect(received.status).toBe("received");
    expect(received.lines[0].dest_product_id).toBe("prod_mine_1");
    expect(received.lines[0].dest_match).toBe("barcode");

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/api/stock/transfers/700/receive");
    const sent = JSON.parse(calls[0].init.body);
    expect(sent.lines).toEqual([{ item_id: "9101", received_qty: 5, shortage_reason: null }]);

    const mine = await sqliteStorage.findById<any>("products", "prod_mine_1");
    expect(mine.current_stock).toBe(5);

    const batch = (await sqliteStorage.findAll<any>("product_batches")).find(
      (b) => b.product_id === "prod_mine_1" && b.batch_no === "B1"
    );
    expect(batch).toBeTruthy();
    expect(batch.stock_qty).toBe(5);
    expect(batch.expiry_date).toBe("2030-06-30");

    const tx = (await sqliteStorage.findAll<any>("stock_transactions")).find(
      (t) => t.event_type === "TRANSFER_IN"
    );
    expect(tx?.product_id).toBe("prod_mine_1");
    expect(tx?.qty_delta).toBe(5);
  });

  it("does not invent stock for a product the server created in this store", async () => {
    stubReceive(receivedReply({ dest_product_id: "prod_created_9", received_qty: 5 }));
    const transfer = await seedTransfer();

    const received = await interStoreTransferService.receiveTransfer(
      transfer.id,
      [{ line_id: "line_1", received_packs: 0, received_loose: 5 }],
      "Receiver"
    );

    expect(received.status).toBe("received");
    expect(received.lines[0].dest_product_id).toBe("prod_created_9");

    // The catalog pull brings the server-created product's row and stock; the
    // till does not fashion a local copy of its own.
    const stray = (await sqliteStorage.findAll<any>("product_batches")).filter(
      (b) => b.batch_no === "B1"
    );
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

    stubReceive(
      {
        success: false,
        error: "TRANSFER_MAPPING_REQUIRED",
        message: 'No product in this store matches "Paracetamol 500mg" (barcode SRC-100, batch B1).',
      },
      422
    );
    const transfer = await seedTransfer();

    await expect(
      interStoreTransferService.receiveTransfer(
        transfer.id,
        [{ line_id: "line_1", received_packs: 0, received_loose: 5 }],
        "Receiver"
      )
    ).rejects.toThrow(/No product in this store matches/);

    const twin = await sqliteStorage.findById<any>("products", "prod_twin_1");
    expect(twin.current_stock).toBe(0);
    expect(await sqliteStorage.findAll<any>("stock_transactions")).toHaveLength(0);
  });

  it("refuses to receive a transfer that never reached the server", async () => {
    const transfer = await seedTransfer({ server_id: undefined });

    await expect(
      interStoreTransferService.receiveTransfer(
        transfer.id,
        [{ line_id: "line_1", received_packs: 0, received_loose: 5 }],
        "Receiver"
      )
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

    stubReceive(receivedReply({ dest_product_id: "prod_foreign_1", received_qty: 5 }));
    const transfer = await seedTransfer();

    await interStoreTransferService.receiveTransfer(
      transfer.id,
      [{ line_id: "line_1", received_packs: 0, received_loose: 5 }],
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
