import { describe, it, expect, beforeEach, vi } from "vitest";
import { sqliteStorage } from "../db/sqliteStorage";
import { onlineTransactionService, type OnlineInvoicePayload } from "./onlineTransactionService";
import { counterSequenceService } from "../auth/counterSequenceService";

function leaseBlock(next: number, end: number): string {
  const fy = counterSequenceService.getCurrentFinancialYear();
  return `C01_invoice_${fy}`;
}

describe("Server-first online write (SYNC-106 / T4.9)", () => {
  beforeEach(async () => {
    (sqliteStorage as any).reset?.();
    await sqliteStorage.clearTable("sync_queue");
    await sqliteStorage.clearTable("offline_durable_queue");
    await sqliteStorage.clearTable("invoices");
    await sqliteStorage.clearTable("invoice_items");
    await sqliteStorage.clearTable("stock_transactions");
    await sqliteStorage.clearTable("counter_sequences");

    onlineTransactionService.setBaseUrl("http://localhost:8000");
    (onlineTransactionService as any).connectionState = "online";

    await sqliteStorage.insertRecord("products", "prod_sfw", {
      id: "prod_sfw",
      name: "Server-first Syrup",
      current_stock: 10,
      units_per_pack: 1,
      mrp: 20,
      sel_rate: 18,
    });
    await sqliteStorage.insertRecord("product_batches", "batch_sfw", {
      id: "batch_sfw",
      product_id: "prod_sfw",
      batch_no: "SFW-1",
      expiry_date: "2027-12-31",
      stock_qty: 10,
      mrp: 20,
      selling_rate: 18,
    });

    const fy = counterSequenceService.getCurrentFinancialYear();
    await sqliteStorage.insertRecord("counter_sequences", leaseBlock(1001, 1050), {
      id: `C01_invoice_${fy}`,
      counter_id: "C01",
      doc_type: "invoice",
      financial_year: fy,
      prefix: "C01-INV",
      range_start: 1001,
      range_end: 1050,
      next_number: 1001,
    });
  });

  const payload = (externalId: string): OnlineInvoicePayload => ({
    external_id: externalId,
    counter_code: "C01",
    customer_name: "Walk-in Customer",
    payment_mode: "Cash",
    items: [{ product_id: "prod_sfw", batch_id: "batch_sfw", qty: 1, unit_price: 18 }],
  });

  it("a timeout files nothing and holds no copy on this till", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Object.assign(new Error("aborted"), { name: "AbortError" })));

    const first = await onlineTransactionService.submitAuthoritativeInvoice(payload("tx_sfw_1"));
    expect(first.success).toBe(false);
    expect(first.isOnline).toBe(false);
    expect(first.invoice).toBeNull();

    const second = await onlineTransactionService.submitAuthoritativeInvoice(payload("tx_sfw_1"));
    expect(second.success).toBe(false);

    // No bill, no queue row, no spent number and untouched stock: there is nothing for a later
    // reconnect to reconcile, because the till never filed anything.
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
    expect(await sqliteStorage.findAll("offline_durable_queue")).toHaveLength(0);
    expect(await sqliteStorage.findAll("invoices")).toHaveLength(0);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    const seq = await sqliteStorage.findById<any>("counter_sequences", leaseBlock(1001, 1050));
    expect(seq?.next_number).toBe(1001);
    const batch = await sqliteStorage.findById<any>("product_batches", "batch_sfw");
    expect(batch?.stock_qty).toBe(10);
  });

  it("a confirmed reply writes the server's record and nothing waits in the queue", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 201,
        json: async () => ({
          success: true,
          invoice: {
            id: 501,
            invoice_number: "C01-INV-1001",
            subtotal: 18,
            tax_total: 0,
            round_off: 0,
            grand_total: 18,
            payment_mode: "Cash",
            external_id: "tx_sfw_confirmed",
          },
          affected_batches: [{ product_id: "prod_sfw", batch_id: "batch_sfw", batch_no: "SFW-1", remaining_stock: 9 }],
        }),
      })
    );

    const res = await onlineTransactionService.submitAuthoritativeInvoice(payload("tx_sfw_confirmed"));

    expect(res.success).toBe(true);
    expect(res.isOnline).toBe(true);
    expect(res.invoice.invoice_number).toBe("C01-INV-1001");
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
    expect(await sqliteStorage.findAll("offline_durable_queue")).toHaveLength(0);
  });
});