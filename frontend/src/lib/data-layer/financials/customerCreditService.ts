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
  created_at: number;
}

export class CustomerCreditService {
  /**
   * ONL-001: the server files the receipt — its number, the customer's balance and
   * the bills it settles. The till keeps no copy of the receipt or of the settled
   * bills; it only takes the server's answer back onto the party it holds.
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
    return this.recordFromAnswer(document, id, input);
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

  /** T3.6: the receipt is the server's answer; the till keeps it in memory only. */
  private async recordFromAnswer(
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
      created_at: now,
    };

    // The party's balance is the store's answer; the till folds it onto its copy
    // so the next credit sale checks the same number the store holds.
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

    return record;
  }
}

export const customerCreditService = new CustomerCreditService();
