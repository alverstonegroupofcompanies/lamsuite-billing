import { sqliteStorage } from "../../db/sqliteStorage";
import { writeResolver, SaveInProgressError } from "../../data/writeResolver";
import { uncertainSavesStore } from "../../data/uncertainSavesStore";
import { masterWriteKey } from "../../data/serverMasters";
import type { SaveOutcome, ServerDocument } from "../../data/types";
import { parseBusinessRuleError, formatBusinessRuleError } from "../../errors/businessRuleError";
import { storeToday } from "../../dateTimeUtils";
import { companySettingsService } from "../../settings/companySettingsService";
import { storeDeviceService } from "../../auth/storeDeviceService";
import { cashShiftService } from "../../billing/cashShiftService";

export interface ExpenseRecord {
  id: string;
  expense_number: string;
  expense_head: string;
  amount: number;
  payment_mode: "Cash" | "Bank Transfer" | "UPI" | "Cheque";
  reference_no?: string;
  notes?: string;
  expense_date: string;
  /** EXP-01: the drawer that paid, so the shift and day close can net it. */
  counter_id?: string;
  created_by?: string;
  created_at: number;
  /** The server's own row id: what a void has to name. */
  server_id?: string;
}

export interface ExpenseHeadRecord {
  id: string;
  name: string;
  category: string;
  is_active: boolean;
}

export class ExpenseService {
  private defaultHeads: ExpenseHeadRecord[] = [
    { id: "eh_rent", name: "Shop Rent", category: "operational", is_active: true },
    { id: "eh_elec", name: "Electricity & Power", category: "utilities", is_active: true },
    { id: "eh_staff", name: "Staff Salary & Wages", category: "payroll", is_active: true },
    { id: "eh_freight", name: "Freight & Courier Inward", category: "logistics", is_active: true },
    { id: "eh_tea", name: "Refreshments & Tea", category: "petty_cash", is_active: true },
    { id: "eh_print", name: "Printing & Stationery", category: "office", is_active: true },
    { id: "eh_clean", name: "Housekeeping & Cleaning", category: "maintenance", is_active: true },
    { id: "eh_misc", name: "Miscellaneous Expenses", category: "petty_cash", is_active: true },
  ];

  async getExpenseHeads(): Promise<ExpenseHeadRecord[]> {
    const existing = await sqliteStorage.findAll<ExpenseHeadRecord>("expense_heads");
    if (existing.length === 0) {
      for (const h of this.defaultHeads) {
        await sqliteStorage.insertRecord("expense_heads", h.id, h as unknown as Record<string, unknown>);
      }
      return [...this.defaultHeads];
    }
    return existing.filter((h) => h.is_active);
  }

