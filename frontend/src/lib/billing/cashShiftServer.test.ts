import { beforeEach, describe, expect, it, vi } from "vitest";
import { cashShiftService } from "./cashShiftService";
import { ServerRefusal } from "../data/transport";
import { getMockDatabase } from "../db/sqliteStorage";

/**
 * T3.2 — the drawer belongs to the server.
 *
 * The till used to keep its own `cash_shifts` table, add up its own tenders and
 * compute its own variance, then call that the shift. These tests pin the model
 * the other way round: the panel asks the counter's own doors, the server answers
 * with the money it booked, and nothing at all lands in a device table. A wrong or
 * stale PIN, a locked counter and a drawer with no shift are refused by the server
 * and the till says so rather than opening one locally.
 */
const identity = { headers: { "X-Device-Token": "device-shift-token" } };

interface FakeOptions {
  pin?: string;
  /** Cash the server's own documents booked for this counter, not typed by the till. */
  cashSales?: number;
  claimed?: boolean;
}

function shiftServer(options: FakeOptions = {}) {
  const pin = options.pin ?? "1234";
  const claimed = options.claimed !== false;
  const cashSales = options.cashSales ?? 0;
  const calls: Array<{ method: string; path: string; body: Record<string, unknown> | null; key: string | null }> = [];

  let shift: Record<string, unknown> | null = null;
  let nextId = 1;
  let closed: Record<string, unknown>[] = [];

  const liveExpected = () =>
    Math.round(
      (Number(shift?.opening_float ?? 0) +
        Number(shift?.cash_in ?? 0) +
        cashSales -
        Number(shift?.cash_drops ?? 0)) *
        100,
    ) / 100;

  const respond = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const path = url.replace(/^https?:\/\/[^/]+/, "");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ method, path, body, key: (init?.headers as Record<string, string>)?.["X-Idempotency-Key"] ?? null });

    if (!claimed) {
      return respond({ success: false, error: "counter_unclaimed", message: "This workstation is not on a counter yet." }, 409);
    }

    if (method === "GET" && path === "/api/counter/shift") {
      return respond({
        success: true,
        counter_id: 7,
        counter_code: "C01",
        shift,
        expected_cash: shift ? liveExpected() : null,
        recent: closed,
      });
    }

    if (path === "/api/counter/shift/open" && method === "POST") {
      if (String(body?.pin ?? "") !== pin) {
        return respond({ success: false, code: "INVALID_UNLOCK_PIN", message: "That is not this counter's unlock PIN.", remaining_attempts: 4 }, 422);
      }
      if (shift) {
        return respond({ success: true, already_open: true, shift, message: "Already standing in a shift." });
      }
      shift = {
        id: nextId++,
        store_id: 3,
        counter_id: 7,
        status: "open",
        opening_float: Number(body?.opening_float ?? 0),
        cash_in: 0,
        cash_sales: 0,
        digital_sales: 0,
        cash_refunds: 0,
        cash_drops: 0,
        expected_cash: null,
        closing_cash_actual: null,
        closing_discrepancy: null,
        opened_at: "2026-12-05T09:00:00+05:30",
        closed_at: null,
        opened_via: "counter_pin",
        closed_via: null,
        notes: (body?.notes as string) ?? null,
        reconciliation: null,
      };
      return respond({ success: true, already_open: false, shift, message: "Shift opened." });
    }

    if (path === "/api/counter/shift/movement" && method === "POST") {
      if (String(body?.pin ?? "") !== pin) {
        return respond({ success: false, code: "INVALID_UNLOCK_PIN", message: "That is not this counter's unlock PIN." }, 422);
      }
      if (!shift) {
        return respond({ success: false, code: "shift_not_open", message: "No shift standing open at this counter." }, 409);
      }
      const amount = Number(body?.amount ?? 0);
      const column = body?.kind === "cash_in" ? "cash_in" : "cash_drops";
      shift[column] = Math.round((Number(shift[column]) + amount) * 100) / 100;
      return respond({ success: true, shift, expected_cash: liveExpected(), message: "Movement recorded." });
    }

    if (path === "/api/counter/shift/close" && method === "POST") {
      if (String(body?.pin ?? "") !== pin) {
        return respond({ success: false, code: "counter_unlock_locked", message: "Too many wrong attempts. The store owner must reset this counter's PIN." }, 423);
      }
      if (!shift) {
        return respond({ success: false, code: "shift_not_open", message: "No shift standing open at this counter." }, 409);
      }
      const expected = liveExpected();
      const counted = Number(body?.closing_cash_actual ?? 0);
      const settled = {
        ...shift,
        status: "closed",
        cash_sales: cashSales,
        expected_cash: expected,
        closing_cash_actual: counted,
        closing_discrepancy: Math.round((counted - expected) * 100) / 100,
        closed_at: "2026-12-05T18:00:00+05:30",
        reconciliation: { authority: "server", matches_server: true },
      };
      closed = [settled, ...closed];
      shift = null;
      return respond({
        success: true,
        shift: settled,
        expected_cash: expected,
        counted_cash: counted,
        variance: settled.closing_discrepancy,
        reconciliation: settled.reconciliation,
        message: "Shift closed.",
      });
    }

    throw new Error(`Unfaked shift call: ${method} ${path}`);
  });

  return {
    fetchFn,
    calls,
    open: () => shift,
    liveExpected,
  };
}

