import { beforeEach, describe, expect, it, vi } from "vitest";
import { sqliteStorage } from "../db/sqliteStorage";
import { onlineTransactionService, type OnlineInvoicePayload } from "./onlineTransactionService";

/**
 * GAP-02 / PHR-006 — what the till does with a pharmacist's PIN.
 *
 * The credential belongs to the moment of the save: it goes to the server once,
 * and nothing the till keeps on disk may hold it. An online-only till never
 * files a bill without that answer, so there is no held document to check.
 */

const PIN = "582913";

const payload = (overrides: Partial<OnlineInvoicePayload> = {}): OnlineInvoicePayload => ({
  external_id: "ext_phx_1",
  idempotency_key: "ext_phx_1",
  counter_code: "C01",
  customer_name: "Walk-in Customer",
  payment_mode: "Cash",
  pharmacist_id: "11",
  pharmacist_pin: PIN,
  items: [{ product_id: "prod_alp", batch_id: "batch_alp", batch_no: "BCH-ALP", qty: 1, unit_price: 100 }],
  ...overrides,
});

async function queuedDocuments(): Promise<string> {
  const wal = await sqliteStorage.findAll<any>("offline_durable_queue");
  const queue = await sqliteStorage.findAll<any>("sync_queue");
  const invoices = await sqliteStorage.findAll<any>("invoices");

  return JSON.stringify({ wal, queue, invoices });
}

describe("onlineTransactionService pharmacist credential", () => {
  beforeEach(async () => {
    (sqliteStorage as any).reset?.();
    for (const table of ["sync_queue", "offline_durable_queue", "invoices", "invoice_items", "stock_transactions"]) {
      await sqliteStorage.clearTable(table);
    }

    onlineTransactionService.setBaseUrl("http://localhost:8000");
    (onlineTransactionService as any).connectionState = "online";

    await sqliteStorage.insertRecord("products", "prod_alp", {
      id: "prod_alp",
      name: "Alprazolam 0.25 Strip",
      schedule_code: "H1",
      current_stock: 10,
      units_per_pack: 1,
      mrp: 200,
      sel_rate: 100,
    });
    await sqliteStorage.insertRecord("product_batches", "batch_alp", {
      id: "batch_alp",
      product_id: "prod_alp",
      batch_no: "BCH-ALP",
      expiry_date: "2028-12-31",
      stock_qty: 10,
      mrp: 200,
      selling_rate: 100,
    });
  });

  it("sends the PIN once, to the server, on the live save", async () => {
    const seen: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string, opts: any) => {
        seen.push({ url, body: JSON.parse(opts.body) });
        return Promise.resolve({
          ok: true,
          status: 201,
          json: () =>
            Promise.resolve({
              success: true,
              invoice: { id: 901, invoice_number: "C01-INV-1001", external_id: "ext_phx_1", grand_total: 100 },
            }),
        });
      })
    );

    const res = await onlineTransactionService.submitAuthoritativeInvoice(payload());

    expect(res.success).toBe(true);
    const sent = seen.find((call) => call.url.includes("/api/invoices"))?.body;
    expect(sent?.pharmacist_id).toBe("11");
    expect(sent?.pharmacist_pin).toBe(PIN);
  });

  it("keeps the structured refusal so the till can ask a pharmacist", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 422,
        json: () =>
          Promise.resolve({
            code: "PHARMACIST_CONFIRMATION_REQUIRED",
            message: "A restricted drug is on this bill.",
            rule: "PHR-004",
            line: 1,
            field: "pharmacist_id",
            fix: "Ask the pharmacist on duty to enter their PIN.",
            actions: ["pos.pharmacist_confirmation"],
            restricted_items: [
              { line: 1, product_id: 41, product_name: "Alprazolam 0.25 Strip", batch_no: "BCH-ALP", schedule_code: "H1", qty: 1 },
            ],
          }),
      })
    );

    const res = await onlineTransactionService.submitAuthoritativeInvoice(payload());

    expect(res.success).toBe(false);
    expect(res.businessRule?.code).toBe("PHARMACIST_CONFIRMATION_REQUIRED");
    expect(res.businessRule?.restricted_items?.[0]?.product_name).toBe("Alprazolam 0.25 Strip");
    // A refused bill is not queued twice: nothing was written while it waited.
    expect(await queuedDocuments()).not.toContain("ext_phx_1");
  });

  it("refuses an offline bill outright, so no pharmacist credential is written anywhere", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline")));

    const res = await onlineTransactionService.submitAuthoritativeInvoice(payload());

    expect(res.success).toBe(false);
    expect(res.invoice).toBeNull();

    // PHR-006 still holds, and now trivially: the PIN only ever rides on a live save. An unbilled
    // cart leaves no document behind for a credential — or a pharmacist name — to be stored in.
    const stored = await queuedDocuments();
    expect(stored).not.toContain(PIN);
    expect(stored).not.toContain("ext_phx_1");
    expect(await sqliteStorage.findAll("invoices")).toHaveLength(0);
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
    expect(await sqliteStorage.findAll("offline_durable_queue")).toHaveLength(0);
  });
});
