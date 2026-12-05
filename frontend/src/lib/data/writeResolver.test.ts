import { describe, expect, it, vi } from "vitest";
import {
  POLL_SCHEDULE_MS,
  RESOLVE_DEADLINE_MS,
  SaveInProgressError,
  WriteResolver,
} from "./writeResolver";
import { ServerRefusal, TransportError } from "./transport";
import type { Command, ServerDocument, WriteResolution } from "./types";

/**
 * T3.2 — every transition asserted, and the one rule that matters most: a lost
 * answer asks the server what happened, it never re-posts the same bill blind.
 */
const command: Command = {
  key: "c0ffee00-0000-4000-8000-000000000001",
  kind: "invoice.create",
  payload: { items: [] },
};

const savedDoc: ServerDocument = {
  kind: "invoice.create",
  id: 501,
  number: "INV/2026-27/0501",
  state: "saved",
  raw: { invoice_number: "INV/2026-27/0501" },
};

function clock(start = 0) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
    advance: (ms: number) => {
      t += ms;
    },
    elapsed: () => t,
  };
}

describe("write resolver", () => {
  it("saves straight through when the server answers 2xx", async () => {
    const phases: string[] = [];
    const send = vi.fn().mockResolvedValue(savedDoc);
    const status = vi.fn();

    const outcome = await new WriteResolver().run(command, {
      send,
      status,
      onPhase: (p) => phases.push(p),
    });

    expect(outcome).toEqual({ status: "saved", document: savedDoc });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(command);
    expect(status).not.toHaveBeenCalled();
    expect(phases).toEqual(["sending", "saved"]);
  });

  it("surfaces a refusal without polling: the server already said no", async () => {
    const send = vi.fn().mockRejectedValue(
      new ServerRefusal("Discount needs an approval.", "DISCOUNT_APPROVAL_REQUIRED", 422),
    );
    const status = vi.fn();

    const outcome = await new WriteResolver().run(command, { send, status });

    expect(outcome).toEqual({
      status: "not_saved",
      reason: "Discount needs an approval.",
      code: "DISCOUNT_APPROVAL_REQUIRED",
      body: null,
    });
    expect(status).not.toHaveBeenCalled();
  });

  it("asks the server what became of the write after a transport failure", async () => {
    const c = clock();
    const send = vi.fn().mockRejectedValue(new TransportError("The server did not answer."));
    const answers: WriteResolution[] = [
      { status: "in_progress" },
      { status: "in_progress" },
      { status: "saved", document: savedDoc },
    ];
    const status = vi.fn(async () => answers.shift() as WriteResolution);
    const phases: string[] = [];
    const sleeps: number[] = [];

    const outcome = await new WriteResolver().run(command, {
      send,
      status,
      now: c.now,
      sleep: async (ms) => {
        sleeps.push(ms);
        await c.sleep(ms);
      },
      onPhase: (p) => phases.push(p),
    });

    expect(outcome).toEqual({ status: "saved", document: savedDoc });
    expect(send).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([500, 1000, 2000]);
    expect(status).toHaveBeenCalledTimes(3);
    expect(status).toHaveBeenCalledWith(command.key);
    expect(phases).toEqual(["sending", "resolving", "saved"]);
  });

  it("holds the line at the deadline and hands the operator a needs-attention row", async () => {
    const c = clock();
    const send = vi.fn().mockRejectedValue(new TransportError("offline"));
    const status = vi.fn(async (): Promise<WriteResolution> => ({ status: "in_progress" }));
    const sleeps: number[] = [];

    const outcome = await new WriteResolver().run(command, {
      send,
      status,
      now: c.now,
      sleep: async (ms) => {
        sleeps.push(ms);
        await c.sleep(ms);
      },
      deadlineMs: 10000,
    });

    expect(outcome).toEqual({
      status: "needs_attention",
      reason: "The server never said whether the save went through.",
      key: command.key,
    });
    expect(sleeps).toEqual([500, 1000, 2000, 4000, 2500]);
    expect(c.elapsed()).toBe(10000);
    expect(status).toHaveBeenCalledTimes(4);
  });

  it("retries the identical key once when the server says the first attempt was not saved", async () => {
    const c = clock();
    const send = vi
      .fn()
      .mockRejectedValueOnce(new TransportError("dropped"))
      .mockResolvedValueOnce(savedDoc);
    const status = vi.fn(async (): Promise<WriteResolution> => ({ status: "not_saved" }));

    const outcome = await new WriteResolver().run(command, {
      send,
      status,
      now: c.now,
      sleep: c.sleep,
    });

    expect(outcome).toEqual({ status: "saved", document: savedDoc });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0]).toBe(command);
    expect(send.mock.calls[1][0]).toBe(command);
    expect(send.mock.calls[1][0].key).toBe(send.mock.calls[0][0].key);
  });

  it("stops at not_saved when the retried save is refused too", async () => {
    const c = clock();
    const send = vi
      .fn()
      .mockRejectedValueOnce(new TransportError("dropped"))
      .mockRejectedValueOnce(new ServerRefusal("Out of stock.", "STOCK_INSUFFICIENT", 422));
    const status = vi.fn(async (): Promise<WriteResolution> => ({ status: "not_saved" }));

    const outcome = await new WriteResolver().run(command, {
      send,
      status,
      now: c.now,
      sleep: c.sleep,
    });

    expect(outcome).toEqual({ status: "not_saved", reason: "Out of stock.", code: "STOCK_INSUFFICIENT", body: null });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("refuses a second save while the first is still in flight", async () => {
    const resolver = new WriteResolver();
    let release!: (doc: ServerDocument) => void;
    const send = vi.fn(() => new Promise<ServerDocument>((resolve) => (release = resolve)));

    const first = resolver.run(command, { send });
    await Promise.resolve();

    await expect(resolver.run(command, { send })).rejects.toBeInstanceOf(SaveInProgressError);
    await expect(resolver.run(command, { send })).rejects.toMatchObject({ message: "saving…" });

    release(savedDoc);
    await expect(first).resolves.toEqual({ status: "saved", document: savedDoc });
    expect(send).toHaveBeenCalledTimes(1);
    expect(resolver.isBusy()).toBe(false);
  });

  it("does not call a save 'saved' when the status answer names no document", async () => {
    const c = clock();
    const send = vi.fn().mockRejectedValue(new TransportError("dropped"));
    const status = vi.fn(async (): Promise<WriteResolution> => ({ status: "saved", document: null }));

    const outcome = await new WriteResolver().run(command, {
      send,
      status,
      now: c.now,
      sleep: c.sleep,
    });

    expect(outcome.status).toBe("needs_attention");
  });

  it("keeps polling when the status call itself blips, rather than stranding the cart", async () => {
    const c = clock();
    const send = vi.fn().mockRejectedValue(new TransportError("dropped"));
    const status = vi
      .fn()
      .mockRejectedValueOnce(new TransportError("still offline"))
      .mockResolvedValueOnce({ status: "saved", document: savedDoc });

    const outcome = await new WriteResolver().run(command, {
      send,
      status,
      now: c.now,
      sleep: c.sleep,
    });

    expect(outcome).toEqual({ status: "saved", document: savedDoc });
    expect(status).toHaveBeenCalledTimes(2);
  });

  it("bounds the poll schedule", () => {
    expect(POLL_SCHEDULE_MS).toEqual([500, 1000, 2000, 4000, 8000]);
    expect(RESOLVE_DEADLINE_MS).toBeLessThanOrEqual(60000);
  });
});