describe("the counter's drawer is the server's shift (T3.2)", () => {
  let server: ReturnType<typeof shiftServer>;

  beforeEach(() => {
    getMockDatabase().reset();
    server = shiftServer();
  });

  it("opens on the counter's own PIN and one command key", async () => {
    const shift = await cashShiftService.openShift("1234", 1000, "Handover from morning", {
      fetchFn: server.fetchFn,
      identity,
      key: "shift-open-key-1",
    });

    const call = server.calls[0];
    expect(call.path).toBe("/api/counter/shift/open");
    expect(call.body).toEqual({ pin: "1234", opening_float: 1000, notes: "Handover from morning" });
    expect(call.key).toBe("shift-open-key-1");
    // The server's row, not one the till minted: its id, its counter, its via.
    expect(shift).toMatchObject({ id: 1, counter_id: 7, status: "open", opening_float: 1000, opened_via: "counter_pin" });
  });

  it("names no counter, because the device token already did", async () => {
    await cashShiftService.openShift("1234", 500, undefined, { fetchFn: server.fetchFn, identity });
    await cashShiftService.recordCashMovement("1234", "cash_drop", 200, "Bank deposit", {
      fetchFn: server.fetchFn,
      identity,
    });
    await cashShiftService.closeShift("1234", 300, undefined, { fetchFn: server.fetchFn, identity });

    for (const call of server.calls) {
      expect(call.body ?? {}).not.toHaveProperty("counter_id");
      expect(call.body ?? {}).not.toHaveProperty("counter_code");
      expect(call.path).not.toContain("/counters/");
    }
  });

  it("keeps a float a retry cannot take twice", async () => {
    await cashShiftService.openShift("1234", 1000, undefined, { fetchFn: server.fetchFn, identity });

    const again = await cashShiftService.openShift("1234", 5000, undefined, {
      fetchFn: server.fetchFn,
      identity,
      key: "shift-open-key-2",
    });

    expect(again.opening_float).toBe(1000);
    expect(server.open()).toMatchObject({ opening_float: 1000 });
  });

  it("shows the drawer the server computed, including money its documents booked", async () => {
    const salesOnly = shiftServer({ cashSales: 115 });
    await cashShiftService.openShift("1234", 1000, undefined, { fetchFn: salesOnly.fetchFn, identity });
    await cashShiftService.recordCashMovement("1234", "cash_in", 500, "Extra float", {
      fetchFn: salesOnly.fetchFn,
      identity,
    });

    const view = await cashShiftService.snapshot({ fetchFn: salesOnly.fetchFn, identity });

    // 1000 float + 500 in + 115 the server collected from the bills it holds.
    expect(view.expected_cash).toBe(1615);
    expect(view.shift).toMatchObject({ counter_id: 7, cash_in: 500 });
    expect(view.counter_code).toBe("C01");
  });

  it("refuses a PIN that is not this counter's and opens nothing", async () => {
    const wrong = await cashShiftService
      .openShift("9999", 1000, undefined, { fetchFn: server.fetchFn, identity })
      .catch((err) => err);

    expect(wrong).toBeInstanceOf(ServerRefusal);
    expect(wrong.code).toBe("INVALID_UNLOCK_PIN");
    expect(wrong.message).toBe("That is not this counter's unlock PIN.");
    expect(server.open()).toBeNull();
  });

  it("passes a locked counter straight to the owner rather than retrying", async () => {
    // The fake locks on a wrong PIN at close time.
    await cashShiftService.openShift("1234", 1000, undefined, { fetchFn: server.fetchFn, identity });
    const before = server.calls.length;

    const locked = await cashShiftService
      .closeShift("0000", 1000, undefined, { fetchFn: server.fetchFn, identity })
      .catch((err) => err);

    expect(locked).toBeInstanceOf(ServerRefusal);
    expect(locked.code).toBe("counter_unlock_locked");
    expect(locked.status).toBe(423);
    // One attempt, one answer: a locked drawer is not something the till retries alone.
    expect(server.calls).toHaveLength(before + 1);
  });

  it("refuses to move a drawer that has no shift, and says so", async () => {
    const refused = await cashShiftService
      .recordCashMovement("1234", "cash_in", 500, "Float", { fetchFn: server.fetchFn, identity })
      .catch((err) => err);

    expect(refused).toBeInstanceOf(ServerRefusal);
    expect(refused.code).toBe("shift_not_open");
  });

  it("closes against the server's expected cash, not a tally the till kept", async () => {
    const sales = shiftServer({ cashSales: 115 });
    await cashShiftService.openShift("1234", 1000, undefined, { fetchFn: sales.fetchFn, identity });

    const result = await cashShiftService.closeShift("1234", 1090, "Short by tea money", {
      fetchFn: sales.fetchFn,
      identity,
    });

    expect(result.expected_cash).toBe(1115);
    expect(result.variance).toBe(-25);
    expect(result.reconciliation).toMatchObject({ authority: "server" });
    expect(result.shift.status).toBe("closed");
  });

  it("writes no shift row to the device database", async () => {
    await cashShiftService.openShift("1234", 1000, undefined, { fetchFn: server.fetchFn, identity });
    await cashShiftService.recordCashMovement("1234", "cash_drop", 200, "Deposit", {
      fetchFn: server.fetchFn,
      identity,
    });
    await cashShiftService.closeShift("1234", 900, undefined, { fetchFn: server.fetchFn, identity });
    await cashShiftService.current({ fetchFn: server.fetchFn, identity });

    expect(getMockDatabase().count("cash_shifts")).toBe(0);
    expect(getMockDatabase().count("store_day_closes")).toBe(0);
  });

  it("does not book tenders at all — the invoice the server posted did that", async () => {
    const service = cashShiftService as unknown as Record<string, unknown>;

    // The till's own arithmetic is gone: no tender line is added up on the device.
    expect(service.recordSaleTenders).toBeUndefined();
    expect(service.recordSaleTender).toBeUndefined();
    expect(service.generateStoreConsolidatedDayClose).toBeUndefined();
    expect(service.listShiftsForDate).toBeUndefined();
  });

  it("tells an unclaimed workstation to get a counter rather than opening a shift", async () => {
    const unclaimed = shiftServer({ claimed: false });

    const refused = await cashShiftService
      .openShift("1234", 1000, undefined, { fetchFn: unclaimed.fetchFn, identity })
      .catch((err) => err);

    expect(refused).toBeInstanceOf(ServerRefusal);
    expect(refused.code).toBe("counter_unclaimed");
    expect(refused.message).toContain("not on a counter");
  });
});
