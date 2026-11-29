import { describe, it, expect, vi } from "vitest";
import { reloadTypeSnapshot, type SnapshotPage } from "./resyncReload";
import type { PullChanges } from "./deltaApply";

/**
 * SYN-005 / T7.3 — a resync of one type is rebuilt off to the side and swapped
 * in one atomic apply. An interrupted reload leaves the old rows exactly as they
 * were; nothing half-applied ever reaches the till.
 */

function page(rows: Array<{ id: string; version?: number }>, next: number, more: boolean): SnapshotPage {
  return { rows: rows.map((r) => ({ ...r, op: "created", payload: { name: r.id } })), next_cursor: next, has_more: more };
}

describe("reloadTypeSnapshot", () => {
  it("buffers every page and applies the whole type once", async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce(page([{ id: "1" }, { id: "2" }], 20, true))
      .mockResolvedValueOnce(page([{ id: "3" }], 35, false));
    const apply = vi.fn(async () => ({ written: 3 }));

    const result = await reloadTypeSnapshot({ storeId: "7", type: "product", fetchPage, apply, epoch: 4 });

    expect(result).toEqual({ pages: 2, written: 3, cursor: 35 });
    expect(apply).toHaveBeenCalledTimes(1);

    const changes = apply.mock.calls[0][0] as PullChanges;
    expect(changes.product.rows.map((r) => r.id)).toEqual(["1", "2", "3"]);
    expect(changes.product.next_cursor).toBe(35);
    expect(changes.product.has_more).toBe(false);
    expect(apply.mock.calls[0][1]).toBe(4);
  });

  it("writes nothing when a page fails, so the old rows stay usable", async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce(page([{ id: "1" }], 10, true))
      .mockRejectedValueOnce(new Error("HTTP 500"));
    const apply = vi.fn();

    await expect(reloadTypeSnapshot({ storeId: "7", type: "product", fetchPage, apply })).rejects.toThrow("HTTP 500");

    expect(apply).not.toHaveBeenCalled();
  });

  it("refuses a snapshot that will not end instead of applying a partial type", async () => {
    const fetchPage = vi.fn(async () => page([{ id: "x" }], 1, true));
    const apply = vi.fn();

    await expect(
      reloadTypeSnapshot({ storeId: "7", type: "product", fetchPage, apply, maxPages: 3 })
    ).rejects.toThrow(/larger than/i);

    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(apply).not.toHaveBeenCalled();
  });

  it("a resumed reload starts from the beginning, because the cursor never moved", async () => {
    const fetchPage = vi
      .fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(page([{ id: "1" }, { id: "2" }], 12, false));
    const apply = vi.fn(async () => ({ written: 2 }));
    const deps = { storeId: "7", type: "party", fetchPage, apply };

    await expect(reloadTypeSnapshot(deps)).rejects.toThrow("network");
    await reloadTypeSnapshot(deps);

    expect(fetchPage).toHaveBeenLastCalledWith(0);
    expect(apply).toHaveBeenCalledTimes(1);
  });
});