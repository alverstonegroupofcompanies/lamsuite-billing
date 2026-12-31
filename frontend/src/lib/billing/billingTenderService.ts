import { readPaymentReferenceUsage, type PaymentReferenceUsage } from "../data/serverTender";
import { TransportError } from "../data/transport";
import type { PaymentSettingsConfig, PaymentModeConfig } from "../settings/companySettingsService";

/**
 * T3.2 — the till's tender maths and the rules a settlement must satisfy.
 *
 * What a reference is worth is the store's fact, not this machine's: whether a
 * cheque or UTR is already in the book is asked of the server, which sees every
 * counter's takings. The bill itself, its tender lines and any hold are filed by
 * that server, never written down here.
 */

export interface PaymentTenderLine {
  id?: string;
  mode: "Cash" | "UPI" | "Card" | "Bank Transfer" | "Cheque" | "Wallet" | "Gift Voucher" | "Credit" | string;
  amount: number;
  /** What the customer actually handed over; `amount` is what the bill kept. */
  tendered_amount?: number;
  change_amount?: number;
  reference_no?: string;
  reference?: string;
  status?: "received" | "pending_clearance" | "cleared" | "bounced" | "refunded";
  card_last_four?: string;
  card_network?: string;
  bank_name?: string;
  cheque_date?: string;
  payer_vpa?: string;
  notes?: string;
  extra_fields?: {
    card_last_four?: string;
    card_network?: string;
    bank_name?: string;
    cheque_date?: string;
    payer_vpa?: string;
    notes?: string;
    gift_card_code?: string;
  };
}

export interface InvoicePaymentRecord {
  id: string;
  invoice_id: string;
  store_id?: string;
  counter_id?: string;
  counter_code?: string;
  shift_id?: string;
  payment_mode: string;
  amount: number;
  tendered_amount?: number;
  change_amount?: number;
  reference_no?: string;
  status: "received" | "pending_clearance" | "cleared" | "bounced" | "refunded";
  extra_fields?: string; // JSON
  notes?: string;
  received_by?: string;
  created_at: number;
  updated_at: number;
}

export interface TenderCalculationResult {
  totalPaid: number;
  totalTendered: number;
  cashAmount: number;
  nonCashAmount: number;
  creditAmount: number;
  balanceDue: number;
  balanceRemaining: number;
  changeDue: number;
  isFullyPaid: boolean;
  hasNonCashOverpayment: boolean;
  nonCashOverpaid: boolean;
  statusBadge: {
    text: string;
    type: "fully_paid" | "remaining" | "change" | "error";
  };
}

/** A tender line read the way the server reads it: kept, handed over, given back. */
export interface SettledTenderLine extends PaymentTenderLine {
  amount: number;
  tendered_amount: number;
  change_amount: number;
}

export interface SettledTenders {
  lines: SettledTenderLine[];
  paid: number;
  credit: number;
  cash: number;
  digital: number;
  changeDue: number;
  balanceDue: number;
  hasNonCashOverpayment: boolean;
}

export interface TenderValidationDeps {
  referenceUsage?: (reference: string) => Promise<PaymentReferenceUsage>;
}

const money = (value: unknown): number =>
  Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;

const modeKey = (mode: string): string => (mode || "").trim().toUpperCase();

const isCashMode = (mode: string): boolean => modeKey(mode) === "CASH";

const isCreditMode = (mode: string): boolean =>
  modeKey(mode) === "CREDIT" || modeKey(mode) === "UDHARI";

/**
 * The amounts a customer is likely to hand over for `due`: the exact figure, then
 * the next round sums above it. Each is the whole cash received, not an add-on.
 */
export function cashSuggestions(due: number): number[] {
  const exact = money(due);
  if (exact <= 0) return [];
  const rounded = [10, 50, 100, 500, 2000].map((step) => Math.ceil(exact / step) * step);
  return Array.from(new Set([exact, ...rounded]));
}

export class BillingTenderService {

