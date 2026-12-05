import { sqliteStorage } from "../../db/sqliteStorage";
import { partiesStore } from "../../masters/partiesStore";
import { writeResolver, SaveInProgressError } from "../../data/writeResolver";
import { uncertainSavesStore } from "../../data/uncertainSavesStore";
import { parseBusinessRuleError, formatBusinessRuleError } from "../../errors/businessRuleError";
import type { SaveOutcome, ServerDocument } from "../../data/types";
import { round2 } from "../../billing/billingCalculations";
import { storeToday } from "../../dateTimeUtils";
import { companySettingsService } from "../../settings/companySettingsService";

export interface CustomerPaymentRecord {
  id: string;
  server_id?: string;
  payment_number: string;
  customer_id: string;
  customer_name: string;
  amount: number;
  payment_mode: "Cash" | "UPI" | "Bank Transfer" | "Cheque";
  reference_no?: string;
  notes?: string;
  payment_date: string;
  sync_state?: string;
  created_at: number;
}

export class CustomerCreditService {
  /**
   * ONL-001: the server files the receipt — its number, the customer's balance and
   * the bills it settles. The till keeps only a mirror of that answer.
   */
  async recordCustomerPayment(input: {
    customer_id: string;
    customer_name: string;
    amount: number;
    payment_mode?: "Cash" | "UPI" | "Bank Transfer" | "Cheque";
    reference_no?: string;
    notes?: string;
    payment_date?: string;
  }): Promise<CustomerPaymentRecord> {
    const amount = Number(input.amount);
    if (isNaN(amount) || amount <= 0) {
      throw new Error("Payment amount must be greater than zero");
    }

    const now = Date.now();
    const id = `cpay_${now}_${Math.random().toString(16).slice(2, 6)}`;
    const payload: Record<string, unknown> = {
      external_id: id,
      customer_id: input.customer_id,
      amount: round2(amount),
      payment_mode: input.payment_mode || "Cash",
      reference_no: input.reference_no?.trim() || undefined,
      notes: input.notes?.trim() || undefined,
      payment_date: input.payment_date || storeToday(companySettingsService.getSettings()),
    };

    const document = await this.runPaymentCommand("payment.customer", id, payload);
    return this.mirrorCustomerReceipt(document, id, input);
  }

  private async runPaymentCommand(
    kind: "payment.customer",
    key: string,
    payload: Record<string, unknown>,
  ): Promise<ServerDocument> {
    let outcome: SaveOutcome;
    try {
      outcome = await writeResolver.run({ key, kind, payload });
    } catch (error) {
      if (error instanceof SaveInProgressError) {
        throw new Error("A receipt is already being saved. Wait for the server's answer.");
      }
      throw error;
    }

    if (outcome.status === "saved") return outcome.document;

    if (outcome.status === "not_saved") {
      const rule = parseBusinessRuleError(outcome.body ?? null);
      throw new Error(
        rule ? formatBusinessRuleError(rule) : (outcome.reason || "The server refused the receipt."),
      );
    }

    uncertainSavesStore.record({ key, kind, payload }, outcome);
    throw new Error(
      "The server never confirmed this receipt. Do not post it again — retry it from Failed saves.",
    );
  }

  /** The local rows are the server's answer, kept for the party ledger and the list. */
  private async mirrorCustomerReceipt(
    document: ServerDocument,
    tillId: string,
    input: { customer_id: string; customer_name: string; amount: number; payment_mode?: string; reference_no?: string; notes?: string; payment_date?: string },
  ): Promise<CustomerPaymentRecord> {
    const server = (document.raw ?? {}) as Record<string, any>;
    const now = Date.now();
    const amount = round2(Number(server.amount ?? input.amount));
    const customerId = String(server.customer_id ?? input.customer_id);

    const record: CustomerPaymentRecord = {
      id: tillId,
      server_id: String(server.id ?? document.id),
      payment_number: document.number ?? String(server.document_number ?? ""),
      customer_id: customerId,
      customer_name: server.customer?.name ?? input.customer_name,
      amount,
      payment_mode: (server.payment_mode ?? input.payment_mode ?? "Cash") as CustomerPaymentRecord["payment_mode"],
      reference_no: server.reference_no ?? input.reference_no,
      notes: server.notes ?? input.notes,
      payment_date: String(server.payment_date ?? input.payment_date ?? "").slice(0, 10),
      sync_state: "synced",
      created_at: now,
    };
    await sqliteStorage.insertRecord("customer_payments", tillId, record as unknown as Record<string, unknown>);

    const serverBalance = Number(server.new_balance);
    try {
      const cust = await partiesStore.getCustomerById(customerId);
      if (cust) {
        cust.outstanding_balance = Number.isFinite(serverBalance)
          ? round2(serverBalance)
          : round2(Math.max(0, Number(cust.outstanding_balance || 0) - amount));
        await partiesStore.upsertCustomer(cust);
      }
    } catch (_) {}

    await this.applyInvoiceAllocations(server.allocations);
    return record;
  }

  /** The bills the server actually settled, matched back to this till's mirror rows. */
  private async applyInvoiceAllocations(allocations: unknown): Promise<void> {
    if (!Array.isArray(allocations) || allocations.length === 0) return;
    const invoices = await sqliteStorage.findAll<any>("invoices");

    for (const row of allocations) {
      const serverId = Number((row as any)?.document_id);
      if (!Number.isFinite(serverId)) continue;

      const inv = invoices.find(
        (i) => Number(i.server_id) === serverId || (/^\d+$/.test(String(i.id)) && Number(i.id) === serverId),
      );
      if (!inv) continue;

      const paid = round2(Number(inv.paid_amount || 0) + Number((row as any).amount || 0));
      await sqliteStorage.insertRecord("invoices", inv.id, {
        ...inv,
        paid_amount: paid,
        payment_status: paid >= Number(inv.grand_total || 0) ? "paid" : paid > 0 ? "partially_paid" : "unpaid",
      });
    }
  }

  async getCustomerPayments(customerId?: string): Promise<CustomerPaymentRecord[]> {
    const all = await sqliteStorage.findAll<CustomerPaymentRecord>("customer_payments");
    return all
      .filter((p) => !customerId || p.customer_id === customerId)
      .sort((a, b) => b.created_at - a.created_at);
  }
}

export const customerCreditService = new CustomerCreditService();
