import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ExpensesPage } from "./ExpensesPage";
import { sqliteStorage } from "../lib/db/sqliteStorage";

/**
 * T3.6 / ONL-001 — the expense book shown here is the store's own register, and a
 * store that will not answer is said to have refused, not shown as a quiet month.
 */

function stubStore(options: {
  register?: { status?: number; rows?: Record<string, unknown>[]; message?: string };
} = {}) {
  const calls: Array<{ method: string; path: string; body: any }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: any, init: any = {}) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const method = String(init.method ?? "GET").toUpperCase();
      const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
      calls.push({ method, path, body });

      if (path === "/api/reports/expense-register" && method === "GET") {
        const status = options.register?.status ?? 200;
        return {
          ok: status < 400,
          status,
          json: async () =>
            status >= 400
              ? { message: options.register?.message ?? "The expense book is closed." }
              : { success: true, rows: options.register?.rows ?? [] },
        };
      }

      if (path === "/api/expenses" && method === "POST") {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            success: true,
            expense: {
              id: 1201,
              counter_id: 7,
              expense_number: "EXP/2026-27/00001",
              expense_head: body?.expense_head,
              amount: body?.amount,
              payment_mode: body?.payment_mode ?? "Cash",
              expense_date: body?.expense_date ?? "2026-12-07",
            },
          }),
        };
      }

      return { ok: false, status: 500, json: async () => ({ message: `Unhandled test door: ${method} ${path}` }) };
    })
  );
  return calls;
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(sqliteStorage, "findAll").mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ExpensesPage reads the store's expense register", () => {
  it("lists the store's rows and asks no device expense table for them", async () => {
    const find = vi.spyOn(sqliteStorage, "findAll");
    stubStore({
      register: {
        rows: [
          {
            expense_id: 77,
            date: "2026-12-05",
            head: "Shop Rent",
            amount: 15000,
            payment_mode: "Bank Transfer",
            reference_no: "NEFT-12345",
            note: "December rent",
          },
          {
            expense_id: 76,
            date: "2026-12-04",
            head: "Refreshments & Tea",
            amount: 50,
            payment_mode: "Cash",
            reference_no: "",
            note: "",
          },
        ],
      },
    });

    render(<ExpensesPage />);

    expect(await screen.findByText("Shop Rent")).toBeInTheDocument();
    expect(screen.getByText("NEFT-12345")).toBeInTheDocument();
    expect(screen.getByText("Refreshments & Tea")).toBeInTheDocument();
    expect(screen.getByText("₹15000.00")).toBeInTheDocument();

    expect(find).not.toHaveBeenCalledWith("expenses");
    expect(find).not.toHaveBeenCalledWith("expense_heads");
  });

  it("says the store refused instead of claiming an empty range", async () => {
    stubStore({ register: { status: 503, message: "The expense book is closed." } });

    render(<ExpensesPage />);

    expect(await screen.findByText(/Could not read the expense book from the store/i)).toBeInTheDocument();
    expect(screen.getByText(/The expense book is closed\./)).toBeInTheDocument();
    expect(screen.getByText(/The store did not answer, so no expenses are shown\./)).toBeInTheDocument();
    expect(screen.queryByText(/No expenses in this range\./)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry/i })).toBeInTheDocument();
  });

  it("records the expense at the store and re-reads the register", async () => {
    const calls = stubStore({ register: { rows: [] } });
    render(<ExpensesPage />);
    await waitFor(() => expect(calls.some((c) => c.path === "/api/reports/expense-register")).toBe(true));

    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText("e.g. Tea & supplies"), "Shop Rent");
    // The amount field is the first number input on the form.
    const amount = screen.getAllByRole("spinbutton")[0];
    await user.type(amount, "1500");
    await user.click(screen.getByRole("button", { name: /Record expense/i }));

    expect(await screen.findByText(/Expense recorded at the store\./i)).toBeInTheDocument();
    const post = calls.find((c) => c.method === "POST" && c.path === "/api/expenses");
    expect(post).toBeDefined();
    expect(post!.body).toMatchObject({ expense_head: "Shop Rent", amount: 1500 });
    expect(calls.filter((c) => c.path === "/api/reports/expense-register").length).toBeGreaterThanOrEqual(2);
  });
});
