import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ServerRefusal } from "../data/transport";
import { purchaseDraftService } from "./purchaseDraftService";
import type { PurchaseDocumentInput } from "./purchaseService";

/**
 * T3.4 / ONL-003 — a held purchase bill is the store's record, not this machine's file.
 *
 * A draft carries no document number and is never reported; it exists so F8 on one counter and F9
 * on the same counter find the same half-typed bill after a crash, a reload or a power cut. The
 * till used to keep them in its own `purchase_drafts` table, so a counter that was replaced lost
 * every held bill and two counters in one store each held a different pile. The store's own draft
 * door (`PUT/GET/DELETE /api/drafts`, ONL-003) is the book now, and a store that will not answer
 * is a refusal the operator sees — never a silent "no drafts".
 */

const DOC: PurchaseDocumentInput = {
  purchase_number: "",
  supplier_id: "4",
  supplier_name: "Devi Pharma",
  supplier_invoice_no: "DP-900",
  purchase_date: "2026-12-06",
  lines: [
    {
      product_id: "prod_a",
      product_name: "Tablet A",
      hsn_code: "30049090",
      batch_no: "TA-1",
      expiry_date: "2030-12-31",
      pack_qty: 2,
      loose_qty: 0,
      units_per_pack: 10,
      purchase_rate: 50,
      selling_rate: 70,
      discount_type: "percent",
      discount_percent: 0,
      discount_amount: 0,
      gst_percent: 12,
    },
    {
      product_id: "prod_b",
      product_name: "Syrup B",
      hsn_code: "30049090",
      batch_no: "SB-1",
      expiry_date: "2030-12-31",
      pack_qty: 1,
      loose_qty: 0,
      units_per_pack: 1,
      purchase_rate: 100,
      selling_rate: 130,
      discount_type: "percent",
      discount_percent: 0,
      discount_amount: 0,
      gst_percent: 12,
    },
  ],
};

type Wire = Record<string, any>;

/** The store's draft door: what `DraftController` does, without a number and without a report. */
function draftStore(seed: Wire[] = []) {
  const rows = new Map(seed.map((row) => [String(row.id), { ...row }]));
  const calls: { method: string; path: string; body: Wire | null; idempotencyKey: string | null }[] = [];

  const present = (row: Wire): Wire => ({
    status: "open",
    version: 1,
    ...row,
  });
  const answer = (status: number, body: Wire) => ({
    ok: status < 400,
    status,
    json: async () => body,
  });

  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://till.test");
    const method = String(init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const headers = new Headers(init?.headers);
    calls.push({
      method,
      path: url.pathname,
      body,
      idempotencyKey: headers.get("X-Idempotency-Key"),
    });

    if (url.pathname === "/api/drafts" && method === "GET") {
      return answer(200, { success: true, drafts: [...rows.values()].map(present) });
    }

    const one = url.pathname.match(/^\/api\/drafts\/([^/]+)$/);
    if (one) {
      const id = decodeURIComponent(one[1]);

      if (method === "PUT") {
        const existing = rows.get(id);
        const row = {
          id,
          kind: body.kind ?? existing?.kind ?? "sales_invoice",
          cart_payload: body.cart_payload ?? {},
          items_count: body.items_count ?? 0,
          grand_total: body.grand_total ?? 0,
          customer_name: body.customer_name ?? null,
          updated_at: "2026-12-06T10:15:00+00:00",
          version: Number(existing?.version ?? 0) + 1,
        };
        rows.set(id, row);
        return answer(existing ? 200 : 201, { success: true, draft: present(row) });
      }

      if (method === "DELETE") {
        rows.delete(id);
        return answer(200, { success: true, message: "Draft discarded." });
      }

      if (method === "GET") {
        const row = rows.get(id);
        if (!row) return answer(404, { success: false, error: "draft_not_found" });
        return answer(200, { success: true, draft: present(row) });
      }
    }

    return answer(500, { success: false, message: `unexpected ${method} ${url.pathname}` });
  });

  return { fetch, calls, rows };
}