  /**
   * Precise tender calculation adhering to Indian Retail & Cash Drawer Rules:
   * 1. Payment lines are exact to the paisa.
   * 2. Cash tendered can exceed the amount due, producing Change Due.
   * 3. Change is calculated strictly from the Cash line. Non-cash lines (UPI, Card, Bank)
   *    can never produce change or exceed what is due.
   */
  calculateTenderBalance(grandTotal: number, payments: PaymentTenderLine[]): TenderCalculationResult {
    const roundedGrandTotal = Math.round(((Number(grandTotal) || 0) + Number.EPSILON) * 100) / 100;

    let totalTendered = 0;
    let cashAmount = 0;
    let nonCashAmount = 0;
    let creditAmount = 0;

    for (const p of payments) {
      const amt = Math.max(money(p.amount), money(p.tendered_amount ?? p.amount));
      if (amt <= 0) continue;
      totalTendered += amt;

      const upper = modeKey(p.mode);
      if (upper === "CASH") {
        cashAmount += amt;
      } else if (upper === "CREDIT" || upper === "UDHARI") {
        creditAmount += amt;
      } else {
        nonCashAmount += amt;
      }
    }

    totalTendered = Math.round((totalTendered + Number.EPSILON) * 100) / 100;
    cashAmount = Math.round((cashAmount + Number.EPSILON) * 100) / 100;
    nonCashAmount = Math.round((nonCashAmount + Number.EPSILON) * 100) / 100;
    creditAmount = Math.round((creditAmount + Number.EPSILON) * 100) / 100;

    // Check non-cash overpayment rule: Non-cash lines alone or combined must not exceed total due
    const nonCashTotal = Math.round((nonCashAmount + creditAmount + Number.EPSILON) * 100) / 100;
    const hasNonCashOverpayment = nonCashTotal > roundedGrandTotal;

    let changeDue = 0;
    if (totalTendered > roundedGrandTotal) {
      const excess = Math.round((totalTendered - roundedGrandTotal + Number.EPSILON) * 100) / 100;
      if (excess <= cashAmount) {
        changeDue = excess;
      } else {
        // Cash didn't cover the entire excess -> non-cash overpayment
        changeDue = cashAmount;
      }
    }

    const effectivePaid = Math.round((totalTendered - changeDue + Number.EPSILON) * 100) / 100;
    const balanceDue = Math.max(0, Math.round((roundedGrandTotal - effectivePaid + Number.EPSILON) * 100) / 100);
    const isFullyPaid = balanceDue <= 0.001 && !hasNonCashOverpayment;

    let statusBadge: TenderCalculationResult["statusBadge"] = {
      text: `${balanceDue.toFixed(2)} remaining`,
      type: "remaining",
    };

    if (hasNonCashOverpayment) {
      statusBadge = {
        text: "Non-cash tender exceeds bill amount",
        type: "error",
      };
    } else if (isFullyPaid && changeDue > 0) {
      statusBadge = {
        text: `Change due ₹${changeDue.toFixed(2)}`,
        type: "change",
      };
    } else if (isFullyPaid) {
      statusBadge = {
        text: "Fully paid",
        type: "fully_paid",
      };
    } else {
      statusBadge = {
        text: `₹${balanceDue.toFixed(2)} remaining`,
        type: "remaining",
      };
    }

    return {
      totalPaid: effectivePaid,
      totalTendered,
      cashAmount,
      nonCashAmount,
      creditAmount,
      balanceDue,
      balanceRemaining: balanceDue,
      changeDue,
      isFullyPaid,
      hasNonCashOverpayment,
      nonCashOverpaid: hasNonCashOverpayment,
      statusBadge,
    };
  }

  /**
   * PAY-02: turn what the cashier keyed into what the bill keeps.
   *
   * Mirrors the server's TenderSettlementService so an offline bill and the
   * invoice the server files for it cannot disagree: non-cash and credit
   * apply in full, cash fills only what is still owed and the rest goes back
   * as change. Sending the settled lines onward is idempotent — a line that
   * already names its `tendered_amount` settles to itself.
   */
  settleTenders(grandTotal: number, payments: PaymentTenderLine[]): SettledTenders {
    const grand = money(grandTotal);
    const explicit = payments.some((p) => p.tendered_amount !== undefined);

    const draft = payments
      .map((line) => {
        const amount = money(line.amount);
        return {
          line,
          amount,
          tendered: explicit ? Math.max(amount, money(line.tendered_amount ?? amount)) : amount,
        };
      })
      .filter((d) => d.tendered > 0);

    let cashTendered = 0;
    let nonCashTendered = 0;
    let creditTendered = 0;

    for (const d of draft) {
      if (isCreditMode(d.line.mode)) creditTendered += d.tendered;
      else if (isCashMode(d.line.mode)) cashTendered += d.tendered;
      else nonCashTendered += d.tendered;
    }

    const hasNonCashOverpayment = money(nonCashTendered + creditTendered) > grand;

    let remaining = Math.max(0, money(grand - money(nonCashTendered) - money(creditTendered)));
    let paid = 0;
    let cash = 0;
    let digital = 0;
    let changeDue = 0;

    const lines: SettledTenderLine[] = draft.map((d) => {
      const credit = isCreditMode(d.line.mode);
      let applied = d.tendered;
      let change = 0;

      if (!credit && isCashMode(d.line.mode)) {
        applied = money(Math.min(d.tendered, remaining));
        change = money(d.tendered - applied);
        remaining = money(remaining - applied);
      }

      if (!credit) {
        paid = money(paid + applied);
        if (isCashMode(d.line.mode)) cash = money(cash + applied);
        else digital = money(digital + applied);
      }
      changeDue = money(changeDue + change);

      return { ...d.line, amount: applied, tendered_amount: money(d.tendered), change_amount: change };
    });

    const credit = money(creditTendered);
    const balanceDue = Math.max(0, money(grand - paid - credit));

    return {
      lines,
      paid,
      credit,
      cash,
      digital,
      changeDue,
      balanceDue,
      hasNonCashOverpayment,
    };
  }

