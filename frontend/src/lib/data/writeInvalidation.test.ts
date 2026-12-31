import { beforeEach, describe, expect, it } from "vitest";
import { memoryCache } from "./memoryCache";
import { listBatches } from "./serverMasters";
import { apiRequest, TransportError } from "./transport";

const identity = { headers: {} };

/** A store with one batch below zero until an adjustment is posted. */
let stock: number;
const fetchFn = (async (_url: string, init?: RequestInit) => {
  if (init?.method === "POST") stock = 0;
  const body = { data: [{ id: 1, product_id: 7, stock_qty: stock }], total_count: 1 };
  return { ok: true, status: 200, json: async () => body } as Response;
}) as typeof fetch;

const read = async () => (await listBatches({ fetchFn, identity }))[0].stock_qty;
const post = (path: string) => apiRequest({ method: "POST", path, body: {}, fetchFn, identity });

beforeEach(() => {
  memoryCache.clear();
  stock = -3;
});

describe("reading again after this till writes", () => {
  it("shows the adjusted batch in the all-batches list at once", async () => {
    expect(await read()).toBe(-3);
    await post("/api/stock/adjustments");
    expect(await read()).toBe(0);
  });

  it("asks again when the save got no answer, since it may have landed", async () => {
    expect(await read()).toBe(-3);
    stock = 0;
    const dropped = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await expect(
      apiRequest({ method: "POST", path: "/api/stock/adjustments", body: {}, fetchFn: dropped, identity }),
    ).rejects.toBeInstanceOf(TransportError);
    expect(await read()).toBe(0);
  });

  it("keeps the held list when a draft is autosaved", async () => {
    expect(await read()).toBe(-3);
    await post("/api/drafts/abc");
    expect(await read()).toBe(-3);
  });

  it("does not hold an answer that was asked for before the write", async () => {
    let release!: (value: string) => void;
    const slow = memoryCache.load("stock:batch", () => new Promise<string>((done) => (release = done)), {
      scope: "stock",
    });
    await post("/api/stock/adjustments");
    const after = await memoryCache.load("stock:batch", async () => "after", { scope: "stock" });
    release("before");

    expect(await slow).toBe("before");
    expect(after).toBe("after");
    expect(memoryCache.peek("stock:batch")).toBe("after");
  });
});
