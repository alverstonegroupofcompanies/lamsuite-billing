import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  deliverResyncCommands,
  drainCommandAcks,
  type ResyncDeliveryDeps,
  type CommandAck,
} from "./counterResyncDelivery";
import type { PullClient, PullResponse } from "./deltaPullService";

/**
 * SYN-002 / T6.7 — the heartbeat hands the till a resync command; the till
 * says it started, re-fetches exactly what was asked (one type, or all of it),
 * and says how it ended. One failed command never stops the next.
 */

function fakeClient(overrides?: Partial<PullClient>): PullClient {
  return {
    pull: vi.fn(async (): Promise<PullResponse> => ({ epoch: 1, changes: {}, resync_required: [] })),
    ...overrides,
  };
}

function deps(overrides: Partial<ResyncDeliveryDeps> = {}): ResyncDeliveryDeps & { acks: CommandAck[] } {
  const acks: CommandAck[] = [];
  return {
    storeId: "7",
    acknowledge: (ack) => acks.push(ack),
    applySnapshot: vi.fn(async () => ({ written: 0 })),
    clearAll: vi.fn(async () => {}),
    acks,
    ...overrides,
  } as any;
}

describe("deliverResyncCommands", () => {
  beforeEach(() => {
    drainCommandAcks();
  });

  it("re-fetches one type only and acks start and finish", async () => {
    const client = fakeClient();
    const d = deps({ pullClient: client });

    const result = await deliverResyncCommands([{ id: 7, type: "product", action: "resync" }], d);

    expect(result).toEqual({ delivered: 1, failed: 0 });
    expect((client.pull as any).mock.calls[0][2]).toEqual(["product"]);
    expect((client.pull as any).mock.calls[0][1]).toEqual({ product: 0 });
    expect(d.applySnapshot).toHaveBeenCalledTimes(1);
    expect(d.clearAll).not.toHaveBeenCalled();

    expect(d.acks).toEqual([
      { id: 7, stage: "started" },
      { id: 7, stage: "finished", outcome: "ok" },
    ]);
  });

  it("a reload that fails part way leaves the previous rows in place", async () => {
    const pull = vi
      .fn()
      .mockResolvedValueOnce({
        epoch: 3,
        changes: { product: { rows: [{ id: "1", op: "created", payload: {} }], next_cursor: 5, has_more: true } },
        resync_required: [],
      })
      .mockRejectedValueOnce(new Error("HTTP 502"));
    const d = deps({ pullClient: { pull } as PullClient });

    const result = await deliverResyncCommands([{ id: 12, type: "product" }], d);

    expect(result).toEqual({ delivered: 0, failed: 1 });
    expect(d.applySnapshot).not.toHaveBeenCalled();
    expect(d.acks.at(-1)).toEqual({ id: 12, stage: "finished", outcome: "failed: HTTP 502" });
  });

  it("a full reload clears every cursor and pulls without a type filter", async () => {
    const client = fakeClient();
    const d = deps({ pullClient: client });

    const result = await deliverResyncCommands([{ id: 8, type: null, action: "resync" }], d);

    expect(result).toEqual({ delivered: 1, failed: 0 });
    expect(d.clearAll).toHaveBeenCalledWith("7");
    expect(d.applySnapshot).not.toHaveBeenCalled();
    expect((client.pull as any).mock.calls[0][2]).toBeUndefined();
  });

  it("acknowledges a failed reload and still runs the next command", async () => {
    const pull = vi
      .fn()
      .mockRejectedValueOnce(new Error("HTTP 500"))
      .mockResolvedValueOnce({ epoch: 1, changes: {}, resync_required: [] });
    const d = deps({ pullClient: { pull } as PullClient });

    const result = await deliverResyncCommands(
      [
        { id: 9, type: "product" },
        { id: 10, type: "party" },
      ],
      d
    );

    expect(result).toEqual({ delivered: 1, failed: 1 });
    expect(d.acks).toEqual([
      { id: 9, stage: "started" },
      { id: 9, stage: "finished", outcome: "failed: HTTP 500" },
      { id: 10, stage: "started" },
      { id: 10, stage: "finished", outcome: "ok" },
    ]);
  });

  it("queues acks for the next heartbeat when no transport is given", async () => {
    const d = deps({ acknowledge: undefined, pullClient: fakeClient() });

    await deliverResyncCommands([{ id: 11, type: "lookup" }], d);

    expect(drainCommandAcks()).toEqual([
      { id: 11, stage: "started" },
      { id: 11, stage: "finished", outcome: "ok" },
    ]);
    expect(drainCommandAcks()).toEqual([]);
  });
});