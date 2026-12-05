import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CashShiftPanel } from "./CashShiftPanel";

/**
 * T3.2 — the shift panel shows the drawer the server holds, and every figure it
 * sends is a PIN plus a number the cashier actually counted.
 *
 * The old panel added up tenders locally, minted its own shift id and named the
 * counter it was standing at. None of that survives: the workstation's counter is
 * whatever its device token says, so the panel asks for the counter's PIN and
 * repeats the answer it got.
 */
configure({ asyncUtilTimeout: 5000 });

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

interface FakeShift {
  id: number;
  store_id: number;
  counter_id: number;
  status: string;
  opening_float: number;
  cash_in: number;
  cash_sales: number;
  digital_sales: number;
  cash_refunds: number;
  cash_drops: number;
  expected_cash: number | null;
  closing_cash_actual: number | null;
  closing_discrepancy: number | null;
  opened_at: string | null;
  closed_at: string | null;
  opened_via: string | null;
  closed_via: string | null;
  notes: string | null;
  reconciliation: Record<string, unknown> | null;
}

function shiftServer(options: { open?: boolean; claimed?: boolean; wrongPin?: boolean } = {}) {
  const calls: Array<{ path: string; body: any; key: string | null }> = [];
  const open = options.open ?? false;
  const claimed = options.claimed !== false;

  const shift: FakeShift | null = open
    ? {
        id: 11,
        store_id: 3,
        counter_id: 7,
        status: "open",
        opening_float: 1000,
        cash_in: 500,
        cash_sales: 115,
        digital_sales: 230,
        cash_refunds: 0,
        cash_drops: 0,
        expected_cash: null,
        closing_cash_actual: null,
        closing_discrepancy: null,
        opened_at: "2026-12-05T09:00:00+05:30",
        closed_at: null,
        opened_via: "counter_pin",
        closed_via: null,
        notes: null,
        reconciliation: null,
      }
    : null;
  let expectedDrawer = 1615;

  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, "");
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ path, body, key: (init?.headers as Record<string, string>)?.["X-Idempotency-Key"] ?? null });

    if (!claimed) {
      return jsonResponse(
        { success: false, error: "counter_unclaimed", message: "This workstation is not on a counter yet. Ask the store owner for a counter activation code." },
        409,
      );
    }

    if (path === "/api/counter/shift") {
      return jsonResponse({
        success: true,
        counter_id: 7,
        counter_code: "C01",
        shift,
        expected_cash: shift ? expectedDrawer : null,
        recent: shift
          ? []
          : [
              {
                id: 9,
                store_id: 3,
                counter_id: 7,
                status: "closed",
                opening_float: 1000,
                cash_in: 500,
                cash_sales: 115,
                digital_sales: 0,
                cash_refunds: 0,
                cash_drops: 0,
                expected_cash: 1615,
                closing_cash_actual: 1600,
                closing_discrepancy: -15,
                opened_at: "2026-12-04T09:00:00+05:30",
                closed_at: "2026-12-04T18:00:00+05:30",
                opened_via: "counter_pin",
                closed_via: "counter_pin",
                notes: null,
                reconciliation: { authority: "server", matches_server: true },
              },
            ],
      });
    }

    if (path === "/api/counter/shift/open") {
      if (options.wrongPin) {
        return jsonResponse({ success: false, code: "INVALID_UNLOCK_PIN", message: "That is not this counter's unlock PIN." }, 422);
      }
      return jsonResponse({
        success: true,
        already_open: false,
        message: "Shift opened.",
        shift: {
          id: 11,
          store_id: 3,
          counter_id: 7,
          status: "open",
          opening_float: Number(body.opening_float),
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
          notes: null,
          reconciliation: null,
        },
      });
    }

    if (path === "/api/counter/shift/movement") {
      if (shift) {
        if (body.kind === "cash_drop") {
          shift.cash_drops += Number(body.amount);
          expectedDrawer -= Number(body.amount);
        } else {
          shift.cash_in += Number(body.amount);
          expectedDrawer += Number(body.amount);
        }
      }
      return jsonResponse({
        success: true,
        shift,
        expected_cash: expectedDrawer,
        message: `₹${Number(body.amount).toFixed(2)} recorded in the drawer.`,
      });
    }

    if (path === "/api/counter/shift/close") {
      return jsonResponse({
        success: true,
        shift: { ...shift!, status: "closed", closing_cash_actual: Number(body.closing_cash_actual), closing_discrepancy: Number(body.closing_cash_actual) - expectedDrawer },
        expected_cash: expectedDrawer,
        counted_cash: Number(body.closing_cash_actual),
        variance: Number(body.closing_cash_actual) - expectedDrawer,
        reconciliation: { authority: "server", matches_server: true },
        message: "Shift closed for counter C01.",
      });
    }

    throw new Error(`Unfaked shift call: ${path}`);
  });

  return { fetchFn, calls };
}

