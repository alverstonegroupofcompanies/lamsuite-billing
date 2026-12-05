import { describe, it, expect, beforeEach, vi } from "vitest";
import { sqliteStorage } from "../db/sqliteStorage";
import { onlineTransactionService, type OnlineInvoicePayload } from "./onlineTransactionService";
import { counterSequenceService } from "../auth/counterSequenceService";
import { distributedHeldBillService } from "../billing/distributedHeldBillService";
import { documentLockService } from "../billing/documentLockService";

describe("LamSuite Billing Online-First Architecture & Resilient Offline Fallback", () => {
  beforeEach(async () => {
    (sqliteStorage as any).reset?.();
    await sqliteStorage.clearTable("sync_queue");
    await sqliteStorage.clearTable("offline_durable_queue");
    await sqliteStorage.clearTable("invoices");
    await sqliteStorage.clearTable("invoice_items");
    await sqliteStorage.clearTable("stock_transactions");
    await sqliteStorage.clearTable("distributed_held_bills");
    await sqliteStorage.clearTable("document_locks");

    onlineTransactionService.setBaseUrl("http://localhost:8000");
    (onlineTransactionService as any).connectionState = "online";

    // Seed master product and batch in local cache
    await sqliteStorage.insertRecord("products", "prod_pcm", {
      id: "prod_pcm",
      name: "Paracetamol 500mg",
      current_stock: 10,
      units_per_pack: 1,
      mrp: 20,
      sel_rate: 18,
    });

    await sqliteStorage.insertRecord("product_batches", "batch_pcm_01", {
      id: "batch_pcm_01",
      product_id: "prod_pcm",
      batch_no: "PCM-2026",
      expiry_date: "2027-12-31",
      stock_qty: 10,
      mrp: 20,
      selling_rate: 18,
    });
  });

  it("1. Normal Online Mode: Server confirms save and updates local SQLite cache", async () => {
    // Mock server 201 response
    const mockServerInvoice = {
      id: 991,
      invoice_number: "C01-INV-1001",
      subtotal: 36,
      tax_total: 4.32,
      round_off: -0.32,
      grand_total: 40,
      payment_mode: "Cash",
      external_id: "tx_test_online_1",
    };

    const mockFetch = vi.fn().mockImplementation((url: string, opts: any) => {
      if (url.includes("/api/invoices")) {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: () =>
            Promise.resolve({
              success: true,
              invoice: mockServerInvoice,
              affected_batches: [
                {
                  product_id: "prod_pcm",
                  batch_id: "batch_pcm_01",
                  batch_no: "PCM-2026",
                  remaining_stock: 8,
                },
              ],
            }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ status: "ok" }) });
    });
    vi.stubGlobal("fetch", mockFetch);

    const payload: OnlineInvoicePayload = {
      external_id: "tx_test_online_1",
      counter_code: "C01",
      customer_name: "Walk-in Customer",
      payment_mode: "Cash",
      items: [
        {
          product_id: "prod_pcm",
          batch_id: "batch_pcm_01",
          batch_no: "PCM-2026",
          qty: 2,
          unit_price: 18,
        },
      ],
    };

    const res = await onlineTransactionService.submitAuthoritativeInvoice(payload);
    expect(res.success).toBe(true);
    expect(res.isOnline).toBe(true);
    expect(res.invoice.invoice_number).toBe("C01-INV-1001");

    // Local SQLite cache must be updated with the authoritative server record — as one row, keyed
    // by the id the server gave the bill, with the till's own idempotency key kept on it.
    const cachedInv = await sqliteStorage.findById("invoices", "991");
    expect(cachedInv).not.toBeNull();
    expect((cachedInv as any).server_id).toBe(991);
    expect((cachedInv as any).external_id).toBe("tx_test_online_1");
    const cachedRows = await sqliteStorage.findAll<any>("invoices");
    expect(cachedRows.filter((r) => r.invoice_number === "C01-INV-1001").length).toBe(1);

    // Remaining stock in local cache updated to 8
    const cachedBatch = await sqliteStorage.findById<any>("product_batches", "batch_pcm_01");
    expect(cachedBatch?.stock_qty).toBe(8);
  });

  it("2. Internet drops mid-bill: no bill is filed and nothing waits on this till (ONL-001)", async () => {
    // Mock network failure on fetch
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("Failed to fetch: Connection reset by peer"))
    );

    // A block the server leased earlier is still sitting on this counter.
    const fy = counterSequenceService.getCurrentFinancialYear();
    await sqliteStorage.insertRecord("counter_sequences", `C01_invoice_${fy}`, {
      id: `C01_invoice_${fy}`,
      counter_id: "C01",
      doc_type: "invoice",
      financial_year: fy,
      prefix: "C01-INV",
      range_start: 1001,
      range_end: 1050,
      next_number: 1001,
    });

    const payload: OnlineInvoicePayload = {
      external_id: "tx_mid_bill_drop",
      counter_code: "C01",
      customer_name: "Emergency Offline Customer",
      payment_mode: "Cash",
      items: [
        {
          product_id: "prod_pcm",
          batch_id: "batch_pcm_01",
          qty: 1,
          unit_price: 18,
        },
      ],
    };

    const res = await onlineTransactionService.submitAuthoritativeInvoice(payload);
    expect(res.success).toBe(false);
    expect(res.isOnline).toBe(false);
    expect(res.invoice).toBeNull();
    expect(res.error).toMatch(/no connection/i);

    // The refusal is empty-handed: no write-ahead row, no draft invoice, no queued item, and the
    // numbers the server leased stay unspent until the server itself issues a bill.
    expect(await sqliteStorage.findById("offline_durable_queue", "tx_mid_bill_drop")).toBeNull();
    expect(await sqliteStorage.findAll("invoices")).toHaveLength(0);
    expect(await sqliteStorage.findAll("invoice_items")).toHaveLength(0);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
    const seq = await sqliteStorage.findById<any>("counter_sequences", `C01_invoice_${fy}`);
    expect(seq?.next_number).toBe(1001);

    // Stock only moves when the server says it moved.
    const cachedBatch = await sqliteStorage.findById<any>("product_batches", "batch_pcm_01");
    expect(cachedBatch?.stock_qty).toBe(10);
  });

  it("3. Five attempts while the link is down file five nothing, then the server's own number lands", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline")));

    const send = (i: number) =>
      onlineTransactionService.submitAuthoritativeInvoice({
        external_id: `tx_day_offline_${i}`,
        counter_code: "C01",
        customer_name: `Offline Customer ${i}`,
        items: [{ product_id: "prod_pcm", batch_id: "batch_pcm_01", qty: 1, unit_price: 18 }],
      });

    for (let i = 1; i <= 5; i++) {
      const res = await send(i);
      expect(res.success).toBe(false);
      expect(res.invoice).toBeNull();
    }

    expect(await sqliteStorage.findAll("invoices")).toHaveLength(0);
    expect(await sqliteStorage.findAll("offline_durable_queue")).toHaveLength(0);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);

    // The link returns. The next bill is the first document of the day, numbered by the server.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 201,
        json: () =>
          Promise.resolve({
            success: true,
            invoice: {
              id: 1201,
              invoice_number: "C01-INV-4241",
              external_id: "tx_day_offline_6",
              subtotal: 18,
              tax_total: 0,
              grand_total: 18,
              payment_mode: "Cash",
            },
            affected_batches: [{ product_id: "prod_pcm", batch_id: "batch_pcm_01", batch_no: "PCM-2026", remaining_stock: 9 }],
          }),
      })
    );
    (onlineTransactionService as any).connectionState = "online";

    const back = await onlineTransactionService.submitAuthoritativeInvoice({
      external_id: "tx_day_offline_6",
      counter_code: "C01",
      customer_name: "Customer After Reconnect",
      items: [{ product_id: "prod_pcm", batch_id: "batch_pcm_01", qty: 1, unit_price: 18 }],
    });

    expect(back.success).toBe(true);
    expect((back.invoice as any).invoice_number).toBe("C01-INV-4241");
    expect(await sqliteStorage.findAll("invoices")).toHaveLength(1);
  });

  it("4. Nothing on this till is allowed off the link (ONL-001)", async () => {
    (onlineTransactionService as any).connectionState = "offline";
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline")));

    const res = await onlineTransactionService.submitAuthoritativeInvoice({
      external_id: "tx_guard_gone",
      counter_code: "C01",
      customer_name: "Walk-in Customer",
      items: [{ product_id: "prod_pcm", batch_id: "batch_pcm_01", qty: 1, unit_price: 18 }],
    });

    // There is no per-operation offline allowance left to consult: the server is
    // the gate, and with no server the bill is refused on the screen.
    expect(res.success).toBe(false);
    expect(res.isOnline).toBe(false);
    expect(res.error).toMatch(/no connection/i);
    expect(await sqliteStorage.findAll("invoices")).toHaveLength(0);
  });

  it("5. Live cross-counter document locking", async () => {
    // Counter 1 locks invoice 501 on server
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ success: true, message: "Locked" }),
      })
    );

    const lock1 = await documentLockService.acquireLock("501", "invoice", "C01", "u1", "Cashier Alice");
    expect(lock1.acquired).toBe(true);

    // Counter 2 attempts to lock the same invoice: server returns 423
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 423,
        json: () =>
          Promise.resolve({
            success: false,
            message: "Invoice is currently being edited on Counter C01.",
            locked_by_counter_id: "C01",
          }),
      })
    );

    const lock2 = await documentLockService.acquireLock("501", "invoice", "C02", "u2", "Cashier Bob");
    expect(lock2.acquired).toBe(false);
    expect(lock2.message?.toLowerCase()).toContain("counter c01");
  });

  it("6. Billing screen response time under slow connection: sub-300ms local cache render", async () => {
    // Simulate slow network (900ms delay)
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }), 900))
      )
    );

    const start = performance.now();

    // Query product & batch from local SQLite cache
    const prod = await sqliteStorage.findById("products", "prod_pcm");
    const batch = await sqliteStorage.findById("product_batches", "batch_pcm_01");

    const duration = performance.now() - start;

    expect(prod).not.toBeNull();
    expect(batch).not.toBeNull();
    // Cache read must complete in under 50ms (well within the 300ms SLA)
    expect(duration).toBeLessThan(50);
  });

  it("7. What the till keeps of a paid bill is the server's own tender maths (PAY-02)", async () => {
    // ₹500 handed over for a ₹210 bill. The settled amounts are the server's answer; the till only
    // mirrors them, so the register and the drawer read one set of numbers.
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline")));

    const res = await onlineTransactionService.submitAuthoritativeInvoice({
      external_id: "tx_change_offline",
      counter_code: "C01",
      customer_name: "Walk-in Customer",
      payment_mode: "Cash",
      payments: [{ mode: "Cash", amount: 500 }],
      items: [
        {
          product_id: "prod_pcm",
          batch_id: "batch_pcm_01",
          qty: 1,
          unit_price: 210,
        },
      ],
    });

    expect(res.success).toBe(false);
    expect(res.invoice).toBeNull();
    expect(await sqliteStorage.findAll("invoices")).toHaveLength(0);
    expect(await sqliteStorage.findAll("invoice_payments")).toHaveLength(0);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 201,
        json: () =>
          Promise.resolve({
            success: true,
            invoice: {
              id: 991,
              invoice_number: "C01-INV-1001",
              external_id: "tx_change_offline",
              payment_mode: "Cash",
              subtotal: 210,
              tax_total: 0,
              grand_total: 210,
              paid_amount: 210,
              payment_status: "paid",
              payments: [{ id: 4401, mode: "Cash", amount: 210, tendered_amount: 500, change_amount: 290 }],
            },
            affected_batches: [],
          }),
      })
    );
    (onlineTransactionService as any).connectionState = "online";

    const paid = await onlineTransactionService.submitAuthoritativeInvoice({
      external_id: "tx_change_offline_2",
      counter_code: "C01",
      customer_name: "Walk-in Customer",
      payment_mode: "Cash",
      payments: [{ mode: "Cash", amount: 500 }],
      items: [
        {
          product_id: "prod_pcm",
          batch_id: "batch_pcm_01",
          qty: 1,
          unit_price: 210,
        },
      ],
    });
    expect(paid.success).toBe(true);

    const stored = await sqliteStorage.findById<any>("invoices", "991");
    const payments = (await sqliteStorage.findAll<any>("invoice_payments")).filter(
      (row) => row.invoice_id === "991"
    );

    // The bill collected what it was worth, not the note the customer handed over.
    expect(stored?.grand_total).toBe(210);
    expect(stored?.paid_amount).toBe(210);
    expect(stored?.payment_status).toBe("paid");
    expect(payments).toHaveLength(1);
    expect(payments[0].amount).toBe(210);
    expect(payments[0].tendered_amount).toBe(500);
    expect(payments[0].change_amount).toBe(290);
  });
});
