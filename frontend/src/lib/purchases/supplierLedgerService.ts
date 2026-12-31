import { storeToday } from "../dateTimeUtils";
import { partiesStore, type PartyMaster } from "../masters/partiesStore";
import { masterWriteKey, saveParty } from "../data/serverMasters";
import { readPartyLedger } from "../data/serverPartyLedger";
import { listStorePurchases, readStorePurchase } from "../data/serverPurchases";
import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";
import type { SaveOutcome, ServerDocument } from "../data/types";
import { round2 } from "../billing/billingCalculations";

/**
 * T3.4 / ONL-001 — what the store owes a supplier is the store's book.
 *
 * The directory, the statement, the ageing and the receipt all used to be read out of this
 * machine's copies of those rows, so a supplier added at the other counter was missing here, a
 * payment settled a bill this till had never seen, and every counter printed its own balance for
 * one account. Each of those four answers now comes from the door that owns it, and a store that
 * will not answer is an error the screen shows rather than an empty book.
 */

export interface SupplierMaster {
  id: string;
  name: string;
  phone?: string;
  gstin?: string;
  address?: string;
  state_code?: string;
  place_of_supply?: string;
  credit_period_days?: number;
  opening_balance?: number;
  outstanding_balance?: number;
  is_active: boolean;
  created_at?: number;
  updated_at?: number;
}

export interface SupplierLedgerEntry {
  id: string;
  party_id: string;
  party_type: "supplier" | "customer";
  entry_date: string;
  reference_type: "PURCHASE_BILL" | "PURCHASE_RETURN" | "SUPPLIER_PAYMENT" | "OPENING_BAL" | "JOURNAL";
  reference_id: string;
  reference_number: string;
  debit_amount: number; // Reduces liability (payments, returns)
  credit_amount: number; // Increases liability (purchases)
  running_balance: number;
  payment_mode?: string;
  notes?: string;
  created_at: number;
}

export interface SupplierAgeingSummary {
  supplier_id: string;
  supplier_name: string;
  phone?: string;
  gstin?: string;
  credit_period_days: number;
  total_outstanding: number;
  current: number; // 0 - credit_period
  days_1_30: number; // 1-30 days past due
  days_31_60: number; // 31-60 days past due
  days_61_90: number; // 61-90 days past due
  days_90_plus: number; // >90 days past due
}

/** The directory's supplier row, read as the purchase screens bill with it. */
function asSupplier(party: PartyMaster): SupplierMaster {
  return {
    id: party.id,
    name: party.name,
    phone: party.phone,
    gstin: party.gstin,
    address: party.address,
    state_code: party.state_code,
    place_of_supply: party.place_of_supply,
    credit_period_days: party.credit_period_days,
    opening_balance: party.opening_balance,
    outstanding_balance: party.outstanding_balance,
    is_active: party.is_active !== false,
  };
}

/** The statement door labels the voucher the way a printed statement reads. */
const VOUCHER_KIND: Record<string, SupplierLedgerEntry["reference_type"]> = {
  "Purchase Bill": "PURCHASE_BILL",
  "Debit Note": "PURCHASE_RETURN",
  Payment: "SUPPLIER_PAYMENT",
};