beforeEach(() => {
  vi.stubGlobal("fetch", shiftServer().fetchFn);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the counter's shift panel reads the server's drawer", () => {
  it("shows the expected cash the server computed, not a sum the panel kept", async () => {
    const server = shiftServer({ open: true });
    vi.stubGlobal("fetch", server.fetchFn);
    render(<CashShiftPanel />);

    expect(await screen.findByText("Cash Shift · C01")).toBeInTheDocument();
    expect(await screen.findByText("₹1,615.00")).toBeInTheDocument();
    expect(screen.getByText("₹115.00")).toBeInTheDocument(); // cash sales the server booked
    expect(server.calls[0].path).toBe("/api/counter/shift");
  });

  it("opens the shift with the counter PIN and nothing that names a counter", async () => {
    const server = shiftServer({ open: false });
    vi.stubGlobal("fetch", server.fetchFn);
    render(<CashShiftPanel />);
    await screen.findByRole("button", { name: "Open Shift" });

    fireEvent.change(screen.getByLabelText("Counter PIN"), { target: { value: "1234" } });
    fireEvent.change(screen.getByLabelText("Opening float (cash in drawer)"), { target: { value: "1000" } });
    fireEvent.click(screen.getByRole("button", { name: "Open Shift" }));

    await waitFor(() => expect(server.calls.some((c) => c.path === "/api/counter/shift/open")).toBe(true));
    const open = server.calls.find((c) => c.path === "/api/counter/shift/open")!;
    expect(open.body).toEqual({ pin: "1234", opening_float: 1000, notes: null });
    expect(open.key).toBeTruthy();
    expect(await screen.findByText("Shift opened with ₹1,000.00 float.")).toBeInTheDocument();
  });

  it("says what the server said when the PIN is wrong", async () => {
    const server = shiftServer({ open: false, wrongPin: true });
    vi.stubGlobal("fetch", server.fetchFn);
    render(<CashShiftPanel />);
    await screen.findByRole("button", { name: "Open Shift" });

    fireEvent.change(screen.getByLabelText("Counter PIN"), { target: { value: "9999" } });
    fireEvent.click(screen.getByRole("button", { name: "Open Shift" }));

    expect(await screen.findByText("That is not this counter's unlock PIN.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Shift" })).toBeInTheDocument();
  });

  it("books a cash drop and shows the drawer the server answers with", async () => {
    const server = shiftServer({ open: true });
    vi.stubGlobal("fetch", server.fetchFn);
    render(<CashShiftPanel />);
    await screen.findByText("Cash Shift · C01");

    fireEvent.change(screen.getByLabelText("Counter PIN"), { target: { value: "1234" } });
    fireEvent.change(screen.getByLabelText("Cash movement kind"), { target: { value: "cash_drop" } });
    fireEvent.change(screen.getByTitle("Cash movement amount"), { target: { value: "300" } });
    fireEvent.click(screen.getByRole("button", { name: "Record" }));

    await waitFor(() => expect(server.calls.some((c) => c.path === "/api/counter/shift/movement")).toBe(true));
    const movement = server.calls.find((c) => c.path === "/api/counter/shift/movement")!;
    expect(movement.body).toMatchObject({ pin: "1234", kind: "cash_drop", amount: 300 });
    expect(movement.body).not.toHaveProperty("shift_id");
    expect(await screen.findByText("₹1,315.00")).toBeInTheDocument();
  });

  it("closes on the counted cash and reports the server's variance", async () => {
    const server = shiftServer({ open: true });
    vi.stubGlobal("fetch", server.fetchFn);
    render(<CashShiftPanel />);
    await screen.findByText("Cash Shift · C01");

    fireEvent.change(screen.getByLabelText("Counter PIN"), { target: { value: "1234" } });
    fireEvent.change(screen.getByLabelText("Cash counted in drawer"), { target: { value: "1600" } });
    fireEvent.click(screen.getByRole("button", { name: "Close Shift & Record Variance" }));

    await waitFor(() => expect(server.calls.some((c) => c.path === "/api/counter/shift/close")).toBe(true));
    const close = server.calls.find((c) => c.path === "/api/counter/shift/close")!;
    expect(close.body).toEqual({ pin: "1234", closing_cash_actual: 1600, notes: null });
    expect(await screen.findByText("₹-15.00 variance against ₹1,615.00 expected.")).toBeInTheDocument();
  });

  it("tells an unclaimed workstation to get a counter code", async () => {
    const server = shiftServer({ claimed: false });
    vi.stubGlobal("fetch", server.fetchFn);
    render(<CashShiftPanel />);

    expect(
      await screen.findByText(/This workstation is not on a counter yet/),
    ).toBeInTheDocument();
  });
});
