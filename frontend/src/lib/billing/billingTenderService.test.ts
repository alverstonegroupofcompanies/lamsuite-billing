import { afterEach, describe, it, expect, beforeEach, vi } from "vitest";
import { billingTenderService, type PaymentTenderLine } from "./billingTenderService";
import { TransportError } from "../data/transport";
import type { PaymentSettingsConfig } from "../settings/companySettingsService";

describe("Billing Tender (POS-005, POS-006, Split Payments)", () => {
  // Nothing in this module may reach a machine or a network of its own; a test
  // that wants the store's answer injects it as `referenceUsage`.
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("offline");
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("Split Tender Payments & Live Totals", () => {
    it("handles multi-mode split tender (Cash + UPI) matching grand total to the exact paisa", () => {
      const grandTotal = 1224.50;
      const payments: PaymentTenderLine[] = [
        { mode: "Cash", amount: 500.00 },
        { mode: "UPI", amount: 724.50, reference_no: "UPI_TXN_99182" },
      ];

      const res = billingTenderService.calculateTenderBalance(grandTotal, payments);
      expect(res.totalPaid).toBe(1224.50);
      expect(res.balanceDue).toBe(0);
      expect(res.balanceRemaining).toBe(0);
      expect(res.changeDue).toBe(0);
      expect(res.isFullyPaid).toBe(true);
      expect(res.hasNonCashOverpayment).toBe(false);
      expect(res.statusBadge.type).toBe("fully_paid");
    });

    it("calculates cash change strictly from Cash tender lines", () => {
      const grandTotal = 850.00;
      const payments: PaymentTenderLine[] = [
        { mode: "Cash", amount: 1000.00 },
      ];

      const res = billingTenderService.calculateTenderBalance(grandTotal, payments);
      expect(res.totalTendered).toBe(1000.00);
      expect(res.totalPaid).toBe(850.00);
      expect(res.changeDue).toBe(150.00);
      expect(res.isFullyPaid).toBe(true);
      expect(res.hasNonCashOverpayment).toBe(false);
      expect(res.statusBadge.text).toContain("Change due ₹150.00");
    });

    it("allows cash overpayment with split payment (Cash change returned while UPI is exact)", () => {
      const grandTotal = 1200.00;
      // Customer pays 500 UPI and hands 1000 cash (total tendered = 1500)
      const payments: PaymentTenderLine[] = [
        { mode: "UPI", amount: 500.00, reference_no: "UTR987654321012" },
        { mode: "Cash", amount: 1000.00 },
      ];

      const res = billingTenderService.calculateTenderBalance(grandTotal, payments);
      expect(res.totalTendered).toBe(1500.00);
      expect(res.totalPaid).toBe(1200.00);
      expect(res.changeDue).toBe(300.00);
      expect(res.isFullyPaid).toBe(true);
      expect(res.hasNonCashOverpayment).toBe(false);
    });

    it("blocks non-cash overpayment where UPI or Card exceeds invoice total", () => {
      const grandTotal = 500.00;
      const payments: PaymentTenderLine[] = [
        { mode: "UPI", amount: 600.00, reference_no: "UTR123456789012" },
      ];

      const res = billingTenderService.calculateTenderBalance(grandTotal, payments);
      expect(res.hasNonCashOverpayment).toBe(true);
      expect(res.isFullyPaid).toBe(false);
      expect(res.statusBadge.type).toBe("error");
    });

    it("identifies remaining balance for customer credit ledger", () => {
      const grandTotal = 1000;
      const payments: PaymentTenderLine[] = [{ mode: "Cash", amount: 400 }];

      const res = billingTenderService.calculateTenderBalance(grandTotal, payments);
      expect(res.totalPaid).toBe(400);
      expect(res.balanceDue).toBe(600);
      expect(res.balanceRemaining).toBe(600);
      expect(res.isFullyPaid).toBe(false);
    });

    it("calculates exact remainder for a line", () => {
      const grandTotal = 1500.75;
      const payments: PaymentTenderLine[] = [
        { mode: "Cash", amount: 500.25 },
        { mode: "UPI", amount: 0 },
      ];

      const remainder = billingTenderService.calculateRemainderForLine(grandTotal, payments, 1);
      expect(remainder).toBe(1000.50);
    });

    it("splits evenly across modes allocating any odd paisa to the first line", () => {
      const grandTotal = 100.05;
      const split = billingTenderService.splitEvenly(grandTotal, ["Cash", "UPI"]);

      expect(split.length).toBe(2);
      expect(split[0].mode).toBe("Cash");
      expect(split[0].amount).toBe(50.03);
      expect(split[1].mode).toBe("UPI");
      expect(split[1].amount).toBe(50.02);

      // Verify exact sum matches to the paisa
      const sum = Math.round((split[0].amount + split[1].amount) * 100) / 100;
      expect(sum).toBe(100.05);
    });
  });

  describe("Payment Lines Validation (Exact Paisa, Credit Rules, References)", () => {
    const mockSettings: PaymentSettingsConfig = {
      enableDynamicUpiQr: true,
      enableQuickDenominations: true,
      creditPolicy: "block",
      modes: [
        {
          id: "cash",
          name: "Cash",
          enabled: true,
          referenceRequirement: "off",
          referenceLabel: "N/A",
          duplicateCheck: "off",
        },
        {
          id: "upi",
          name: "UPI",
          enabled: true,
          referenceRequirement: "required",
          referenceLabel: "UPI Transaction ID / UTR",
          referencePlaceholder: "12-digit UTR",
          referenceRegex: "^[0-9A-Za-z]{6,35}$",
          referenceMinLength: 6,
          referenceMaxLength: 35,
          duplicateCheck: "warn",
        },
        {
          id: "credit",
          name: "Credit",
          enabled: true,
          referenceRequirement: "off",
          referenceLabel: "N/A",
          duplicateCheck: "off",
        },
      ],
    };

    it("fails validation when payment lines sum does not match grand total (1 paisa mismatch)", async () => {
      const grandTotal = 100.00;
      const payments: PaymentTenderLine[] = [
        { mode: "Cash", amount: 50.00 },
        { mode: "Cash", amount: 49.99 }, // 1 paisa short
      ];

      const res = await billingTenderService.validatePaymentLines(grandTotal, payments, null, mockSettings);
      expect(res.valid).toBe(false);
      expect(res.error).toContain("₹0.01 remaining");
    });

    it("fails validation when a required reference is missing", async () => {
      const grandTotal = 500.00;
      const payments: PaymentTenderLine[] = [
        { mode: "UPI", amount: 500.00, reference_no: "" }, // UPI requires reference in mockSettings
      ];

      const res = await billingTenderService.validatePaymentLines(grandTotal, payments, null, mockSettings);
      expect(res.valid).toBe(false);
      expect(res.error).toContain("is required for UPI");
      expect(res.focusIndex).toBe(0);
    });

    it("fails validation when reference regex format is violated", async () => {
      const grandTotal = 500.00;
      const payments: PaymentTenderLine[] = [
        { mode: "UPI", amount: 500.00, reference_no: "AB" }, // Less than 6 chars min length
      ];

      const res = await billingTenderService.validatePaymentLines(grandTotal, payments, null, mockSettings);
      expect(res.valid).toBe(false);
      expect(res.error).toContain("UPI Transaction ID / UTR must be at least 6 characters");
    });

    it("passes validation with valid reference format", async () => {
      const grandTotal = 500.00;
      const payments: PaymentTenderLine[] = [
        { mode: "UPI", amount: 500.00, reference_no: "UTR987654321012" },
      ];

      const res = await billingTenderService.validatePaymentLines(grandTotal, payments, null, mockSettings);
      expect(res.valid).toBe(true);
    });

    it("blocks credit (Udhari) tender for walk-in customer", async () => {
      const grandTotal = 750.00;
      const payments: PaymentTenderLine[] = [
        { mode: "Cash", amount: 250.00 },
        { mode: "Credit", amount: 500.00 },
      ];

      // No named customer
      const res = await billingTenderService.validatePaymentLines(grandTotal, payments, null, mockSettings);
      expect(res.valid).toBe(false);
      expect(res.error).toContain("Credit (Udhari) sale is not allowed for Walk-in Customers");
    });

    it("allows credit tender for named customer within credit limit", async () => {
      const grandTotal = 750.00;
      const payments: PaymentTenderLine[] = [
        { mode: "Cash", amount: 250.00 },
        { mode: "Credit", amount: 500.00 },
      ];

      const customer = {
        id: "cust_123",
        name: "Rahul Sharma",
        credit_limit: 2000.00,
        current_balance: 300.00,
      };

      const res = await billingTenderService.validatePaymentLines(grandTotal, payments, customer, mockSettings);
      expect(res.valid).toBe(true);
    });

    it("blocks credit tender when customer credit limit is exceeded and store policy is 'block'", async () => {
      const grandTotal = 750.00;
      const payments: PaymentTenderLine[] = [
        { mode: "Credit", amount: 750.00 },
      ];

      const customer = {
        id: "cust_123",
        name: "Rahul Sharma",
        credit_limit: 1000.00,
        current_balance: 500.00, // 500 + 750 = 1250 > 1000
      };

      const res = await billingTenderService.validatePaymentLines(grandTotal, payments, customer, mockSettings);
      expect(res.valid).toBe(false);
      expect(res.error).toContain("Credit limit exceeded");
    });

    it("permits credit tender with warning when store policy is 'warn'", async () => {
      const grandTotal = 750.00;
      const payments: PaymentTenderLine[] = [
        { mode: "Credit", amount: 750.00 },
      ];

      const customer = {
        id: "cust_123",
        name: "Rahul Sharma",
        credit_limit: 1000.00,
        current_balance: 500.00,
      };

      const warnSettings: PaymentSettingsConfig = {
        ...mockSettings,
        creditPolicy: "warn",
      };

      const res = await billingTenderService.validatePaymentLines(grandTotal, payments, customer, warnSettings);
      expect(res.valid).toBe(true);
      expect(res.warning).toContain("Credit limit exceeded");
    });

    it("uses outstanding_balance when the locally synced customer has no current_balance", async () => {
      const grandTotal = 750.00;
      const payments: PaymentTenderLine[] = [
        { mode: "Credit", amount: 750.00 },
      ];

      // Server-synced party records persist the ledger balance as outstanding_balance
      const customer = {
        id: "cust_456",
        name: "Dr. Ananya Sharma",
        credit_limit: 5000.00,
        outstanding_balance: 6200.00,
      };

      const res = await billingTenderService.validatePaymentLines(grandTotal, payments, customer, mockSettings);
      expect(res.valid).toBe(false);
      expect(res.error).toContain("Credit limit exceeded");
    });

    it("aggregates split credit lines before checking the credit limit", async () => {
      const grandTotal = 800.00;
      const payments: PaymentTenderLine[] = [
        { mode: "Credit", amount: 400.00 },
        { mode: "Credit", amount: 400.00 },
      ];

      const customer = {
        id: "cust_123",
        name: "Rahul Sharma",
        credit_limit: 1000.00,
        outstanding_balance: 500.00, // 500 + 800 = 1300 > 1000
      };

      const res = await billingTenderService.validatePaymentLines(grandTotal, payments, customer, mockSettings);
      expect(res.valid).toBe(false);
      expect(res.error).toContain("Credit limit exceeded");
      expect(res.focusIndex).toBe(0);
    });

    it("does not warn on limit breach when store policy is 'allow_with_limit'", async () => {      const grandTotal = 750.00;
      const payments: PaymentTenderLine[] = [
        { mode: "Credit", amount: 750.00 },
      ];

      const customer = {
        id: "cust_123",
        name: "Rahul Sharma",
        credit_limit: 1000.00,
        outstanding_balance: 500.00,
      };

      const allowSettings: PaymentSettingsConfig = {
        ...mockSettings,
        creditPolicy: "allow_with_limit",
      };

      const res = await billingTenderService.validatePaymentLines(grandTotal, payments, customer, allowSettings);
      expect(res.valid).toBe(true);
      expect(res.warning).toBeUndefined();
    });
  });

  /**
   * T3.2: a reference is checked against the store's book, not the bills sitting on
   * this machine, and a cart held at this counter is the server's record (see
   * `lib/data/serverHeldBills`), so this module keeps no list of its own.
   */
  describe("Tender references come from the store", () => {
    const chequeSettings: PaymentSettingsConfig = {
      enableDynamicUpiQr: false,
      enableQuickDenominations: true,
      creditPolicy: "block",
      modes: [
        {
          id: "cheque",
          name: "Cheque",
          enabled: true,
          referenceRequirement: "required",
          referenceLabel: "Cheque no.",
          duplicateCheck: "block",
        },
      ],
    };

    const warnSettings: PaymentSettingsConfig = {
      ...chequeSettings,
      modes: [{ ...chequeSettings.modes[0], duplicateCheck: "warn" }],
    };

    const chequeTender: PaymentTenderLine[] = [{ mode: "Cheque", amount: 500, reference_no: "CHQ-90091" }];

    it("refuses a reference the store already took in", async () => {
      const asked: string[] = [];
      const res = await billingTenderService.validatePaymentLines(500, chequeTender, null, chequeSettings, {
        referenceUsage: async (reference) => {
          asked.push(reference);
          return {
            used: true,
            used_by: [
              {
                reference_no: reference,
                status: "received",
                invoice_number: "INV/2627/000012",
                invoice_date: "2026-12-05",
                amount: 500,
              },
            ],
          };
        },
      });

      expect(asked).toEqual(["CHQ-90091"]);
      expect(res.valid).toBe(false);
      expect(res.error).toContain("INV/2627/000012");
      expect(res.focusField).toBe("reference_no");
    });

    it("warns but settles when the policy only warns", async () => {
      const res = await billingTenderService.validatePaymentLines(500, chequeTender, null, warnSettings, {
        referenceUsage: async () => ({
          used: true,
          used_by: [
            {
              reference_no: "CHQ-90091",
              status: "cleared",
              invoice_number: "INV/2627/000009",
              invoice_date: "2026-12-04",
              amount: 500,
            },
          ],
        }),
      });

      expect(res.valid).toBe(true);
      expect(res.warning).toContain("INV/2627/000009");
    });

    it("settles on its own rules when the store cannot be reached", async () => {
      const res = await billingTenderService.validatePaymentLines(500, chequeTender, null, chequeSettings, {
        referenceUsage: async () => {
          throw new TransportError("The server could not be reached.");
        },
      });

      expect(res).toEqual({ valid: true, warning: undefined });
    });

    it("keeps no list of held carts of its own", async () => {
      const mod = await import("./billingTenderService");
      const service = mod.billingTenderService as unknown as Record<string, unknown>;

      for (const name of ["holdBill", "listHeldBills", "recallBill", "clearHeldBills", "migrateLegacyInvoices"]) {
        expect(service[name]).toBeUndefined();
      }
    });
  });

  describe("In-Progress Tender Input Synchronization (Rapid Finalize without Blur)", () => {
    it("synchronizes in-progress typed tender amount for rapid finalize without manual input blur", async () => {
      const grandTotal = 1000.00;
      // Stale state in React before input blur: Line 0 has 500 (UPI), Line 1 has old amount 200 (Cash)
      const staleTenders: PaymentTenderLine[] = [
        { mode: "UPI", amount: 500.00, reference_no: "UPI_REF_123" },
        { mode: "Cash", amount: 200.00 },
      ];

      // Operator is typing '500' in Line 1, but hasn't blurred the field
      const activeLineIndex = 1;
      const inProgressInputValue = "500";

      // Synchronize in-progress input into tender lines
      const synchronizedTenders = billingTenderService.syncInProgressTenderInput(
        staleTenders,
        activeLineIndex,
        inProgressInputValue
      );

      // Verify that the active line took the in-progress value
      expect(synchronizedTenders[1].amount).toBe(500.00);

      // Calculate tender balance with synchronized lines
      const tenderBalance = billingTenderService.calculateTenderBalance(grandTotal, synchronizedTenders);
      expect(tenderBalance.totalPaid).toBe(1000.00);
      expect(tenderBalance.balanceDue).toBe(0);
      expect(tenderBalance.isFullyPaid).toBe(true);

      // Validate payment lines passes immediately without blur
      const validation = await billingTenderService.validatePaymentLines(
        grandTotal,
        synchronizedTenders,
        null
      );
      expect(validation.valid).toBe(true);
    });

    it("handles rapid single-line cash commit without blur when creating initial tender line", () => {
      const emptyTenders: PaymentTenderLine[] = [];
      const synchronized = billingTenderService.syncInProgressTenderInput(emptyTenders, 0, "750.50");
      expect(synchronized.length).toBe(1);
      expect(synchronized[0].amount).toBe(750.50);
      expect(synchronized[0].mode).toBe("Cash");
    });
  });

  describe("Tender settlement (PAY-02): what the bill keeps vs what was handed over", () => {
    it("keeps the bill amount and returns the rest as change when cash overtenders", () => {
      const settled = billingTenderService.settleTenders(210, [{ mode: "Cash", amount: 500 }]);

      expect(settled.lines).toHaveLength(1);
      expect(settled.lines[0].amount).toBe(210);
      expect(settled.lines[0].tendered_amount).toBe(500);
      expect(settled.lines[0].change_amount).toBe(290);
      expect(settled.paid).toBe(210);
      expect(settled.cash).toBe(210);
      expect(settled.changeDue).toBe(290);
      expect(settled.balanceDue).toBe(0);
    });

    it("settling an already settled line changes nothing", () => {
      const once = billingTenderService.settleTenders(210, [{ mode: "Cash", amount: 500 }]);
      const twice = billingTenderService.settleTenders(210, once.lines);

      expect(twice.lines[0]).toEqual(once.lines[0]);
      expect(twice.paid).toBe(once.paid);
      expect(twice.changeDue).toBe(once.changeDue);
    });

    it("applies non-cash in full and takes the change from the cash line only", () => {
      const settled = billingTenderService.settleTenders(210, [
        { mode: "UPI", amount: 100, reference_no: "UTR123456789012" },
        { mode: "Cash", amount: 200 },
      ]);

      expect(settled.lines[0].amount).toBe(100);
      expect(settled.lines[0].change_amount).toBe(0);
      expect(settled.lines[1].amount).toBe(110);
      expect(settled.lines[1].tendered_amount).toBe(200);
      expect(settled.lines[1].change_amount).toBe(90);
      expect(settled.paid).toBe(210);
      expect(settled.digital).toBe(100);
      expect(settled.cash).toBe(110);
    });

    it("keeps credit out of the money collected", () => {
      const settled = billingTenderService.settleTenders(1000, [
        { mode: "Cash", amount: 400 },
        { mode: "Credit", amount: 600 },
      ]);

      expect(settled.paid).toBe(400);
      expect(settled.credit).toBe(600);
      expect(settled.balanceDue).toBe(0);
    });

    it("refuses to hide a non-cash overpayment inside the change", () => {
      const settled = billingTenderService.settleTenders(500, [
        { mode: "UPI", amount: 600, reference_no: "UTR123456789012" },
      ]);

      expect(settled.hasNonCashOverpayment).toBe(true);
    });

    it("pays the exact paisa on a rounded bill", () => {
      const settled = billingTenderService.settleTenders(1224.5, [
        { mode: "Cash", amount: 1300 },
      ]);

      expect(settled.lines[0].amount).toBe(1224.5);
      expect(settled.lines[0].change_amount).toBe(75.5);
      expect(settled.paid).toBe(1224.5);
    });
  });
});
