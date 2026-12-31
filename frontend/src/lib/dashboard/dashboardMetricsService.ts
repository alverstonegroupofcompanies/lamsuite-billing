import { companySettingsService } from "../settings/companySettingsService";
import { listHeldBills as listServerHeldBills } from "../data/serverHeldBills";
import { listBills } from "../data/serverInvoice";
import { readDashboardMetrics } from "../data/serverDashboard";
import { productsStore } from "../masters/productsStore";
import {
  DEFAULT_STORE_TIMEZONE,
  addDaysToDateString,
  formatInStoreTZ,
  getPeriodRange,
  getStoreTimezone,
  toStoreDateString,
} from "../dateTimeUtils";
import type { InvoiceRecord } from "../billing/invoiceManagementService";
import { connectionStore } from "../data";

export interface GstSlabBreakdown {
  rate: number; // 0, 5, 12, 18, 28
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  totalTax: number;
}

export interface RecentDocumentItem {
  id: string;
  documentNumber: string;
  documentType: "invoice" | "sales_return" | "credit_note";
  date: string;
  time: string;
  customerName: string;
  amount: number; // positive for sale, negative for return
  paymentMode: string;
  paymentStatus: "paid" | "partial" | "unpaid" | "cancelled";
  rawRecord: InvoiceRecord;
}

export interface DashboardMetricsResult {
  period: {
    type: "today" | "yesterday" | "this_week" | "this_month" | "custom";
    startDate: string;
    endDate: string;
    label: string;
  };
  netSales: number;
  grossSales: number;
  totalReturns: number;
  previousPeriodSales: number;
  salesDeltaPercent: number | null; // null if no previous period data
  billsIssuedCount: number;
  averageTicket: number;
  payments: {
    cash: number;
    upi: number;
    card: number;
    bankTransfer: number;
    credit: number;
    other: number;
    digitalTotal: number;
    digitalPercent: number;
  };
  nearExpiry: {
    thresholdDays: number;
    count: number;
  };
  gst: {
    slabs: GstSlabBreakdown[];
    totalTaxable: number;
    totalCgst: number;
    totalSgst: number;
    totalIgst: number;
    totalTaxAccrued: number;
  };
  recentDocuments: RecentDocumentItem[];
  /** Carts the store holds; null when the store could not be asked. */
  heldBillsCount: number | null;
  syncStatus: {
    isOnline: boolean;
    lastSyncedText: string;
  };
}

export class DashboardMetricsService {
  /** Store timezone drives every calendar boundary; the device clock does not. */
  storeTimezone(): string {
    try {
      return getStoreTimezone(companySettingsService.getSettings()) || DEFAULT_STORE_TIMEZONE;
    } catch {
      return DEFAULT_STORE_TIMEZONE;
    }
  }

  /**
   * Helper to format a Date as YYYY-MM-DD in the store's timezone
   */
  formatLocalDate(d: Date): string {
    return formatInStoreTZ(d, this.storeTimezone());
  }

  /**
   * Get start and end dates based on period type, in store time
   */
  getDateRange(periodType: "today" | "yesterday" | "this_week" | "this_month" | "custom", customStart?: string, customEnd?: string) {
    const tz = this.storeTimezone();

    if (periodType === "custom" && customStart && customEnd) {
      return {
        startDate: customStart,
        endDate: customEnd,
        prevStartDate: "",
        prevEndDate: "",
        label: `${customStart} to ${customEnd}`,
      };
    }

    const key =
      periodType === "yesterday"
        ? "yesterday"
        : periodType === "this_week"
        ? "this_week"
        : periodType === "this_month"
        ? "this_month"
        : "today";

    const range = getPeriodRange(key, tz);
    const startDate = range.startDate!;
    const endDate = range.endDate!;

    let prevStartDate: string;
    let prevEndDate: string;
    if (key === "today") {
      prevStartDate = prevEndDate = addDaysToDateString(startDate, -1);
    } else if (key === "yesterday") {
      prevStartDate = prevEndDate = addDaysToDateString(startDate, -1);
    } else if (key === "this_week") {
      prevStartDate = addDaysToDateString(startDate, -7);
      prevEndDate = addDaysToDateString(endDate, -7);
    } else {
      const monthStart = `${startDate.slice(0, 7)}-01`;
      prevStartDate = addDaysToDateString(monthStart, -1).slice(0, 7) + "-01";
      prevEndDate = addDaysToDateString(monthStart, -1);
    }

    const labels: Record<string, string> = {
      today: "Today",
      yesterday: "Yesterday",
      this_week: "This Week",
      this_month: "This Month",
    };

    return {
      startDate,
      endDate,
      prevStartDate,
      prevEndDate,
      label: labels[key],
    };
  }