  /**
   * Auto-fill the remaining balance into a payment line or calculate what remains.
   */
  calculateRemainderForLine(grandTotal: number, payments: PaymentTenderLine[], lineIndex: number): number {
    const roundedGrandTotal = Math.round(((Number(grandTotal) || 0) + Number.EPSILON) * 100) / 100;
    let sumOthers = 0;

    payments.forEach((p, idx) => {
      if (idx !== lineIndex) {
        sumOthers += Math.round(((Number(p.amount) || 0) + Number.EPSILON) * 100) / 100;
      }
    });

    const remainder = Math.max(0, Math.round((roundedGrandTotal - sumOthers + Number.EPSILON) * 100) / 100);
    return remainder;
  }

  /**
   * Split the bill evenly across multiple modes (e.g. 50/50 split).
   * Allocates any odd paisa to the first line so sum strictly equals grandTotal.
   */
  splitEvenly(grandTotal: number, modes: string[] = ["Cash", "UPI"]): PaymentTenderLine[] {
    const totalPaisa = Math.round(((Number(grandTotal) || 0) + Number.EPSILON) * 100);
    const count = Math.max(1, modes.length);
    const basePaisa = Math.floor(totalPaisa / count);
    const remainderPaisa = totalPaisa % count;

    return modes.map((mode, idx) => {
      const linePaisa = basePaisa + (idx === 0 ? remainderPaisa : 0);
      return {
        id: `pay_${Date.now()}_${idx}`,
        mode,
        amount: Math.round(linePaisa) / 100,
        status: "received",
      };
    });
  }

  /**
   * Synchronize in-progress typed tender inputs into tender lines.
   * Ensures rapid finalize (Ctrl+S / Save click) commits unblurred input values.
   */
  syncInProgressTenderInput(
    tenders: PaymentTenderLine[],
    activeIndex: number,
    inProgressValue: string | number | null | undefined
  ): PaymentTenderLine[] {
    if (inProgressValue === null || inProgressValue === undefined || inProgressValue === "") {
      return tenders;
    }
    const parsedAmount = typeof inProgressValue === "number" ? inProgressValue : parseFloat(inProgressValue);
    if (isNaN(parsedAmount) || parsedAmount < 0) {
      return tenders;
    }

    if (activeIndex >= 0 && activeIndex < tenders.length) {
      return tenders.map((t, idx) => (idx === activeIndex ? { ...t, amount: parsedAmount } : t));
    } else if (tenders.length === 0) {
      return [{ id: `pay_${Date.now()}_0`, mode: "Cash", amount: parsedAmount, status: "received" }];
    }
    return tenders;
  }

  /** The store's answer about one reference, or null when the store is unreachable. */
  private async referenceUsage(
    reference: string,
    deps: TenderValidationDeps
  ): Promise<PaymentReferenceUsage | null> {
    try {
      return await (deps.referenceUsage ?? ((ref) => readPaymentReferenceUsage(ref))) (reference);
    } catch (error) {
      if (error instanceof TransportError) return null;
      throw error;
    }
  }