describe("a held purchase bill is the store's draft", () => {
  let store: ReturnType<typeof draftStore>;

  beforeEach(() => {
    store = draftStore();
    vi.stubGlobal("fetch", store.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("holds the bill on the store under the till's own draft id, drawing no number", async () => {
    const held = await purchaseDraftService.saveDraft({ document: DOC });

    expect(held.success).toBe(true);
    expect(held.draftId).toMatch(/^draft_pur_[A-Za-z0-9._:-]{1,54}$/);

    const put = store.calls.find((call) => call.method === "PUT")!;
    expect(put.path).toBe(`/api/drafts/${held.draftId}`);
    expect(put.idempotencyKey).toBeTruthy();
    expect(put.body).toMatchObject({
      kind: "purchase_bill",
      items_count: 2,
      grand_total: 1100, // 2 packs × 10 × ₹50 + 1 × ₹100, plainly
      customer_name: "Devi Pharma",
    });
    expect(put.body!.cart_payload.document.supplier_invoice_no).toBe("DP-900");
    expect(String(put.body!.cart_payload.title)).toContain("Devi Pharma");

    // The bill has no number and the till names no store (R12).
    expect(put.body!.cart_payload.document.purchase_number).toBe("");
    expect(JSON.stringify(put.body)).not.toContain("store_id");
  });

  it("reads the counter's held bills from the store, and only this counter's purchases", async () => {
    const heldDoc = { ...DOC, lines: DOC.lines.slice(0, 1) };
    store = draftStore([
      {
        id: "draft_pur_old",
        kind: "purchase_bill",
        cart_payload: { title: "Devi Pharma (1 item) - 09:00", document: heldDoc },
        items_count: 1,
        grand_total: 500,
        updated_at: "2026-12-06T09:00:00+00:00",
      },
      {
        id: "draft_pur_new",
        kind: "purchase_bill",
        cart_payload: { title: "Devi Pharma (2 items) - 10:15", document: DOC },
        items_count: 2,
        grand_total: 1100,
        updated_at: "2026-12-06T10:15:00+00:00",
      },
      {
        id: "cart-pos-1",
        kind: "sales_invoice",
        cart_payload: { lines: [] },
        items_count: 0,
        grand_total: 0,
        updated_at: "2026-12-06T10:30:00+00:00",
      },
    ]);
    vi.stubGlobal("fetch", store.fetch);

    const drafts = await purchaseDraftService.getAllDrafts();

    expect(drafts.map((draft) => draft.id)).toEqual(["draft_pur_new", "draft_pur_old"]);
    expect(drafts[0]).toMatchObject({
      title: "Devi Pharma (2 items) - 10:15",
      item_count: 2,
      total_estimate: 1100,
      supplier_name: "Devi Pharma",
      updated_at: Date.parse("2026-12-06T10:15:00+00:00"),
    });
    expect(drafts[0].payload.lines).toHaveLength(2);

    expect(store.calls.filter((call) => call.method === "GET").map((call) => call.path)).toEqual([
      "/api/drafts",
    ]);
  });

  it("opens one held bill the way the modal recalls it", async () => {
    store = draftStore([
      {
        id: "draft_pur_new",
        kind: "purchase_bill",
        cart_payload: { title: "Held bill", document: DOC },
        items_count: 2,
        grand_total: 1100,
        updated_at: "2026-12-06T10:15:00+00:00",
      },
    ]);
    vi.stubGlobal("fetch", store.fetch);

    const draft = await purchaseDraftService.getDraftById("draft_pur_new");

    expect(draft?.title).toBe("Held bill");
    expect(draft?.payload.supplier_invoice_no).toBe("DP-900");
    expect(store.calls[0]).toMatchObject({ method: "GET", path: "/api/drafts/draft_pur_new" });
  });

  it("discards the held bill on the store", async () => {
    const held = await purchaseDraftService.saveDraft({ document: DOC });

    await expect(purchaseDraftService.deleteDraft(held.draftId)).resolves.toBe(true);

    const del = store.calls.find((call) => call.method === "DELETE")!;
    expect(del.path).toBe(`/api/drafts/${held.draftId}`);
    expect(del.idempotencyKey).toBeTruthy();
    expect(store.rows.has(held.draftId)).toBe(false);
  });

  it("fails when the store will not take the hold, instead of saying it was saved", async () => {
    const silent = draftStore();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 503,
        json: async () => ({
          success: false,
          code: "STORE_READ_ONLY",
          message: "This store is read only until the licence is renewed.",
        }),
      }))
    );

    const error = await purchaseDraftService.saveDraft({ document: DOC }).catch((err) => err);

    expect(error).toBeInstanceOf(ServerRefusal);
    expect((error as ServerRefusal).message).toContain("read only until the licence");
    // A timed-out or refused write never reaches the register, and no cheaper door is tried.
    expect(silent.calls).toHaveLength(0);
  });

  it("fails when the held bills cannot be read, instead of answering with an empty list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 503,
        json: async () => ({ success: false, message: "The store is catching up." }),
      }))
    );

    const error = await purchaseDraftService.getAllDrafts().catch((err) => err);

    expect(error).toBeInstanceOf(ServerRefusal);
    expect((error as ServerRefusal).message).toContain("catching up");
  });

  it("keeps no device draft table of its own", () => {
    const source = readFileSync(join(process.cwd(), "src/lib/purchases/purchaseDraftService.ts"), "utf8");

    expect(source).not.toContain("sqliteStorage");
    expect(source).not.toContain("purchase_drafts");
  });
});
