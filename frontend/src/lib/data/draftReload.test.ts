import { describe, expect, it, vi } from "vitest";
import { recoverOpenDraft, isDraftOpen } from "./draftRecovery";
import type { ServerDraft } from "./serverDrafts";

/**
 * T3.5 — after a crash or a restart, the newest cart the server still keeps is
 * the one the screen gets back; nothing expired is resurrected.
 */
function draft(overrides: Partial<ServerDraft> = {}): ServerDraft {
  return {
    id: "draft-1",
    kind: "sales_invoice",
    cartPayload: { lines: [{ product_id: "prd_1", qty: 2 }] },
    itemsCount: 1,
    grandTotal: 100,
    customerName: "Walk-in Customer",
    salespersonName: null,
    version: 4,
    status: "open",
    expiresAt: "2026-12-11T00:00:00+00:00",
    updatedAt: "2026-12-04T10:00:00+00:00",
    ...overrides,
  };
}

const NOW = Date.parse("2026-12-04T12:00:00+00:00");

describe("draft reload after restart", () => {
  it("returns the newest open cart exactly as the server holds it", async () => {
    const cart = { lines: [{ product_id: "prd_1", qty: 2, unit_price: 50 }], discount: 5 };
    const list = vi.fn(async () => [
      draft({ id: "old", cartPayload: { lines: [] }, updatedAt: "2026-12-04T08:00:00+00:00" }),
      draft({ id: "new", cartPayload: cart, updatedAt: "2026-12-04T11:00:00+00:00" }),
    ]);

    const recovered = await recoverOpenDraft({ list, now: () => NOW });

    expect(recovered?.id).toBe("new");
    expect(recovered?.cartPayload).toEqual(cart);
  });

  it("skips discarded and expired drafts", async () => {
    const list = vi.fn(async () => [
      draft({ id: "expired", expiresAt: "2026-12-04T11:59:00+00:00" }),
      draft({ id: "discarded", status: "discarded" }),
    ]);

    expect(await recoverOpenDraft({ list, now: () => NOW })).toBeNull();
    expect(isDraftOpen(draft({ id: "x" }), NOW)).toBe(true);
  });

  it("says there is nothing to restore when the list is empty", async () => {
    expect(await recoverOpenDraft({ list: async () => [], now: () => NOW })).toBeNull();
  });

  it("treats a draft with no expiry as restorable", async () => {
    const list = vi.fn(async () => [draft({ expiresAt: null })]);

    const recovered = await recoverOpenDraft({ list, now: () => NOW });

    expect(recovered?.id).toBe("draft-1");
  });
});
