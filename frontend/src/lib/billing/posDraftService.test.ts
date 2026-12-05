import { beforeEach, describe, expect, it, vi } from "vitest";
import { posDraftService } from "./posDraftService";
import { posCartService } from "./posCartService";
import type { ProductBatch, ProductItem } from "../masters/productsStore";
import type { ServerDraft } from "../data/serverDrafts";

/**
 * T3.2 (ONL-003): the cart the cashier is typing is written to the store as it is
 * typed, and a till that comes back up asks the store for it. A draft never holds a
 * number, so a cart carrying one is never filed as a draft.
 */

const PRODUCT = {
  id: "prod_1",
  name: "Paracetamol 650mg",
  sel_rate: 100,
  mrp: 120,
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
  mrp: 120,
  stock_qty: 40,
} as unknown as ProductBatch;

function wireDraft(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: "draft-from-store",
    kind: "sales_invoice",
    cart_payload: posCartService.getDraftSnapshot(),
    items_count: 1,
    grand_total: 100,
    customer_name: "Ananya Nair",
    version: 6,
    status: "open",
    expires_at: new Date(Date.now() + 60000).toISOString(),
    updated_at: new Date(Date.now() - 1000).toISOString(),
    ...overrides,
  };
}

function draft(overrides: Partial<ServerDraft> = {}): ServerDraft {
  return {
    id: "draft-from-store",
    kind: "sales_invoice",
    cartPayload: {},
    itemsCount: 1,
    grandTotal: 100,
    customerName: "Ananya Nair",
    salespersonName: null,
    version: 6,
    status: "open",
    expiresAt: null,
    updatedAt: null,
    ...overrides,
  };
}

/** The autosave's timer, driven by hand so the test never waits two seconds. */
function harness() {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const calls: Array<{ method: string; url: string; body?: any; key?: string }> = [];

  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      method: String(init?.method ?? "GET"),
      url: String(input),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      key: headers["X-Idempotency-Key"],
    });
    return new Response(JSON.stringify({ success: true, draft: wireDraft() }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });

  const deps = {
    fetchFn: fetchFn as unknown as typeof fetch,
    schedule: (fn: () => void, ms: number) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    cancel: () => {},
    identity: { headers: { "X-Device-Token": "pos-draft-token" } },
  };

  const runTimers = async () => {
    const queued = timers.splice(0, timers.length);
    for (const timer of queued) {
      timer.fn();
      await Promise.resolve();
      await Promise.resolve();
    }
  };

  return { deps, calls, runTimers };
}

function typeACart() {
  posCartService.clearCart();
  posCartService.setCustomer("cust_9", "Ananya Nair", "32AAAA0000A1Z5", "32", "9876543210");
  posCartService.addProductToCart(PRODUCT, BATCH, 2);
}

describe("the POS cart is the store's draft", () => {
  beforeEach(() => {
    posDraftService.reset();
    posCartService.clearCart();
  });

  it("writes the cart it was shown, under a command id", async () => {
    const { deps, calls, runTimers } = harness();

    typeACart();
    posDraftService.onCartChange(deps);
    await runTimers();

    const put = calls.find((c) => c.method === "PUT");
    expect(put?.url).toContain("/api/drafts/cart-");
    expect(put?.key).toBeTruthy();
    const lines = (put?.body?.cart_payload as any).lines;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ product: { id: "prod_1" }, qty: 2 });
    expect(put?.body).toMatchObject({ items_count: 1, grand_total: 200, customer_name: "Ananya Nair" });
  });

  it("restores the cart the store last saw, and versions the next save against it", async () => {
    const { deps, calls, runTimers } = harness();
    const savedLine = snapshotLine();
    posCartService.clearCart();

    const restored = await posDraftService.restore({
      ...deps,
      list: async () => [
        draft({
          cartPayload: {
            lines: [{ ...savedLine, id: "line-restored" }],
            customer: { customerId: "cust_9", customerName: "Ananya Nair" },
          },
        }),
      ],
    });
    expect(restored?.id).toBe("draft-from-store");
    expect(posCartService.getLines()).toHaveLength(1);
    expect(posCartService.getCustomer().customerName).toBe("Ananya Nair");

    // The recovered cart is at version 6: an autosave written against anything
    // else is a stale guess at what the store holds.
    typeACart();
    posDraftService.onCartChange(deps);
    await runTimers();

    const put = calls.find((c) => c.method === "PUT");
    expect(put?.url).toContain("/api/drafts/draft-from-store");
    expect(put?.body.version).toBe(6);
  });

  it("throws the draft away when the cart goes empty, and starts a fresh one", async () => {
    const { deps, calls, runTimers } = harness();

    typeACart();
    posDraftService.onCartChange(deps);
    await runTimers();
    const firstId = calls.find((c) => c.method === "PUT")?.url.split("/").pop();

    posCartService.clearCart();
    posDraftService.onCartChange(deps);
    await runTimers();

    const deleted = calls.find((c) => c.method === "DELETE");
    expect(deleted?.url).toContain(`/api/drafts/${firstId}`);
    expect(deleted?.key).toBeTruthy();

    typeACart();
    posDraftService.onCartChange(deps);
    await runTimers();
    const nextId = calls.filter((c) => c.method === "PUT").pop()?.url.split("/").pop();
    expect(nextId).not.toBe(firstId);
  });

  it("keeps typing when the store cannot answer", async () => {
    const snapshots: string[] = [];
    const unsub = posDraftService.subscribe((s) => snapshots.push(s.state));
    const dead = {
      fetchFn: vi.fn(async () => {
        throw new TypeError("no connection");
      }) as unknown as typeof fetch,
      schedule: (fn: () => void) => {
        fn();
        return 1;
      },
      identity: { headers: {} },
    };

    typeACart();
    posDraftService.onCartChange(dead);
    await vi.waitFor(() => expect(snapshots).toContain("error"));

    // The screen still holds the cart, and the next keystroke retries it.
    expect(posCartService.getLines()).toHaveLength(1);
    posCartService.addProductToCart(PRODUCT, BATCH, 1);
    posDraftService.onCartChange(dead);
    await vi.waitFor(() => expect(posCartService.getLines()).toHaveLength(1));
    expect(posDraftService.snapshot()?.state).not.toBe("saved");
    unsub();
  });

  it("files nothing for a cart that already has a number", async () => {
    const { deps, calls, runTimers } = harness();

    posDraftService.numberedCartLoaded(deps);
    typeACart();
    posDraftService.onCartChange(deps);
    await runTimers();
    expect(calls).toHaveLength(0);

    // A blank till is the operator's own again: the next cart they type is a draft.
    posCartService.clearCart();
    posDraftService.onCartChange(deps);
    await runTimers();
    expect(calls).toHaveLength(0);

    typeACart();
    posDraftService.onCartChange(deps);
    await runTimers();
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
  });

  it("restores nothing when the store has no open cart", async () => {
    const restored = await posDraftService.restore({ list: async () => [] });
    expect(restored).toBeNull();
    expect(posCartService.getLines()).toHaveLength(0);
  });

  it("a store that cannot answer still boots a clean till", async () => {
    const restored = await posDraftService.restore({
      list: async () => {
        throw new TypeError("no connection");
      },
    });
    expect(restored).toBeNull();
  });
});

/** One billed line, as the till's own snapshot would hold it. */
function snapshotLine() {
  posCartService.clearCart();
  posCartService.addProductToCart(PRODUCT, BATCH, 2);
  return posCartService.getDraftSnapshot().lines[0];
}
