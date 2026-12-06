import { afterEach, describe, it, expect, beforeEach, vi } from "vitest";
import { expenseService } from "./expenseService";
import { customerCreditService } from "./customerCreditService";
import { partiesStore } from "../../masters/partiesStore";
import { sqliteStorage } from "../../db/sqliteStorage";
import { mastersServer } from "../../../test/mastersServer";

/**
 * T3.6 / ONL-001 — the expenditure book and the receipts are the store's.
 *
 * An expense is recorded by the store that numbers and posts it, and listed back from
 * the store's expense register for the window. A customer receipt is filed by the store,
 * which settles the bills and answers the new balance; the till keeps no copy of either.
 */

/** The expense door: the server numbers the row and answers with its own copy. */
const stubExpenseServer = () => {
  const calls: Array<{ url: string; body: any }> = [];
  let seq = 1;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: any, init: any) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      calls.push({ url: String(url), body });
      const issued = seq;
      seq += 1;
      return {
        ok: true,
        status: 201,
        json: async () => ({
          success: true,
          expense: {
            id: 1200 + issued,
            store_id: 1,
            counter_id: 7,
            counter_code: "COUNTER-01",
            expense_number: `EXP/2026-27/${String(issued).padStart(5, "0")}`,
            expense_head: body?.expense_head,
            amount: body?.amount,
            payment_mode: body?.payment_mode ?? "Cash",
            reference_no: body?.reference_no ?? null,
            notes: body?.notes ?? null,
            expense_date: body?.expense_date ?? "2026-12-05",
          },
        }),
      };
    })
  );
  return calls;
};

function stubRegister(rows: Record<string, any>[], status = 200) {
  const calls: Array<{ path: string; query: Record<string, string> }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: any) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const parsed = new URL(url, "http://localhost");
      calls.push({ path: parsed.pathname, query: Object.fromEntries(parsed.searchParams.entries()) });
      return {
        ok: status < 400,
        status,
        json: async () => (status >= 400 ? { message: "The expense book is closed." } : { success: true, rows }),
      };
    })
  );
  return calls;
}

