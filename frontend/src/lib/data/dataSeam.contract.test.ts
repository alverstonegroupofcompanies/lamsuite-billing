import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { APP_VERSION } from "../../config/version";
import { documentKinds, fetchWriteStatus, saveDocument } from "./serverDocuments";
import { saveProduct } from "./serverMasters";
import { searchParties, searchProducts, searchSalespeople } from "./serverSearch";
import { discardDraft, DraftVersionConflict, listDrafts, saveDraft } from "./serverDrafts";
import { probeServer } from "./serverHealth";
import { ServerRefusal, TransportError } from "./transport";
import type { Command, DocumentKind } from "./types";

/**
 * T3.1 — the seam's contract, and the boundary that makes it a seam: screens
 * do not talk to the network themselves.
 */

const identity = { headers: { "X-Device-Token": "device-test-token" } };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function walk(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, files);
    else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) files.push(path);
  }
  return files;
}

describe("data seam contract", () => {
  it("routes every document kind to its live door with the action's key", async () => {
    const cases: Array<{ kind: DocumentKind; payload: Record<string, unknown>; path: string; method?: string }> = [
      { kind: "invoice.create", payload: { items: [] }, path: "/api/invoices" },
      { kind: "invoice.revise", payload: { id: 44, items: [] }, path: "/api/invoices/44", method: "PUT" },
      { kind: "invoice.cancel", payload: { id: 44, reason: "customer" }, path: "/api/invoices/44/cancel" },
      { kind: "return.sales", payload: {}, path: "/api/returns/sales" },
      { kind: "return.purchase", payload: {}, path: "/api/returns/purchase" },
      { kind: "return.cancel", payload: { id: 66, reason: "wrong batch" }, path: "/api/returns/purchase/66/cancel" },
      { kind: "purchase.create", payload: {}, path: "/api/purchases" },
      { kind: "purchase.revise", payload: { id: 55, items: [] }, path: "/api/purchases/55", method: "PUT" },
      { kind: "purchase.cancel", payload: { id: 55, reason: "wrong supplier" }, path: "/api/purchases/55/cancel" },
      { kind: "payment.customer", payload: {}, path: "/api/payments/customer" },
      { kind: "payment.supplier", payload: {}, path: "/api/payments/supplier" },
      { kind: "adjustment.create", payload: {}, path: "/api/stock/adjustments" },
      { kind: "transfer.dispatch", payload: {}, path: "/api/stock/transfers" },
      { kind: "transfer.receive", payload: { transfer_id: 9 }, path: "/api/stock/transfers/9/receive" },
      { kind: "transfer.cancel", payload: { id: 9, reason: "wrong branch" }, path: "/api/stock/transfers/9/cancel" },
      { kind: "quotation.create", payload: { items: [] }, path: "/api/quotations" },
      { kind: "quotation.update", payload: { id: 12, items: [] }, path: "/api/quotations/12", method: "PUT" },
      { kind: "quotation.convert", payload: { id: 12 }, path: "/api/quotations/12/convert" },
      { kind: "customer_debit_note.create", payload: { lines: [] }, path: "/api/customer-debit-notes" },
      { kind: "customer_debit_note.update", payload: { id: 31 }, path: "/api/customer-debit-notes/31", method: "PUT" },
      { kind: "expense.create", payload: { amount: 50 }, path: "/api/expenses" },
      { kind: "purchase_order.create", payload: { items: [] }, path: "/api/purchase-orders" },
    ];

    expect([...documentKinds].sort()).toEqual(cases.map((c) => c.kind).sort());

    for (const testCase of cases) {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(jsonResponse({ success: true, document: { id: 1, number: "DOC/1" } }, 201));
      const command: Command = { key: `key-${testCase.kind}`, kind: testCase.kind, payload: testCase.payload };

      const doc = await saveDocument(command, { fetchFn: fetchMock, identity });

      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url)).toContain(testCase.path);
      expect(init.method).toBe(testCase.method ?? "POST");
      expect(init.headers["X-Idempotency-Key"]).toBe(command.key);
      expect(init.headers["X-App-Version"]).toBe(APP_VERSION);
      expect(init.headers["X-Device-Token"]).toBe("device-test-token");
      expect(JSON.parse(init.body)).toEqual(testCase.payload);
      expect(doc).toMatchObject({ kind: testCase.kind, number: "DOC/1" });
    }
  });

  it("reads the saved document out of the server's own reply, not the request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ success: true, invoice: { id: 77, invoice_number: "INV/2026-27/0077" } }, 201),
    );

    const doc = await saveDocument(
      { key: "k-77", kind: "invoice.create", payload: { invoice_number: "CLIENT-1" } },
      { fetchFn: fetchMock, identity },
    );

    expect(doc).toMatchObject({ id: 77, number: "INV/2026-27/0077" });
  });

  it("marks a billing gate refusal as something an operator cannot fix by retyping", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ success: false, error: "STORE_DISABLED", message: "This store is switched off." }, 403),
    );

    const attempt = saveDocument(
      { key: "k-off", kind: "invoice.create", payload: { items: [] } },
      { fetchFn: fetchMock, identity },
    );

    await expect(attempt).rejects.toBeInstanceOf(ServerRefusal);
    await expect(attempt).rejects.toMatchObject({
      code: "STORE_DISABLED",
      status: 403,
      billingBlocked: true,
    });
  });

  it("calls an unreachable server a transport failure, not a refusal", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));

    await expect(
      saveDocument(
        { key: "k-net", kind: "invoice.create", payload: { items: [] } },
        { fetchFn: fetchMock, identity },
      ),
    ).rejects.toBeInstanceOf(TransportError);
  });

  it("asks what became of a write and returns the document pointer", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        status: "saved",
        document: { kind: "invoice.create", id: 501, number: "INV/2026-27/0501", invoice_number: "INV/2026-27/0501" },
      }),
    );

    const resolution = await fetchWriteStatus("k-501", { fetchFn: fetchMock, identity });

    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/writes/k-501");
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");
    expect(resolution.status).toBe("saved");
    expect(resolution.document).toMatchObject({ id: 501, number: "INV/2026-27/0501" });
  });

  it("sends master writes to the server and returns its id", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { id: 31, name: "Paracetamol" } }, 201));

    const reply = await saveProduct({ name: "Paracetamol", mrp: 10 }, { fetchFn: fetchMock, identity });

    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/products");
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
    expect(reply).toMatchObject({ id: 31 });
  });

  it("reads products, parties and salespeople from the server", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ success: true, products: [{ id: 1, name: "Paracetamol", barcode: "890" }], took_ms: 4 }))
      .mockResolvedValueOnce(jsonResponse({ success: true, parties: [{ id: 2, name: "Ravi", phone: "9876543210" }], took_ms: 3 }))
      .mockResolvedValueOnce(jsonResponse({ success: true, salespeople: [{ id: 3, name: "Asha", code: "SP1" }], took_ms: 2 }));

    const products = await searchProducts("para", { fetchFn: fetchMock, identity });
    const parties = await searchParties("ravi", { fetchFn: fetchMock, identity });
    const people = await searchSalespeople("as", { fetchFn: fetchMock, identity });

    expect(products[0]).toMatchObject({ type: "product", id: 1, label: "Paracetamol", subtitle: "890" });
    expect(parties[0]).toMatchObject({ type: "party", id: 2, label: "Ravi", subtitle: "9876543210" });
    expect(people[0]).toMatchObject({ type: "salesperson", id: 3, label: "Asha", subtitle: "SP1" });

    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/till/masters/products?q=para");
    expect(String(fetchMock.mock.calls[1][0])).toContain("/api/till/masters/parties?q=ravi");
    expect(String(fetchMock.mock.calls[2][0])).toContain("/api/till/masters/salespeople?q=as");
  });

  it("writes the cart into the server draft and reports a stale autosave as a conflict", async () => {
    const created = vi.fn().mockResolvedValue(
      jsonResponse(
        {
          success: true,
          draft: {
            id: "draft-1",
            kind: "sales_invoice",
            cart_payload: { lines: [] },
            version: 1,
            status: "open",
          },
        },
        201,
      ),
    );

    const saved = await saveDraft(
      "draft-1",
      { cartPayload: { lines: [] }, itemsCount: 0, grandTotal: 0 },
      { fetchFn: created, identity },
    );

    expect(saved).toMatchObject({ id: "draft-1", version: 1, status: "open" });
    const savedBody = JSON.parse(created.mock.calls[0][1].body);
    expect(savedBody.cart_payload).toEqual({ lines: [] });
    expect(savedBody).not.toHaveProperty("version");

    const stale = vi.fn().mockResolvedValue(
      jsonResponse(
        {
          success: false,
          code: "DRAFT_VERSION_STALE",
          draft: { id: "draft-1", cart_payload: { lines: [{ qty: 4 }] }, version: 2 },
        },
        409,
      ),
    );

    const conflict = saveDraft(
      "draft-1",
      { cartPayload: { lines: [{ qty: 9 }] }, version: 1 },
      { fetchFn: stale, identity },
    );

    await expect(conflict).rejects.toBeInstanceOf(DraftVersionConflict);
    await expect(conflict).rejects.toMatchObject({
      code: "DRAFT_VERSION_STALE",
      current: { version: 2, cartPayload: { lines: [{ qty: 4 }] } },
    });
  });

  it("gives an autosave and a discard a command id, and replays one it was told", async () => {
    const put = vi.fn().mockResolvedValue(
      jsonResponse({ success: true, draft: { id: "draft-1", cart_payload: { lines: [] }, version: 1 } }, 201),
    );
    await saveDraft("draft-1", { cartPayload: { lines: [] } }, { fetchFn: put, identity });
    const firstKey = (put.mock.calls[0][1].headers as Record<string, string>)["X-Idempotency-Key"];
    expect(firstKey).toBeTruthy();

    // A key the autosave already holds — because the same cart is being retried —
    // is sent again unchanged, so the store answers instead of acting twice.
    const retry = vi.fn().mockResolvedValue(
      jsonResponse({ success: true, draft: { id: "draft-1", cart_payload: { lines: [] }, version: 1 }, is_idempotent_replay: true }),
    );
    await saveDraft("draft-1", { cartPayload: { lines: [] } }, { fetchFn: retry, identity, key: firstKey });
    expect((retry.mock.calls[0][1].headers as Record<string, string>)["X-Idempotency-Key"]).toBe(firstKey);

    const dropped = vi.fn().mockResolvedValue(jsonResponse({ success: true }));
    await discardDraft("draft-1", { fetchFn: dropped, identity });
    expect((dropped.mock.calls[0][1].headers as Record<string, string>)["X-Idempotency-Key"]).toBeTruthy();
  });

  it("lists the counter's open drafts from the server", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        success: true,
        drafts: [{ id: "draft-1", cart_payload: { lines: [] }, version: 3, status: "open" }],
      }),
    );

    const drafts = await listDrafts({ fetchFn: fetchMock, identity });

    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/drafts");
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ id: "draft-1", version: 3 });
  });

  it("measures the link and calls a slow answer slow, not offline", async () => {
    let t = 1000;
    const slowFetch = vi.fn(async () => {
      t += 1800;
      return jsonResponse({ success: true, version: 4 });
    });

    const slow = await probeServer({ fetchFn: slowFetch, identity, now: () => t, slowAfterMs: 1500 });
    expect(slow.state).toBe("slow");
    expect(slow.latencyMs).toBe(1800);

    const deadFetch = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const offline = await probeServer({ fetchFn: deadFetch, identity });
    expect(offline.state).toBe("offline");
    expect(offline.latencyMs).toBeNull();
  });

  it("keeps the network out of screens", () => {
    const roots = ["src/pages", "src/components"].map((root) => join(process.cwd(), root));
    const offenders: string[] = [];

    for (const root of roots) {
      for (const file of walk(root)) {
        const source = readFileSync(file, "utf8");
        if (/\bfetch\s*\(/.test(source) || /XMLHttpRequest/.test(source) || /from\s+["']axios["']/.test(source)) {
          offenders.push(file.replace(`${process.cwd()}/`, ""));
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
