import { describe, expect, it, vi } from "vitest";
import { DraftAutosave, DRAFT_DEBOUNCE_MS } from "./draftAutosave";
import { DraftVersionConflict, type ServerDraft } from "./serverDrafts";

/**
 * T3.5 — a debounced autosave that versions, adopts a conflict, and never keeps
 * the operator waiting on the wire.
 */
function draft(version: number, cart: Record<string, unknown> = { lines: [] }): ServerDraft {
  return {
    id: "draft-1",
    kind: "sales_invoice",
    cartPayload: cart,
    itemsCount: 0,
    grandTotal: 0,
    customerName: null,
    salespersonName: null,
    version,
    status: "open",
    expiresAt: null,
    updatedAt: null,
  };
}

function harness(save: (id: string, payload: unknown) => Promise<ServerDraft>) {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const cancelled: unknown[] = [];

  const autosave = new DraftAutosave({
    id: "draft-1",
    save: save as never,
    schedule: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    cancel: (handle) => cancelled.push(handle),
    now: () => 5000,
  });

  return { autosave, timers, cancelled };
}

describe("draft autosave", () => {
  it("waits out the debounce and writes only the latest cart", async () => {
    const save = vi.fn(async () => draft(1));
    const { autosave, timers, cancelled } = harness(save);

    autosave.schedule({ cartPayload: { lines: [{ qty: 1 }] }, itemsCount: 1 });
    autosave.schedule({ cartPayload: { lines: [{ qty: 2 }] }, itemsCount: 1 });

    expect(timers).toHaveLength(2);
    expect(cancelled).toHaveLength(1);
    expect(timers[1].ms).toBe(DRAFT_DEBOUNCE_MS);
    expect(save).not.toHaveBeenCalled();

    timers[1].fn();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));

    expect(save.mock.calls[0][1]).toMatchObject({
      cartPayload: { lines: [{ qty: 2 }] },
      version: undefined,
    });
    expect(autosave.getSnapshot()).toMatchObject({ state: "saved", version: 1, lastSavedAt: 5000 });
  });

  it("sends the version it was given back, so the next autosave is not stale", async () => {
    const save = vi
      .fn()
      .mockResolvedValueOnce(draft(1))
      .mockResolvedValueOnce(draft(2));
    const { autosave, timers } = harness(save);

    autosave.schedule({ cartPayload: { lines: [] } });
    timers[0].fn();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));

    autosave.schedule({ cartPayload: { lines: [{ qty: 3 }] } });
    timers[1].fn();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));

    expect(save.mock.calls[1][1]).toMatchObject({ version: 1 });
    expect(autosave.getSnapshot().version).toBe(2);
  });

  it("adopts the newer cart on a version conflict and stops autosaving until the operator chooses", async () => {
    const save = vi.fn().mockRejectedValueOnce(
      new DraftVersionConflict(draft(3, { lines: [{ qty: 4 }] })),
    );
    const { autosave, timers } = harness(save);

    autosave.schedule({ cartPayload: { lines: [{ qty: 9 }] } });
    timers[0].fn();
    await vi.waitFor(() => expect(autosave.getSnapshot().state).toBe("conflict"));

    expect(autosave.getSnapshot()).toMatchObject({
      state: "conflict",
      version: 3,
      conflictCart: { lines: [{ qty: 4 }] },
    });

    // A keystroke during the conflict must not overwrite the newer copy.
    autosave.schedule({ cartPayload: { lines: [{ qty: 10 }] } });
    expect(timers).toHaveLength(1);
    expect(save).toHaveBeenCalledTimes(1);

    autosave.acceptConflict();
    autosave.schedule({ cartPayload: { lines: [{ qty: 5 }] } });
    expect(timers).toHaveLength(2);
  });

  it("keeps the cart when the wire fails, and saves it on the next keystroke", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(draft(1));
    const { autosave, timers } = harness(save);

    autosave.schedule({ cartPayload: { lines: [{ qty: 1 }] } });
    timers[0].fn();
    await vi.waitFor(() => expect(autosave.getSnapshot().state).toBe("error"));
    expect(autosave.getSnapshot().error).toBe("offline");

    await autosave.flush();
    await vi.waitFor(() => expect(autosave.getSnapshot().state).toBe("saved"));
    expect(save.mock.calls[1][1]).toMatchObject({ cartPayload: { lines: [{ qty: 1 }] } });
  });

  it("keeps one command id per cart, so a retry cannot move it twice", async () => {
    const keys: Array<string | undefined> = [];
    const save = vi.fn(async (_id: string, _payload: unknown, key?: string) => {
      keys.push(key);
      if (keys.length === 1) throw new Error("offline");
      return draft(1);
    });
    const { autosave, timers } = harness(save);

    autosave.schedule({ cartPayload: { lines: [{ qty: 1 }] } });
    timers[0].fn();
    await vi.waitFor(() => expect(autosave.getSnapshot().state).toBe("error"));

    // The retry is the same cart the till already sent, so it asks the same question.
    await autosave.flush();
    await vi.waitFor(() => expect(autosave.getSnapshot().state).toBe("saved"));
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);

    // A further keystroke is a new command with a new id.
    autosave.schedule({ cartPayload: { lines: [{ qty: 2 }] } });
    timers[timers.length - 1].fn();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(3));
    expect(keys[2]).toBeTruthy();
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("starts from the version a recovered draft carries", async () => {
    const save = vi.fn(async () => draft(8));
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const autosave = new DraftAutosave({
      id: "draft-1",
      initialVersion: 7,
      save: save as never,
      schedule: (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length;
      },
      cancel: () => {},
      now: () => 5000,
    });

    autosave.schedule({ cartPayload: { lines: [] } });
    timers[0].fn();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));

    // A draft restored from the store is at version 7; an autosave written against
    // anything else would be refused as stale.
    expect(save.mock.calls[0][1]).toMatchObject({ version: 7 });
  });

  it("flushes on demand and drops everything on dispose", async () => {
    const save = vi.fn(async () => draft(1));
    const { autosave, timers } = harness(save);

    autosave.schedule({ cartPayload: { lines: [{ qty: 1 }] } });
    await autosave.flush();
    expect(save).toHaveBeenCalledTimes(1);

    autosave.schedule({ cartPayload: { lines: [{ qty: 2 }] } });
    autosave.dispose();
    await autosave.flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(timers.length).toBeGreaterThan(0);
  });
});