  /**
   * Compute comprehensive dashboard metrics from the store's own book
   */
  async getDashboardMetrics(
    periodType: "today" | "yesterday" | "this_week" | "this_month" | "custom" = "today",
    customStart?: string,
    customEnd?: string
  ): Promise<DashboardMetricsResult> {
    const range = this.getDateRange(periodType, customStart, customEnd);
    const nearExpiryThresholdDays = 60; // Standard FEFO alert window
    const tz = this.storeTimezone();

    // 1. Sales, tenders and GST for the window are the store's figures. The same
    // door answers the reports, so the two cannot drift apart by a paisa.
    const metrics = await readDashboardMetrics({ startDate: range.startDate, endDate: range.endDate });

    const grossSales = metrics.grossSales;
    const totalReturns = metrics.totalReturns;
    const netSales = metrics.netSales;
    const billsIssuedCount = metrics.billsCount;
    const averageTicket = metrics.averageTicket;

    // Previous period sales for delta calculation
    let previousPeriodSales = 0;
    if (range.prevStartDate) {
      previousPeriodSales = (
        await readDashboardMetrics({ startDate: range.prevStartDate, endDate: range.prevEndDate })
      ).netSales;
    }

    let salesDeltaPercent: number | null = null;
    if (previousPeriodSales > 0) {
      salesDeltaPercent = Math.round(((netSales - previousPeriodSales) / previousPeriodSales) * 100);
    }

    // 2. Batches near expiry, from the store's batch register
    const allBatches = await productsStore.getAllBatches();
    const thresholdDate = new Date();
    thresholdDate.setDate(thresholdDate.getDate() + nearExpiryThresholdDays);
    const thresholdDateStr = this.formatLocalDate(thresholdDate);

    const nearExpiryCount = allBatches.filter(
      (b) =>
        b.expiry_date &&
        b.expiry_date <= thresholdDateStr &&
        (Number(b.stock_qty) || 0) > 0
    ).length;

    // 3. GST Slabs from the store's metrics
    const slabs: GstSlabBreakdown[] = metrics.gst.slabs
      .filter((s) => Math.abs(s.taxableValue) > 0.001 || Math.abs(s.totalTax) > 0.001)
      .map((s) => ({
        rate: s.rate,
        taxableValue: s.taxableValue,
        cgstAmount: s.cgstAmount,
        sgstAmount: s.sgstAmount,
        igstAmount: s.igstAmount,
        totalTax: s.totalTax,
      }))
      .sort((a, b) => a.rate - b.rate);

    // 4. Recent documents: one page of the store's own bills register
    const recentBills = await listBills({ perPage: 15, timeZone: tz });
    // A quotation is neither a completed bill nor money owed, so it is not listed here.
    const sortedAll = recentBills.bills.filter((b) => b.module_key !== "quotation").sort((a, b) => {
      const timeA = a.created_at || new Date(a.invoice_date).getTime();
      const timeB = b.created_at || new Date(b.invoice_date).getTime();
      return timeB - timeA;
    });

    const recentDocuments: RecentDocumentItem[] = sortedAll.slice(0, 15).map((inv) => {
      const isReturn =
        inv.module_key === "credit_note" ||
        inv.module_key === "sales_return" ||
        (inv.invoice_number && (inv.invoice_number.startsWith("SR-") || inv.invoice_number.startsWith("CN-") || inv.invoice_number.startsWith("CDN-")));

      const docType = isReturn
        ? inv.module_key === "credit_note"
          ? "credit_note"
          : "sales_return"
        : "invoice";

      const rawAmount = Number(inv.grand_total) || 0;
      const signedAmount = isReturn ? -rawAmount : rawAmount;

      let paymentStatus: "paid" | "partial" | "unpaid" | "cancelled" = "paid";
      if (inv.status === "cancelled") {
        paymentStatus = "cancelled";
      } else if (!isReturn && (Number(inv.paid_amount) || 0) < rawAmount - 0.01) {
        paymentStatus = "unpaid";
      }

      let timeStr = "";
      const createdAt = Number(inv.created_at) || new Date(inv.invoice_date).getTime();
      if (createdAt) {
        timeStr = new Intl.DateTimeFormat("en-IN", {
          timeZone: this.storeTimezone(),
          hour: "2-digit",
          minute: "2-digit",
        }).format(new Date(createdAt));
      }

      return {
        id: inv.id,
        documentNumber: inv.invoice_number,
        documentType: docType,
        date: inv.invoice_date,
        time: timeStr,
        customerName: inv.customer_name || "Walk-in Customer",
        amount: signedAmount,
        paymentMode: inv.payment_mode || "Cash",
        paymentStatus,
        rawRecord: inv,
      };
    });

    // 5. Held bills count — the store's holds, which no longer live on this machine.
    let heldBillsCount: number | null = null;
    try {
      heldBillsCount = (await listServerHeldBills()).length;
    } catch {
      // No answer from the store: the card shows nothing rather than a guessed zero.
    }

    // 6. The link to the store server. ONL-004 / T5.0: nothing queues on this
    // machine, so the card only says how fresh its copy of the book is.
    const isOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
    const lastSyncedText = connectionStore.serverActionsBlocked() ? "Disconnected" : "Live";

    return {
      period: {
        type: periodType,
        startDate: range.startDate,
        endDate: range.endDate,
        label: range.label,
      },
      netSales,
      grossSales,
      totalReturns,
      previousPeriodSales,
      salesDeltaPercent,
      billsIssuedCount,
      averageTicket,
      payments: {
        cash: Math.max(0, metrics.payments.cash),
        upi: Math.max(0, metrics.payments.upi),
        card: Math.max(0, metrics.payments.card),
        bankTransfer: Math.max(0, metrics.payments.bankTransfer),
        credit: Math.max(0, metrics.payments.credit),
        other: Math.max(0, metrics.payments.other),
        digitalTotal: metrics.payments.digitalTotal,
        digitalPercent: metrics.payments.digitalPercent,
      },
      nearExpiry: {
        thresholdDays: nearExpiryThresholdDays,
        count: nearExpiryCount,
      },
      gst: {
        slabs,
        totalTaxable: Math.max(0, metrics.gst.totalTaxable),
        totalCgst: Math.max(0, metrics.gst.totalCgst),
        totalSgst: Math.max(0, metrics.gst.totalSgst),
        totalIgst: Math.max(0, metrics.gst.totalIgst),
        totalTaxAccrued: metrics.gst.totalTaxAccrued,
      },
      recentDocuments,
      heldBillsCount,
      syncStatus: {
        isOnline,
        lastSyncedText,
      },
    };
  }
}

export const dashboardMetricsService = new DashboardMetricsService();
