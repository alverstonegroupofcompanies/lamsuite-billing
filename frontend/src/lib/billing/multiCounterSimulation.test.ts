import { describe, it, expect, beforeEach, vi } from "vitest";
import { sqliteStorage } from "../db/sqliteStorage";
import { counterSequenceService } from "../auth/counterSequenceService";
import { multiCounterStockService } from "../stock/multiCounterStockService";
import { documentLockService } from "./documentLockService";
import { claimHeldBill } from "../data/serverHeldBills";
import { cashShiftService } from "./cashShiftService";
import { productsStore, type ProductBatch, type ProductItem } from "../masters/productsStore";

describe("Multi-Counter Concurrent Billing & Synchronization Simulation", () => {
  beforeEach(async () => {
    await sqliteStorage.initDatabase();
    await sqliteStorage.clearTable("counter_sequences");
    await sqliteStorage.clearTable("stock_transactions");
    await sqliteStorage.clearTable("document_locks");
    await sqliteStorage.clearTable("cash_shifts");
    await sqliteStorage.clearTable("store_day_closes");
  });

  it("simulates 3 counters billing the same batch concurrently offline: proves no duplicate numbers, no lost sales, correct commutative stock merge", async () => {
    const fy = "2026-27";
    const batchId = "batch_paracetamol_500";
    const productId = "prod_pcm_500";
    const initialOpeningStock = 20;

    // 1. Seed initial Product and Batch with 20 units
    const testProduct: ProductItem = {
      id: productId,
      barcode: "890123400001",
      name: "Paracetamol 500mg Strip",
      mrp: 40,
      sel_rate: 35,
      gst_percent: 12,
      current_stock: initialOpeningStock,
      units_per_pack: 1,
      is_active: true,
    };
    await productsStore.upsertProduct(testProduct);

    const testBatch: ProductBatch = {
      id: batchId,
      product_id: productId,
      batch_no: "PCM-2026-X1",
      expiry_date: "2028-12-31",
      stock_qty: initialOpeningStock,
      selling_rate: 35,
      mrp: 40,
    };
    await productsStore.upsertBatch(testBatch);

    // 2. Counters go OFFLINE. Counter 01, Counter 02, Counter 03 generate independent sequence numbers
    const invoiceNumC1 = await counterSequenceService.getNextDocumentNumber("cntr_01", "C01", "invoice", fy);
    const invoiceNumC2 = await counterSequenceService.getNextDocumentNumber("cntr_02", "C02", "invoice", fy);
    const invoiceNumC3 = await counterSequenceService.getNextDocumentNumber("cntr_03", "C03", "invoice", fy);

    // Verify 100% collision-free invoice numbers
    expect(invoiceNumC1).toBe("C01-INV-1001");
    expect(invoiceNumC2).toBe("C02-INV-1001");
    expect(invoiceNumC3).toBe("C03-INV-1001");

    const numberSet = new Set([invoiceNumC1, invoiceNumC2, invoiceNumC3]);
    expect(numberSet.size).toBe(3);

    // 3. Each counter bills from the same batch concurrently offline
    // Counter 01 sells 5 units
    const c1Events = [
      {
        id: "tx_c1_001",
        product_id: productId,
        batch_id: batchId,
        counter_id: "Counter 01",
        qty_delta: -5,
        reference_type: "INVOICE",
        reference_id: invoiceNumC1,
        created_at: Date.now() + 10,
      },
    ];

    // Counter 02 sells 7 units
    const c2Events = [
      {
        id: "tx_c2_001",
        product_id: productId,
        batch_id: batchId,
        counter_id: "Counter 02",
        qty_delta: -7,
        reference_type: "INVOICE",
        reference_id: invoiceNumC2,
        created_at: Date.now() + 20,
      },
    ];

    // Counter 03 sells 4 units
    const c3Events = [
      {
        id: "tx_c3_001",
        product_id: productId,
        batch_id: batchId,
        counter_id: "Counter 03",
        qty_delta: -4,
        reference_type: "INVOICE",
        reference_id: invoiceNumC3,
        created_at: Date.now() + 30,
      },
    ];

    // 4. Counters come back ONLINE and sync their ledger deltas in arbitrary order
    await multiCounterStockService.syncMergeCounterStockDeltas(c2Events); // C2 syncs first
    await multiCounterStockService.syncMergeCounterStockDeltas(c1Events); // C1 syncs second
    await multiCounterStockService.syncMergeCounterStockDeltas(c3Events); // C3 syncs third

    // 5. Verify commutative reconciliation
    // 20 - 5 - 7 - 4 = 4 remaining
    const reconciled = await multiCounterStockService.computeBatchReconciledStock(batchId, initialOpeningStock);

    expect(reconciled.opening_qty).toBe(20);
    expect(reconciled.total_deltas).toBe(-16);
    expect(reconciled.reconciled_stock).toBe(4);
    expect(reconciled.is_negative).toBe(false);
    expect(reconciled.deficit_qty).toBe(0);

    // Counter-wise audit trail breakdown
    expect(reconciled.counter_breakdown["Counter 01"]).toBe(-5);
    expect(reconciled.counter_breakdown["Counter 02"]).toBe(-7);
    expect(reconciled.counter_breakdown["Counter 03"]).toBe(-4);
  });

  it("handles negative stock allowance with deficit reconciliation when concurrent sales exceed batch stock", async () => {
    const batchId = "batch_negative_test";
    const productId = "prod_neg_test";
    const initialOpeningStock = 10;

    // C1 sells 6 units (-6)
    await multiCounterStockService.syncMergeCounterStockDeltas([
      {
        id: "tx_neg_c1",
        product_id: productId,
        batch_id: batchId,
        counter_id: "Counter 01",
        qty_delta: -6,
        reference_type: "INVOICE",
        reference_id: "C01-INV-1002",
        created_at: Date.now(),
      },
    ]);

    // C2 sells 8 units (-8) -> total sold = 14 (available was 10)
    await multiCounterStockService.syncMergeCounterStockDeltas([
      {
        id: "tx_neg_c2",
        product_id: productId,
        batch_id: batchId,
        counter_id: "Counter 02",
        qty_delta: -8,
        reference_type: "INVOICE",
        reference_id: "C02-INV-1002",
        created_at: Date.now() + 50,
      },
    ]);

    const result = await multiCounterStockService.computeBatchReconciledStock(batchId, initialOpeningStock);
    expect(result.reconciled_stock).toBe(-4); // 10 - 14 = -4
    expect(result.is_negative).toBe(true);
    expect(result.deficit_qty).toBe(4);
    expect(result.counter_breakdown["Counter 01"]).toBe(-6);
    expect(result.counter_breakdown["Counter 02"]).toBe(-8);
  });

  it("locks a bill being edited or cancelled on one counter from being modified concurrently on another", async () => {
    const invoiceId = "inv_test_lock_1001";

    // Counter 01 acquires edit lock
    const lock1 = await documentLockService.acquireLock(
      invoiceId,
      "invoice",
      "cntr_01",
      "usr_cashier_01",
      "Ananya Nair",
      300
    );
    expect(lock1.acquired).toBe(true);

    // Counter 02 attempts to edit or cancel the same bill concurrently -> blocked!
    const lock2 = await documentLockService.acquireLock(
      invoiceId,
      "invoice",
      "cntr_02",
      "usr_cashier_02",
      "Rahul Verma",
      300
    );
    expect(lock2.acquired).toBe(false);
    expect(lock2.lockedBy?.counterId).toBe("cntr_01");
    expect(lock2.lockedBy?.userName).toBe("Ananya Nair");

    // Counter 01 finishes and releases lock
    const released = await documentLockService.releaseLock(invoiceId, "cntr_01");
    expect(released).toBe(true);

    // Now Counter 02 can acquire lock
    const lock3 = await documentLockService.acquireLock(
      invoiceId,
      "invoice",
      "cntr_02",
      "usr_cashier_02",
      "Rahul Verma",
      300
    );
    expect(lock3.acquired).toBe(true);
  });

  it("handles race conditions when recalling the same held bill on two counters", async () => {
    // The hold is a server record and the claim is one guarded update, so a
    // counter that races in after the winner is told plainly and gets no cart.
    let status = "held";
    let holder = "";

    const fetchFn = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const claimed = status !== "held";
      if (!claimed) {
        status = "claimed";
        holder = "C01";
      }

      return new Response(
        JSON.stringify(
          claimed
            ? { success: false, message: `This bill has already been claimed by counter ${holder}.` }
            : {
                success: true,
                held_bill: {
                  id: "hold_1",
                  status: "claimed",
                  claimed_by_counter_id: holder,
                  customer_name: "Walk-in Customer",
                  items_count: 1,
                  grand_total: 70,
                  cart_payload: { lines: [] },
                },
              }
        ),
        { status: claimed ? 409 : 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const identity = { headers: { "X-Device-Token": "device-multi-counter" } };
    const first = await claimHeldBill("hold_1", { fetchFn, identity });
    expect(first).toMatchObject({ status: "claimed", claimed_by_counter_id: "C01" });

    await expect(claimHeldBill("hold_1", { fetchFn, identity })).rejects.toMatchObject({
      status: 409,
    });
  });

  /**
   * T3.2: a till stands in one counter's drawer — the one its device token names —
   * and the store-wide consolidation is arithmetic the server does over the shifts
   * it holds (see `StoreDayCloseService` and the backend shift suite). What is
   * proved here is that the till neither picks a counter nor keeps its own numbers.
   */
  it("opens, moves and closes only the drawer its own token names", async () => {
    const calls: Array<{ url: string; body: any }> = [];
    let shift: Record<string, unknown> | null = null;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        const body = init?.body ? JSON.parse(init.body) : null;
        calls.push({ url: String(url), body });
        const path = String(url).replace(/^https?:\/\/[^/]+/, "");

        const answer = (payload: unknown, status = 200) =>
          new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });

        if (path === "/api/counter/shift/open") {
          shift = {
            id: 11,
            store_id: 4,
            counter_id: 7,
            status: "open",
            opening_float: Number(body.opening_float),
            cash_in: 0,
            cash_sales: 0,
            digital_sales: 0,
            cash_refunds: 0,
            cash_drops: 0,
            expected_cash: null,
            opened_at: "2026-10-10T09:00:00+05:30",
          };
          return answer({ success: true, already_open: false, shift });
        }
        if (path === "/api/counter/shift/movement") {
          shift = { ...shift!, cash_in: Number(shift!.cash_in) + Number(body.amount) };
          return answer({ success: true, shift, expected_cash: 2500 });
        }
        if (path === "/api/counter/shift/close") {
          const settled = { ...shift!, status: "closed", expected_cash: 2500, closing_cash_actual: Number(body.closing_cash_actual) };
          return answer({ success: true, shift: settled, expected_cash: 2500, variance: Number(body.closing_cash_actual) - 2500 });
        }
        throw new Error(`Unfaked till shift call: ${path}`);
      })
    );

    await cashShiftService.openShift("1234", 2000, "Morning Shift");
    await cashShiftService.recordCashMovement("1234", "cash_in", 500, "Cash Float top-up");
    const closed = await cashShiftService.closeShift("1234", 2460, "Handover");

    expect(closed.variance).toBe(-40);
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.url).toContain("/api/counter/shift/");
      // No counter, store or user is named by the till: the token already said.
      expect(call.body).not.toHaveProperty("counter_id");
      expect(call.body).not.toHaveProperty("counter_name");
      expect(call.body).not.toHaveProperty("user_id");
    }
    // And nothing was kept on the device to reconcile later.
    expect(await sqliteStorage.findAll("cash_shifts")).toHaveLength(0);
    expect(await sqliteStorage.findAll("store_day_closes")).toHaveLength(0);
    vi.unstubAllGlobals();
  });
});
