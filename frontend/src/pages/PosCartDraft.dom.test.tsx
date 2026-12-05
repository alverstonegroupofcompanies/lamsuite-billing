import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PosBillingPage } from "./PosBillingPage";
import { posCartService } from "../lib/billing/posCartService";
import { posDraftService } from "../lib/billing/posDraftService";
import type { ProductBatch, ProductItem } from "../lib/masters/productsStore";
import { getMockDatabase, sqliteStorage } from "../lib/db/sqliteStorage";
import { memoryCache } from "../lib/data/memoryCache";
import { withMasters } from "../test/mastersFixture";
import { resetMockHandlers } from "../lib/ipc/ipcBridge";

/**
 * T3.2 (ONL-003): the cart on this screen is the store's draft.
 *
 * The screen hands every cart change to the autosave, and a till that comes back
 * up asks the store for the cart it last wrote rather than starting blank. The
 * wire itself is covered in `posDraftService.test.ts`; what is pinned here is that
 * the page actually reaches it, which is the half T2.6 found missing.
 */

Element.prototype.scrollIntoView = vi.fn();
configure({ asyncUtilTimeout: 5000 });

const PRODUCT = {
  id: "prod_qa_draft",
  name: "QA Draft Tab",
  barcode: "9000000000073",
  hsn_sac_code: "30049099",
  mrp: 100,
  sel_rate: 100,
  gst_percent: 0,
  units_per_pack: 1,
  unit_name: "pc",
  current_stock: 30,
  is_active: true,
} as unknown as ProductItem;

const BATCH = {
  id: "batch_qa_draft",
  product_id: "prod_qa_draft",
  batch_no: "DRAFT-B1",
  expiry_date: "2030-12-31",
  selling_rate: 100,
  mrp: 100,
  stock_qty: 30,
} as unknown as ProductBatch;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function openPos() {
  render(
    <MemoryRouter initialEntries={["/pos"]}>
      <PosBillingPage />
    </MemoryRouter>
  );
  return screen.findByLabelText("Scan barcode or type product name");
}

/** What a cashier does with a scanner: the barcode lands in the search box and Enter bills it. */
async function scanTheProduct(input: HTMLElement) {
  fireEvent.change(input, { target: { value: PRODUCT.barcode } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(posCartService.getLines()).toHaveLength(1));
}

describe("the POS cart is the store's draft", () => {
  beforeEach(async () => {
    resetMockHandlers();
    sqliteStorage.registerMockIpcHandlers();
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    memoryCache.clear();
    localStorage.clear();
    posDraftService.reset();
    posCartService.clearCart();

    await sqliteStorage.insertRecord("products", "prod_qa_draft", PRODUCT);
    await sqliteStorage.insertRecord("product_batches", "batch_qa_draft", BATCH);
  });

  afterEach(() => {
    posDraftService.reset();
    posCartService.clearCart();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    memoryCache.clear();
  });

  it("hands a cart the cashier built to the store", async () => {
    const puts: Array<{ url: string; body: any; key: string | undefined }> = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      const method = String(init?.method ?? "GET");
      if (path.startsWith("/api/drafts") && method === "PUT") {
        puts.push({
          url: path,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
          key: (init?.headers as Record<string, string>)?.["X-Idempotency-Key"],
        });
        return json({ success: true, draft: { id: path.split("/").pop(), version: 1, status: "open" } }, 201);
      }
      if (path.startsWith("/api/drafts")) return json({ success: true, drafts: [] });
      return json({ success: true });
    });
    vi.stubGlobal("fetch", withMasters(fetchFn));

    const onChange = vi.spyOn(posDraftService, "onCartChange");
    const search = await openPos();
    await scanTheProduct(search);

    expect(onChange).toHaveBeenCalled();
    await posDraftService.flush();

    expect(puts).toHaveLength(1);
    expect(puts[0].key).toBeTruthy();
    expect(puts[0].body).toMatchObject({ items_count: 1, grand_total: 100 });
    expect(puts[0].body.cart_payload.lines[0]).toMatchObject({ product: { id: "prod_qa_draft" }, qty: 1 });
  });

  it("puts the cart the store kept back on the screen at boot", async () => {
    const cartPayload = {
      lines: [
        {
          id: "line_from_store",
          product: PRODUCT,
          selectedBatch: BATCH,
          qty: 3,
          loose_qty: 0,
          unit_price: 100,
          discount_percent: 0,
          discount_amount: 0,
          rate_basis: "sel_rate",
          calculated: {},
        },
      ],
      customer: { customerId: "", customerName: "Walk-in Customer", customerPhone: "", customerGstin: "", placeOfSupply: "" },
      bill_discount: { type: "amount", value: 0 },
      manual_round_off: null,
      charge_drafts: [],
    };

    const gets: string[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      if (path === "/api/drafts" && String(init?.method ?? "GET") === "GET") {
        gets.push(path);
        return json({
          success: true,
          drafts: [
            {
              id: "cart_qa_recovered",
              kind: "sales_invoice",
              cart_payload: cartPayload,
              items_count: 1,
              grand_total: 300,
              version: 4,
              status: "open",
              updated_at: new Date().toISOString(),
            },
          ],
        });
      }
      if (path.startsWith("/api/drafts")) return json({ success: true, draft: { id: "cart_qa_recovered", version: 4 } });
      return json({ success: true });
    });
    vi.stubGlobal("fetch", withMasters(fetchFn));

    await openPos();

    expect(gets).toHaveLength(1);
    expect(await screen.findByText("QA Draft Tab")).toBeInTheDocument();
    expect(screen.getByText(/Recovered the open cart from the store/)).toBeInTheDocument();
    expect(posDraftService.getOpenDraftId()).toBe("cart_qa_recovered");
  });

  it("starts blank when the store has no cart kept", async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      if (path.startsWith("/api/drafts")) return json({ success: true, drafts: [] });
      return json({ success: true });
    });
    vi.stubGlobal("fetch", withMasters(fetchFn));

    await openPos();
    await waitFor(() => expect(posDraftService.getOpenDraftId()).toBeNull());
    expect(posCartService.getLines()).toHaveLength(0);
    expect(screen.queryByText(/Recovered the open cart/)).not.toBeInTheDocument();
  });

  it("still bills when the store cannot answer the autosave", async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      if (path.startsWith("/api/drafts")) throw new TypeError("no connection to the store server");
      void init;
      return json({ success: true });
    });
    vi.stubGlobal("fetch", withMasters(fetchFn));

    const search = await openPos();
    await scanTheProduct(search);
    await posDraftService.flush();
    expect(posDraftService.snapshot()?.state).toBe("error");
    expect(posCartService.getLines()).toHaveLength(1);
  });
});
