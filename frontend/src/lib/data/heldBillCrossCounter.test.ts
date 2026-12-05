import { describe, expect, it, vi } from "vitest";
import { claimHeldBill, holdBill, listHeldBills } from "./serverHeldBills";
import { ServerRefusal } from "./transport";

/**
 * T4.2 (till half) — recalling a bill on another counter is a server claim that
 * returns the cart whole. The counter is the one the token names; the client
 * has no field for it.
 */
const identity = { headers: { "X-Device-Token": "device-test-token" } };

const heldRow = {
  id: "hold_1",
  held_by_counter_id: "C01",
  held_by_counter_name: "Counter 1",
  customer_name: "Walk-in Customer",
  items_count: 2,
  grand_total: 177,
  cart_payload: { lines: [{ product_id: "prd_1", qty: 2 }], discount: 5 },
  status: "held",
  recall_scope: "store",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("held bills on the server", () => {
  it("holds without naming a counter — the token does", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ success: true, held_bill: heldRow }, 201),
    );

    const bill = await holdBill(
      {
        items_count: 2,
        grand_total: 177,
        cart_payload: { lines: [{ product_id: "prd_1", qty: 2 }] },
      },
      { fetchFn: fetchMock, identity },
    );

    const init = fetchMock.mock.calls[0][1];
    const sent = JSON.parse(init.body);
    expect(sent).not.toHaveProperty("held_by_counter_id");
    expect(init.headers["X-Device-Token"]).toBe("device-test-token");
    expect(bill).toMatchObject({ id: "hold_1", recall_scope: "store" });
  });

  it("claims on another counter and restores the cart whole", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ success: true, held_bill: { ...heldRow, status: "claimed", claimed_by_counter_id: "C02" } }),
    );

    const claimed = await claimHeldBill("hold_1", { fetchFn: fetchMock, identity });

    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/held-bills/hold_1/claim");
    expect(claimed.status).toBe("claimed");
    expect(claimed.claimed_by_counter_id).toBe("C02");
    expect(claimed.cart_payload).toEqual({ lines: [{ product_id: "prd_1", qty: 2 }], discount: 5 });
  });

  it("surfaces a scope refusal and an already-claimed race as server refusals", async () => {
    const scoped = vi
      .fn()
      .mockResolvedValue(jsonResponse({ success: false, code: "HELD_BILL_SCOPE", message: "Held privately." }, 403));

    await expect(claimHeldBill("hold_1", { fetchFn: scoped, identity })).rejects.toMatchObject({
      code: "HELD_BILL_SCOPE",
      status: 403,
    });

    const raced = vi
      .fn()
      .mockResolvedValue(jsonResponse({ success: false, message: "already claimed" }, 409));

    const attempt = claimHeldBill("hold_1", { fetchFn: raced, identity });
    await expect(attempt).rejects.toBeInstanceOf(ServerRefusal);
    await expect(attempt).rejects.toMatchObject({ status: 409 });
  });

  it("lists the store's held bills", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ success: true, held_bills: [heldRow] }),
    );

    const rows = await listHeldBills({ fetchFn: fetchMock, identity });

    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/held-bills");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "hold_1", grand_total: 177 });
  });
});