export class SupplierLedgerService {
  /**
   * The supplier directory is the store's party book. A store that will not answer throws: a picker
   * that answered "no suppliers" would send the cashier to quick-add a party the store already has.
   */
  async getAllSuppliers(): Promise<SupplierMaster[]> {
    const parties = await partiesStore.getPartiesByType("supplier");

    return parties
      .filter((party) => party.is_active !== false)
      .map(asSupplier)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async getSupplierById(id: string): Promise<SupplierMaster | null> {
    if (!id) return null;
    const wanted = String(id);

    return (await this.getAllSuppliers()).find((s) => s.id === wanted) ?? null;
  }

  /**
   * A supplier raised at the counter is filed with the store, which answers with its own row — the
   * id every later bill carries. The device's copy is only the cache the picker reads next.
   */
  async upsertSupplier(supplier: SupplierMaster): Promise<SupplierMaster> {
    const reply = await saveParty(
      {
        type: "supplier",
        name: supplier.name.trim(),
        phone: supplier.phone?.trim() || undefined,
        gstin: supplier.gstin?.trim().toUpperCase() || undefined,
        address: supplier.address?.trim() || undefined,
        state_code: supplier.state_code || undefined,
        opening_balance: supplier.opening_balance ?? 0,
        is_active: supplier.is_active ?? true,
        meta: { credit_period_days: supplier.credit_period_days ?? 30 },
      },
      // Only the store's own row id edits anything; a key this till invented is a new party.
      { id: /^\d+$/.test(String(supplier.id)) ? supplier.id : undefined, key: masterWriteKey("party") }
    );

    const server = (reply.raw ?? {}) as Record<string, unknown>;
    const saved: SupplierMaster = {
      ...supplier,
      id: String(reply.id),
      name: typeof server.name === "string" ? server.name : supplier.name,
      phone: typeof server.phone === "string" ? server.phone : supplier.phone,
      gstin: typeof server.gstin === "string" ? server.gstin : supplier.gstin,
      address: typeof server.address === "string" ? server.address : supplier.address,
      state_code: typeof server.state_code === "string" ? server.state_code : supplier.state_code,
      outstanding_balance:
        server.current_balance === undefined || server.current_balance === null
          ? supplier.outstanding_balance
          : round2(Number(server.current_balance)),
      is_active: server.is_active !== false,
      created_at: supplier.created_at ?? Date.now(),
      updated_at: Date.now(),
    };

    await partiesStore.upsertParty({ ...saved, type: "supplier" });

    return saved;
  }

  /**
   * ONL-001: the server files the payment — its number, the supplier's balance and the bills it
   * settles. The till keeps no ledger of its own to fold the answer back into.
   */
  async recordSupplierPayment(input: {
    supplier_id: string;
    supplier_name: string;
    payment_date: string;
    amount: number;
    payment_mode: "Cash" | "Bank Transfer" | "Cheque" | "UPI";
    reference_no?: string;
    purchase_id?: string;
    notes?: string;
  }): Promise<{ success: boolean; paymentId: string; paymentNumber: string; outstandingBalance: number | null }> {
    if (input.amount <= 0) throw new Error("Payment amount must be greater than 0");

    const paymentId = `spay_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
    const allocation = await this.resolvePurchaseAllocation(input.purchase_id, input.amount);

    const payload: Record<string, unknown> = {
      external_id: paymentId,
      supplier_id: input.supplier_id,
      amount: round2(input.amount),
      payment_mode: input.payment_mode,
      reference_no: input.reference_no,
      notes: input.notes,
      payment_date: input.payment_date,
      ...(allocation ? { allocations: [allocation] } : {}),
    };

    const document = await this.runPaymentCommand("payment.supplier", paymentId, payload);
    const server = (document.raw ?? {}) as Record<string, any>;
    const serverBalance = Number(server.new_balance);

    return {
      success: true,
      paymentId,
      paymentNumber: document.number ?? String(server.document_number ?? ""),
      outstandingBalance: Number.isFinite(serverBalance) ? round2(serverBalance) : null,
    };
  }

  /**
   * The bill the store allocates against is its own row, so the amount that still stands on it is
   * read there. The store refuses an allocation above what the bill owes, so the remainder of the
   * payment goes on account rather than being guessed at here.
   */
  private async resolvePurchaseAllocation(
    purchaseId: string | undefined,
    amount: number
  ): Promise<{ purchase_id: number; amount: number } | null> {
    if (!purchaseId) return null;

    const bill = await readStorePurchase(purchaseId);
    const serverId = Number(bill?.id);
    if (!Number.isFinite(serverId) || serverId <= 0) return null;

    const outstanding = round2(Math.max(0, Number(bill?.grand_total ?? 0) - Number(bill?.paid_amount ?? 0)));
    const applied = Math.min(round2(amount), outstanding);

    return applied > 0 ? { purchase_id: serverId, amount: applied } : null;
  }

  private async runPaymentCommand(
    kind: "payment.supplier",
    key: string,
    payload: Record<string, unknown>
  ): Promise<ServerDocument> {
    let outcome: SaveOutcome;
    try {
      outcome = await writeResolver.run({ key, kind, payload });
    } catch (error) {
      if (error instanceof SaveInProgressError) {
        throw new Error("A payment is already being saved. Wait for the server's answer.");
      }
      throw error;
    }

    if (outcome.status === "saved") return outcome.document;

    if (outcome.status === "not_saved") {
      const rule = parseBusinessRuleError(outcome.body ?? null);
      throw new Error(
        rule ? formatBusinessRuleError(rule) : (outcome.reason || "The server refused the payment.")
      );
    }

    uncertainSavesStore.record({ key, kind, payload }, outcome);
    throw new Error(
      "The server never confirmed this payment. Do not post it again — retry it from Failed saves."
    );
  }

  /**
   * The statement is the store's book, run from the balance the party was opened with. The till's
   * window only hides rows: the running balance the store sends already carries everything before
   * them, so a window that starts mid-month still opens on the right figure.
   */
  async getSupplierStatement(
    supplierId: string,
    startDate?: string,
    endDate?: string
  ): Promise<{
    supplier: SupplierMaster | null;
    entries: SupplierLedgerEntry[];
    summary: {
      openingBalance: number;
      totalPurchases: number;
      totalPayments: number;
      totalReturns: number;
      closingBalance: number;
    };
  }> {
    const statement = await readPartyLedger(supplierId);
    const party = statement.party;

    const supplier: SupplierMaster | null = party
      ? {
          id: party.id !== null ? String(party.id) : String(party.external_id ?? supplierId),
          name: party.name,
          phone: party.phone ?? undefined,
          gstin: party.gstin ?? undefined,
          credit_period_days: party.credit_period_days ?? undefined,
          opening_balance: party.opening_balance,
          outstanding_balance: party.current_balance,
          is_active: true,
        }
      : null;

    const entries: SupplierLedgerEntry[] = [];
    let openingForPeriod = statement.openingBalance;
    let totalPurchases = 0;
    let totalPayments = 0;
    let totalReturns = 0;

    statement.rows.forEach((row, index) => {
      const referenceType = VOUCHER_KIND[row.type] ?? "JOURNAL";
      const debit = round2(row.debit);
      const credit = round2(row.credit);
      const running = round2(row.runningBalance);

      if (endDate && row.date > endDate) return;

      if (startDate && row.date < startDate) {
        openingForPeriod = running;
        return;
      }

      if (referenceType === "PURCHASE_BILL") totalPurchases = round2(totalPurchases + credit);
      if (referenceType === "SUPPLIER_PAYMENT") totalPayments = round2(totalPayments + debit);
      if (referenceType === "PURCHASE_RETURN") totalReturns = round2(totalReturns + debit);

      entries.push({
        id: `stmt_${supplierId}_${index}`,
        party_id: String(supplierId),
        party_type: "supplier",
        entry_date: row.date,
        reference_type: referenceType,
        reference_id: row.docNumber,
        reference_number: row.docNumber,
        debit_amount: debit,
        credit_amount: credit,
        running_balance: running,
        notes: row.type,
        created_at: Date.parse(`${row.date}T00:00:00`) || 0,
      });
    });

    return {
      supplier,
      entries,
      summary: {
        openingBalance: round2(openingForPeriod),
        totalPurchases: round2(totalPurchases),
        totalPayments: round2(totalPayments),
        totalReturns: round2(totalReturns),
        closingBalance: entries.length > 0 ? entries[entries.length - 1].running_balance : round2(openingForPeriod),
      },
    };
  }

  /**
   * What is still owed, by age, from the store's inward register: the bill's grand total less what
   * the store says has been paid on it. A store that will not answer throws — an ageing list built
   * from nothing would tell the cashier the shop owes nobody.
   */
  async getSupplierAgeingAnalysis(asOfDate?: string): Promise<SupplierAgeingSummary[]> {
    const targetDate = asOfDate || storeToday();
    const [suppliers, bills, returns] = await Promise.all([
      this.getAllSuppliers(),
      listStorePurchases({ module: "purchases" }),
      listStorePurchases({ module: "purchase_returns" }),
    ]);

    const bySupplier = new Map<string, Record<string, any>[]>();
    for (const bill of bills) {
      if (String(bill.status ?? "").toLowerCase() === "cancelled") continue;

      const unpaid = round2(Math.max(0, Number(bill.grand_total ?? 0) - Number(bill.paid_amount ?? 0)));
      if (unpaid <= 0) continue;

      const key = String(bill.supplier_id ?? bill.supplier_name ?? "");
      const bucket = bySupplier.get(key);
      if (bucket) bucket.push(bill);
      else bySupplier.set(key, [bill]);
    }

    // Goods sent back come off the bill the note names; the rest off the supplier's oldest bill.
    const owedOn = (bill: Record<string, any>) =>
      round2(Math.max(0, Number(bill.grand_total ?? 0) - Number(bill.paid_amount ?? 0)));
    const due = new Map<Record<string, any>, number>();
    for (const rows of bySupplier.values()) {
      rows.sort((a, b) =>
        String(a.invoice_date ?? a.purchase_date ?? "").localeCompare(String(b.invoice_date ?? b.purchase_date ?? ""))
      );
      for (const bill of rows) due.set(bill, owedOn(bill));
    }
    const take = (bill: Record<string, any>, amount: number) => {
      const used = Math.min(due.get(bill) ?? 0, amount);
      due.set(bill, round2((due.get(bill) ?? 0) - used));
      return round2(amount - used);
    };
    const spare = new Map<string, number>();
    for (const note of returns) {
      if (String(note.status ?? "").toLowerCase() === "cancelled") continue;
      const key = String(note.supplier_id ?? note.supplier_name ?? "");
      let left = Math.abs(Number(note.grand_total ?? 0));
      for (const bill of bySupplier.get(key) ?? []) {
        const names = [bill.supplier_invoice_no, bill.invoice_number].filter(Boolean);
        if (names.includes(note.supplier_invoice_no)) left = take(bill, left);
      }
      spare.set(key, round2((spare.get(key) ?? 0) + left));
    }
    for (const [key, rows] of bySupplier) {
      let left = spare.get(key) ?? 0;
      for (const bill of rows) left = take(bill, left);
    }

    const named = new Map(suppliers.map((s) => [s.id, s]));
    const result: SupplierAgeingSummary[] = [];

    for (const [key, rows] of bySupplier) {
      const supplier = named.get(key);
      const creditDays = supplier?.credit_period_days || 30;

      let current = 0;
      let days1_30 = 0;
      let days31_60 = 0;
      let days61_90 = 0;
      let days90Plus = 0;

      for (const bill of rows) {
        const unpaid = due.get(bill) ?? 0;
        const billDate = String(bill.invoice_date ?? bill.purchase_date ?? "").slice(0, 10);
        const ageInDays = Math.floor(
          (Date.parse(`${targetDate}T00:00:00`) - Date.parse(`${billDate}T00:00:00`)) / 86_400_000
        );
        const overdueDays = Number.isFinite(ageInDays) ? ageInDays - creditDays : 0;

        if (overdueDays <= 0) current = round2(current + unpaid);
        else if (overdueDays <= 30) days1_30 = round2(days1_30 + unpaid);
        else if (overdueDays <= 60) days31_60 = round2(days31_60 + unpaid);
        else if (overdueDays <= 90) days61_90 = round2(days61_90 + unpaid);
        else days90Plus = round2(days90Plus + unpaid);
      }

      result.push({
        supplier_id: key,
        supplier_name: supplier?.name ?? String(rows[rows.length - 1]?.supplier_name ?? "Supplier"),
        phone: supplier?.phone,
        gstin: supplier?.gstin,
        credit_period_days: creditDays,
        total_outstanding: round2(current + days1_30 + days31_60 + days61_90 + days90Plus),
        current: round2(current),
        days_1_30: round2(days1_30),
        days_31_60: round2(days31_60),
        days_61_90: round2(days61_90),
        days_90_plus: round2(days90Plus),
      });
    }

    return result
      .filter((row) => row.total_outstanding > 0)
      .sort((a, b) => b.total_outstanding - a.total_outstanding);
  }
}

export const supplierLedgerService = new SupplierLedgerService();