  async createExpenseHead(name: string, category = "operational"): Promise<ExpenseHeadRecord> {
    const id = `eh_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
    const head: ExpenseHeadRecord = {
      id,
      name: name.trim(),
      category: category.trim(),
      is_active: true,
    };
    await sqliteStorage.insertRecord("expense_heads", id, head as unknown as Record<string, unknown>);
    return head;
  }

  /** ONL-001: the expense is recorded by the server, which numbers it and owns the row. */
  private async runExpenseCommand(key: string, payload: Record<string, unknown>): Promise<ServerDocument> {
    let outcome: SaveOutcome;
    try {
      outcome = await writeResolver.run({ key, kind: "expense.create", payload });
    } catch (error) {
      if (error instanceof SaveInProgressError) {
        throw new Error("This expense is already being saved. Wait for the server's answer.");
      }
      throw error;
    }

    if (outcome.status === "saved") return outcome.document;

    if (outcome.status === "not_saved") {
      const rule = parseBusinessRuleError(outcome.body ?? null);
      throw new Error(
        rule ? formatBusinessRuleError(rule) : (outcome.reason || "The server refused the expense.")
      );
    }

    uncertainSavesStore.record({ key, kind: "expense.create", payload }, outcome);
    throw new Error(
      "The server never confirmed this expense. Do not record it again — retry it from Failed saves."
    );
  }

  async recordExpense(input: {
    expense_head: string;
    amount: number;
    payment_mode?: "Cash" | "Bank Transfer" | "UPI" | "Cheque";
    reference_no?: string;
    notes?: string;
    expense_date?: string;
    created_by?: string;
  }): Promise<ExpenseRecord> {
    if (!input.expense_head.trim()) {
      throw new Error("Expense head is required");
    }
    const amount = Number(input.amount);
    if (isNaN(amount) || amount <= 0) {
      throw new Error("Expense amount must be greater than zero");
    }

    const key = masterWriteKey("expense");
    const document = await this.runExpenseCommand(key, {
      external_id: key,
      expense_head: input.expense_head.trim(),
      amount: Math.round((amount + Number.EPSILON) * 100) / 100,
      payment_mode: input.payment_mode || "Cash",
      reference_no: input.reference_no?.trim() || null,
      notes: input.notes?.trim() || null,
      expense_date: input.expense_date || storeToday(companySettingsService.getSettings()),
    });

    const record = await this.mirrorExpense(key, document, input.created_by);

    // EXP-01: the drawer this till is standing at only pays out once the server has
    // taken the expense, so an unanswered write never shortens the shift on its own.
    if (String(record.payment_mode).toLowerCase().includes("cash")) {
      try {
        const profile = await storeDeviceService.getDeviceProfile();
        const shift = await cashShiftService.getActiveShift(profile?.counter_id || "Counter 01");
        if (shift) {
          await cashShiftService.recordCashMovement(
            shift.id,
            "cash_out",
            record.amount,
            `Expense: ${record.expense_head}`
          );
        }
      } catch (_) {
        // No open shift to charge: the expense still stands on the server.
      }
    }

    return record;
  }

  /** The expense row is the server's answer: its number, its amount, its drawer. */
  private async mirrorExpense(
    tillId: string,
    document: ServerDocument,
    createdBy?: string
  ): Promise<ExpenseRecord> {
    const server = (document.raw ?? {}) as Record<string, any>;
    const record: ExpenseRecord = {
      id: tillId,
      server_id: String(server.id ?? document.id),
      expense_number: document.number ?? String(server.expense_number ?? ""),
      expense_head: String(server.expense_head ?? ""),
      amount: Number(server.amount ?? 0),
      payment_mode: (server.payment_mode ?? "Cash") as ExpenseRecord["payment_mode"],
      reference_no: server.reference_no ?? undefined,
      notes: server.notes ?? undefined,
      expense_date: String(server.expense_date ?? ""),
      counter_id: server.counter_id != null ? String(server.counter_id) : undefined,
      created_by: createdBy,
      created_at: Date.now(),
    };

    await sqliteStorage.insertRecord("expenses", tillId, record as unknown as Record<string, unknown>);
    return record;
  }

  async getAllExpenses(startDate?: string, endDate?: string): Promise<ExpenseRecord[]> {
    const all = await sqliteStorage.findAll<ExpenseRecord>("expenses");
    return all
      .filter((e) => {
        if (startDate && e.expense_date < startDate) return false;
        if (endDate && e.expense_date > endDate) return false;
        return true;
      })
      .sort((a, b) => b.created_at - a.created_at);
  }

  async getExpenseSummary(startDate?: string, endDate?: string): Promise<{
    totalAmount: number;
    cashTotal: number;
    onlineTotal: number;
    headBreakdown: Record<string, number>;
  }> {
    const expenses = await this.getAllExpenses(startDate, endDate);
    let totalAmount = 0;
    let cashTotal = 0;
    let onlineTotal = 0;
    const headBreakdown: Record<string, number> = {};

    for (const exp of expenses) {
      totalAmount = Math.round((totalAmount + exp.amount) * 100) / 100;
      if (exp.payment_mode === "Cash") {
        cashTotal = Math.round((cashTotal + exp.amount) * 100) / 100;
      } else {
        onlineTotal = Math.round((onlineTotal + exp.amount) * 100) / 100;
      }
      headBreakdown[exp.expense_head] = Math.round(((headBreakdown[exp.expense_head] || 0) + exp.amount) * 100) / 100;
    }

    return { totalAmount, cashTotal, onlineTotal, headBreakdown };
  }
}

export const expenseService = new ExpenseService();