describe("ExpenseService and CustomerCreditService", () => {
  beforeEach(() => {
    vi.spyOn(sqliteStorage, "findAll").mockResolvedValue([]);
    vi.spyOn(sqliteStorage, "insertRecord").mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("records an operational expense at the store and keeps no drawer copy", async () => {
    const calls = stubExpenseServer();
    const expense = await expenseService.recordExpense({
      expense_head: "Shop Rent",
      amount: 15000,
      payment_mode: "Bank Transfer",
      reference_no: "NEFT-12345",
      notes: "October rent payment",
    });

    // ONL-001: one write to the expense door, and the till sends no number of its own.
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/api/expenses");
    expect(calls[0].body.external_id).toMatch(/^expense_/);
    expect(calls[0].body).not.toHaveProperty("expense_number");
    expect(calls[0].body).toMatchObject({ expense_head: "Shop Rent", amount: 15000, payment_mode: "Bank Transfer" });

    // The printed number is the series the server drew, not a local count.
    expect(expense.expense_number).toBe("EXP/2026-27/00001");
    expect(expense.server_id).toBe("1201");
    expect(expense.counter_id).toBe("7");
    expect(expense.amount).toBe(15000);
    expect(expense.payment_mode).toBe("Bank Transfer");
    // The row the server took already moved the drawer; no device copy is written.
    expect(sqliteStorage.insertRecord).not.toHaveBeenCalledWith("expenses", expect.anything(), expect.anything());
  });

  it("lists the window's manual expenses from the store's expense register", async () => {
    const calls = stubRegister([
      {
        date: "2026-12-06",
        source: "manual",
        head: "Refreshments & Tea",
        note: "Counter tea",
        amount: 50,
        payment_mode: "Cash",
        reference_no: "",
        expense_id: 77,
      },
      {
        date: "2026-12-05",
        source: "manual",
        head: "Shop Rent",
        note: null,
        amount: 15000,
        payment_mode: "Bank Transfer",
        reference_no: "NEFT-12345",
        expense_id: 76,
      },
    ]);

    const rows = await expenseService.getAllExpenses("2026-12-01", "2026-12-07");

    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe("/api/reports/expense-register");
    expect(calls[0].query).toMatchObject({
      start_date: "2026-12-01",
      end_date: "2026-12-07",
      source: "manual",
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      server_id: "77",
      expense_head: "Refreshments & Tea",
      amount: 50,
      payment_mode: "Cash",
      expense_date: "2026-12-06",
    });
    expect(rows[1]).toMatchObject({ server_id: "76", expense_head: "Shop Rent", amount: 15000 });

    const summary = await expenseService.getExpenseSummary("2026-12-01", "2026-12-07");
    expect(summary.totalAmount).toBe(15050);
    expect(summary.cashTotal).toBe(50);
    expect(summary.onlineTotal).toBe(15000);
  });

  it("fails the list when the store will not answer instead of showing an empty book", async () => {
    stubRegister([], 503);

    await expect(expenseService.getAllExpenses("2026-12-01", "2026-12-07")).rejects.toThrow(
      /expense book is closed/i
    );
  });

  it("offers expense heads without writing a device table", async () => {
    const heads = await expenseService.getExpenseHeads();

    expect(heads.length).toBeGreaterThan(0);
    expect(heads.map((head) => head.name)).toContain("Shop Rent");
    expect(sqliteStorage.insertRecord).not.toHaveBeenCalledWith("expense_heads", expect.anything(), expect.anything());
  });

  it("files a customer receipt at the store and takes the store's new balance", async () => {
    // The party door and the receipt door in one server: the directory is the
    // server's (T3.1), and a receipt settles the balance on its row (ONL-001).
    const parties = mastersServer({ parties: [] });
    const calls: Array<{ url: string; init: any }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        const target = String(url);
        if (target.includes("/api/till/masters/parties") || target.includes("/api/customers/")) {
          return parties.fetch(url, init);
        }

        calls.push({ url: target, init });
        const held = (parties.rows.parties ?? []).find((row) => String(row.name) === "Ramesh Kumar");
        if (held) held.current_balance = "3000.00";

        return {
          ok: true,
          status: 201,
          json: async () => ({
            success: true,
            payment: {
              id: 601,
              document_number: "RCP/2026-27/0001",
              customer_id: String(
                (JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>).customer_id ?? ""
              ),
              amount: "2000.00",
              payment_mode: "UPI",
              reference_no: "UPI-998877",
              notes: "Part payment for credit purchases",
              payment_date: "2026-12-04T00:00:00.000000Z",
              new_balance: 3000,
              allocations: [],
            },
          }),
        };
      })
    );

    const customer = await partiesStore.quickCreateCustomer({
      name: "Ramesh Kumar",
      phone: "9876543210",
      credit_limit: 10000,
    });
    customer.outstanding_balance = 5000;
    await partiesStore.upsertCustomer(customer);

    const payment = await customerCreditService.recordCustomerPayment({
      customer_id: customer.id,
      customer_name: customer.name,
      amount: 2000,
      payment_mode: "UPI",
      reference_no: "UPI-998877",
      notes: "Part payment for credit purchases",
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/api/payments/customer");
    expect(JSON.parse(calls[0].init.body)).toMatchObject({
      customer_id: customer.id,
      amount: 2000,
      payment_mode: "UPI",
    });

    expect(payment.payment_number).toBe("RCP/2026-27/0001");
    expect(payment.amount).toBe(2000);
    expect(payment.server_id).toBe("601");

    // The store settled the bills and answered the balance; the till keeps no copy.
    expect(sqliteStorage.insertRecord).not.toHaveBeenCalledWith(
      "customer_payments",
      expect.anything(),
      expect.anything()
    );
    expect(sqliteStorage.insertRecord).not.toHaveBeenCalledWith("invoices", expect.anything(), expect.anything());

    const updatedCustomer = (await partiesStore.getAllParties()).find((p) => p.id === customer.id);
    expect(updatedCustomer?.outstanding_balance).toBe(3000);
  });

  it("charges nothing when the server refuses the expense", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 422,
        json: async () => ({ success: false, error: "reference_required", message: "A reference is required for this payment mode." }),
      }))
    );

    await expect(
      expenseService.recordExpense({
        expense_head: "Shop Rent",
        amount: 5000,
        payment_mode: "Cash",
      })
    ).rejects.toThrow(/reference is required/i);

    expect(sqliteStorage.insertRecord).not.toHaveBeenCalled();
  });
});
