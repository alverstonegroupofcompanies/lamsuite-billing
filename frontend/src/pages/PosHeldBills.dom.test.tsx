import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PosBillingPage } from "./PosBillingPage";
import { posCartService } from "../lib/billing/posCartService";
import type { ProductBatch, ProductItem } from "../lib/masters/productsStore";
import { getMockDatabase, sqliteStorage } from "../lib/db/sqliteStorage";
import { memoryCache } from "../lib/data/memoryCache";
import { withMasters } from "../test/mastersFixture";
import { resetMockHandlers } from "../lib/ipc/ipcBridge";

/**
 * T3.2: a held cart is a server record. The till files the hold with a command key,
 * lists what the store holds (not what this machine remembers), and keeps its own cart
 * when the claim is refused because another counter got there first.
 */

const PRODUCT = {
  id: "prod_1",
  name: "Paracetamol 650mg",
  sel_rate: 100,
  mrp: 100,
  gst_percent: 0,
  units_per_pack: 1,
  unit_name: "pc",
} as unknown as ProductItem;

const BATCH = {
  id: "batch_1",
  product_id: "prod_1",
  batch_no: "B1",
  expiry_date: "2030-12-31",
  selling_rate: 100,
  mrp: 100,
  purchase_rate: 70,
  stock_qty: 50,
} as unknown as ProductBatch;

interface HeldRow {
  id: string;
  held_by_counter_id: string;
  held_by_counter_name: string;
  customer_name: string;
  items_count: number;
  grand_total: number;
  held_at: number;
  cart_payload: Record<string, unknown>;
  status: string;
  recall_scope: string;
  claimed_by_counter_id: string | null;
  claimed_at: number | null;
}

function heldRow(overrides: Partial<HeldRow> = {}): HeldRow {
  return {
    id: "hold_other_counter",
    held_by_counter_id: "C02",
    held_by_counter_name: "Counter 02",
    customer_name: "Ananya Nair",
    items_count: 1,
    grand_total: 100,
    held_at: Date.now() - 60000,
    cart_payload: { lines: [{ product: PRODUCT, selectedBatch: BATCH, qty: 1 }] },
    status: "held",
    recall_scope: "store",
    claimed_by_counter_id: null,
    claimed_at: null,
    ...overrides,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function openPosWithLine() {
  render(
    <MemoryRouter initialEntries={["/pos"]}>
      <PosBillingPage />
    </MemoryRouter>
  );

  await screen.findByLabelText("Scan barcode or type product name");
  posCartService.clearCart();
  posCartService.addProductToCart(PRODUCT, BATCH, 1);
}

describe("POS held bills are the store's records", () => {
  beforeEach(async () => {
    resetMockHandlers();
    sqliteStorage.registerMockIpcHandlers();
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    memoryCache.clear();
    localStorage.clear();
    posCartService.clearCart();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    memoryCache.clear();
    posCartService.clearCart();
  });

  it("files the hold on the server under a command key and clears the cart", async () => {
    const holds: Array<{ body: Record<string, unknown>; key: string | null }> = [];

    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      if (path === "/api/held-bills" && init?.method === "POST") {
        holds.push({
          body: JSON.parse(String(init.body)) as Record<string, unknown>,
          key: (init.headers as Record<string, string>)["X-Idempotency-Key"] ?? null,
        });
        return json({ success: true, held_bill: heldRow({ id: "hold_new", customer_name: "Walk-in Customer" }) }, 201);
      }
      if (path === "/api/held-bills") {
        return json({ success: true, held_bills: [] });
      }
      return json({ success: true });
    });
    vi.stubGlobal("fetch", withMasters(fetchFn));

    await openPosWithLine();
    await waitFor(() => expect(screen.getAllByText(/100\.00/).length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: /^Hold/ }));

    await waitFor(() => expect(holds).toHaveLength(1));
    expect(holds[0].key).toBeTruthy();
    expect(holds[0].body).toMatchObject({ items_count: 1, grand_total: 100, customer_name: "Walk-in Customer" });
    expect((holds[0].body.cart_payload as Record<string, unknown>).lines).toHaveLength(1);
    await waitFor(() => expect(posCartService.getLines()).toHaveLength(0));
  });

  it("lists what the store holds, not what this till remembers", async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      if (path === "/api/held-bills" && (!init?.method || init.method === "GET" || init.method === undefined)) {
        return json({ success: true, held_bills: [heldRow()] });
      }
      return json({ success: true });
    });
    vi.stubGlobal("fetch", withMasters(fetchFn));

    await openPosWithLine();

    fireEvent.click(await screen.findByRole("button", { name: /^Recall/ }));
    const option = await screen.findByRole("option");
    expect(option.textContent).toContain("Ananya Nair");
  });

  it("keeps its own cart when another counter already claimed the hold", async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      if (path === "/api/held-bills") {
        return json({ success: true, held_bills: [heldRow()] });
      }
      if (path.endsWith("/claim")) {
        return json({ success: false, message: "This bill has already been claimed by counter C02." }, 409);
      }
      return json({ success: true });
    });
    vi.stubGlobal("fetch", withMasters(fetchFn));

    await openPosWithLine();
    fireEvent.click(await screen.findByRole("button", { name: /^Recall/ }));
    fireEvent.click(await screen.findByRole("option"));

    expect(await screen.findByText(/already been claimed by counter C02/)).toBeInTheDocument();
    expect(posCartService.getLines()).toHaveLength(1);
  });
});
