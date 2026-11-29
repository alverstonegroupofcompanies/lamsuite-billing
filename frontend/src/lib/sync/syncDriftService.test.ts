import { describe, it, expect, vi } from "vitest";
import { checkAndRepairDrift, type DriftDeps } from "./syncDriftService";
import type { PullClient, PullResponse } from "./deltaPullService";

/**
 * SYN-004 / T7.1 — after a pull the till compares each type's count and
 * checksum with the server's. A mismatch re-fetches that type only; the queue
 * and every other type are untouched.
 */

function deps(overrides: Partial<DriftDeps> = {}): DriftDeps & { repairs: string[]; pulls: string[][] } {
  const repairs: string[] = [];
  const pulls: string[][] = [];
  const pullClient: PullClient = {
    pull: vi.fn(async (_store: string, _cursors: Record<string, number>, types?: string[]): Promise<PullResponse> => {
      pulls.push(types ?? []);
      return { epoch: 1, changes: {}, resync_required: [] };
    }),
  };
  return {
    storeId: "7",
    serverChecksums: async () => ({
      window_days: 30,
      types: {
        product: { count: 2, hash: "aaa" },
        product_batch: { count: 1, hash: "bbb" },
      },
    }),
    localChecksums: async (windowDays: number) => ({
      product: { count: 2, hash: "aaa" },
      product_batch: { count: 1, hash: "bbb" },
      _window: windowDays,
    }),
    repairType: async (type: string) => {
      repairs.push(type);
    },
    pullClient,
    repairs,
    pulls,
    ...overrides,
  } as any;
}

describe("checkAndRepairDrift", () => {
  it("does nothing when every type matches", async () => {
    const d = deps();

    const report = await checkAndRepairDrift(d);

    expect(report.drifted).toEqual([]);
    expect(d.repairs).toEqual([]);
    expect((d.pullClient!.pull as any)).not.toHaveBeenCalled();
  });

  it("repairs exactly the type whose counts or checksum disagree", async () => {
    const d = deps({
      localChecksums: async () => ({
        product: { count: 2, hash: "aaa" },
        product_batch: { count: 1, hash: "wrong" },
      }),
    });

    const report = await checkAndRepairDrift(d);

    expect(report.drifted).toEqual([
      expect.objectContaining({ type: "product_batch", localCount: 1, serverCount: 1 }),
    ]);
    expect(d.repairs).toEqual(["product_batch"]);
  });

  it("repairs an empty local type when the server has rows", async () => {
    const d = deps({
      localChecksums: async () => ({ product: { count: 2, hash: "aaa" } }),
    });

    const report = await checkAndRepairDrift(d);

    expect(report.drifted.map((item) => item.type)).toEqual(["product_batch"]);
    expect(d.repairs).toEqual(["product_batch"]);
  });

  it("reads local rows over the window the server reported", async () => {
    let askedWindow = 0;
    const d = deps({
      serverChecksums: async () => ({ window_days: 14, types: {} }),
      localChecksums: async (days: number) => {
        askedWindow = days;
        return {};
      },
    });

    await checkAndRepairDrift(d);
    expect(askedWindow).toBe(14);
  });

  it("a repair pull failure is reported but the report is still returned", async () => {
    const d = deps({
      localChecksums: async () => ({ product: { count: 0, hash: "none" }, product_batch: { count: 1, hash: "bbb" } }),
      repairType: async () => {
        throw new Error("HTTP 500");
      },
    });

    const report = await checkAndRepairDrift(d);

    expect(report.drifted.map((item) => item.type)).toEqual(["product"]);
    expect(report.failed).toEqual(["product"]);
  });
});