  /**
   * Validate payment lines before final checkout.
   *
   * `deps.referenceUsage` stands in for the store's answer about a reference, so
   * a test can hand it a bill taken in at another counter. When the store cannot
   * be reached the settlement still validates: the pre-check only warns early,
   * and the server itself refuses a reused reference when the bill is filed.
   */
  async validatePaymentLines(
    grandTotal: number,
    payments: PaymentTenderLine[],
    customer: {
      id?: string;
      name?: string;
      credit_limit?: number;
      current_balance?: number;
      outstanding_balance?: number;
    } | null,
    settings?: PaymentSettingsConfig,
    deps: TenderValidationDeps = {}
  ): Promise<{
    valid: boolean;
    error?: string;
    warning?: string;
    focusIndex?: number;
    focusField?: "amount" | "reference_no";
  }> {
    if (!payments || payments.length === 0) {
      return { valid: false, error: "At least one payment line is required." };
    }

    let warning: string | undefined;

    const calc = this.calculateTenderBalance(grandTotal, payments);

    if (calc.hasNonCashOverpayment) {
      return {
        valid: false,
        error: "Non-cash payments (UPI, Card, Bank) cannot exceed the amount due. Change can only be returned for Cash.",
      };
    }

    if (!calc.isFullyPaid) {
      return {
        valid: false,
        error: `Bill is not fully settled. ₹${calc.balanceDue.toFixed(2)} remaining. Add a payment line or allocate remainder to Credit.`,
      };
    }

    // Credit rules apply to the aggregate credit portion so that splitting
    // the udhari across several tender lines cannot bypass the limit check.
    if (calc.creditAmount > 0) {
      const firstCreditIdx = payments.findIndex(
        (p) => ["CREDIT", "UDHARI"].includes((p.mode || "").trim().toUpperCase())
      );
      const isWalkIn = !customer?.id || !customer?.name || customer.name.toLowerCase().includes("walk-in");
      if (isWalkIn) {
        return {
          valid: false,
          error: "Credit (Udhari) sale is not allowed for Walk-in Customers. Please select a registered customer.",
          focusIndex: firstCreditIdx >= 0 ? firstCreditIdx : undefined,
        };
      }

      const creditLimit = Number(customer?.credit_limit) || 0;
      if (creditLimit > 0) {
        // Local party records store the ledger balance in outstanding_balance
        // (server current_balance is mapped into it on sync), so fall back to it.
        const currentBal = Number(customer?.current_balance ?? customer?.outstanding_balance) || 0;
        const newBal = currentBal + calc.creditAmount;
        if (newBal > creditLimit) {
          const msg = `Credit limit exceeded! Customer's limit is ₹${creditLimit.toFixed(2)}, new balance would be ₹${newBal.toFixed(2)}.`;
          const policy = settings?.creditPolicy;
          if (policy === "allow_with_limit") {
            // cashier override: proceed silently
          } else if (policy === "block_on_exceed" || (policy as string) === "block") {
            return { valid: false, error: msg, focusIndex: firstCreditIdx >= 0 ? firstCreditIdx : undefined };
          } else {
            warning = msg;
          }
        }
      }
    }

    // Verify each line's amount and references
    for (let i = 0; i < payments.length; i++) {
      const line = payments[i];
      const amt = Number(line.amount) || 0;
      if (amt <= 0) {
        return {
          valid: false,
          error: `Line ${i + 1} (${line.mode}): Payment amount must be greater than zero.`,
          focusIndex: i,
          focusField: "amount",
        };
      }

      // Mode configuration & Reference rules
      if (settings?.modes) {
        const modeKey = line.mode.toLowerCase().replace(/[^a-z0-9]/g, "_");
        const cfg = settings.modes.find((m) => m.id === modeKey || m.name.toLowerCase() === line.mode.toLowerCase());

        if (cfg) {
          const ref = (line.reference_no || "").trim();

          if (cfg.referenceRequirement === "required" && !ref) {
            return {
              valid: false,
              error: `${cfg.referenceLabel || line.mode + " Reference"} is required for ${line.mode}.`,
              focusIndex: i,
              focusField: "reference_no",
            };
          }

          if (ref) {
            if (cfg.referenceMinLength && ref.length < cfg.referenceMinLength) {
              return {
                valid: false,
                error: `${cfg.referenceLabel || "Reference"} must be at least ${cfg.referenceMinLength} characters.`,
                focusIndex: i,
                focusField: "reference_no",
              };
            }
            if (cfg.referenceMaxLength && ref.length > cfg.referenceMaxLength) {
              return {
                valid: false,
                error: `${cfg.referenceLabel || "Reference"} cannot exceed ${cfg.referenceMaxLength} characters.`,
                focusIndex: i,
                focusField: "reference_no",
              };
            }
            if (cfg.referenceRegex) {
              try {
                const reg = new RegExp(cfg.referenceRegex);
                if (!reg.test(ref)) {
                  return {
                    valid: false,
                    error: `Invalid format for ${cfg.referenceLabel || "Reference"}.`,
                    focusIndex: i,
                    focusField: "reference_no",
                  };
                }
              } catch {
                // Ignore regex parse errors
              }
            }

            // Duplicate check — the store's book, not this till's copy of it.
            if (cfg.duplicateCheck && cfg.duplicateCheck !== "off") {
              const usage = await this.referenceUsage(ref, deps);
              const taken = usage?.used_by[0];
              if (usage?.used && taken) {
                const dupMsg = `Reference '${ref}' was already taken in on ${taken.invoice_number} (${taken.status}).`;
                if (cfg.duplicateCheck === "block") {
                  return { valid: false, error: dupMsg, focusIndex: i, focusField: "reference_no" };
                } else if (cfg.duplicateCheck === "warn") {
                  warning = dupMsg;
                }
              }
            }
          }
        }
      }
    }

    return { valid: true, warning };
  }
}

export const billingTenderService = new BillingTenderService();
