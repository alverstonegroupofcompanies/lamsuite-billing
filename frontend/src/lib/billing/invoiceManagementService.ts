import { sqliteStorage } from "../db/sqliteStorage";
import { canonicalizeInvoiceIdentity, clearInvoiceChildren } from "../db/invoiceCacheIdentity";
import { partiesStore } from "../masters/partiesStore";
import { storeRegistryService } from "../auth/storeRegistryService";
import { onlineTransactionService } from "../sync/onlineTransactionService";
import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";
import type { SaveOutcome, ServerDocument } from "../data/types";
import type { PosCartLine } from "./posCartService";
import { calculateInvoiceTotals, type BillingLineInput, type InvoiceTotals } from "./billingCalculations";
import type { InvoicePaymentRecord, PaymentTenderLine } from "./billingTenderService";
import { cacheServerInvoiceCharges } from "../db/invoiceChargeMirror";
import {
  chargesFromPayload,
  invoiceChargePayload,
  type ResolvedInvoiceCharge,
} from "./invoiceCharges";
import { companySettingsService } from "../settings/companySettingsService";
import { addDaysToDateString, formatInStoreTZ, getStoreTimezone, serverTimeToEpoch, storeToday } from "../dateTimeUtils";

export interface InvoiceAuditEntry {
  timestamp: number;
  user: string;
  action: "CREATED" | "EDITED" | "CANCELLED";
  reason?: string;
  diffSummary?: string;
  oldTotal?: number;
  newTotal?: number;
  approvedBy?: string;
  approvalId?: string;
  approvalMode?: string;
}

/** Short-lived grant returned by the server after manager / one-time PIN approval. */
export interface InvoiceEditApproval {
  id: string;
  token: string;
  mode: string;
  approvedByName: string;
}

export interface InvoiceRecord {
  id: string;
  server_id?: number;
  store_id?: string | number;
  store_code?: string;
  module_key: string;
  invoice_number: string;
  invoice_date: string; // YYYY-MM-DD
  created_at_time?: string;
  customer_id?: string;
  customer_name?: string;
  customer_phone?: string;
  customer_gstin?: string;
  place_of_supply?: string;
  store_state_code?: string;
  tax_type?: "intra_state" | "inter_state" | string;
  subtotal: number;
  taxable_subtotal?: number;
  discount_total: number;
  tax_total: number;
  cgst_total?: number;
  sgst_total?: number;
  igst_total?: number;
  cess_total?: number;
  round_off: number;
  grand_total: number;
  paid_amount: number;
  payment_mode: string;
  payment_status?: "paid" | "partially_paid" | "unpaid";
  payments?: InvoicePaymentRecord[];
  status: "issued" | "cancelled" | "converted";
  cancel_reason?: string;
  is_revised?: boolean | number;
  edit_history?: string | InvoiceAuditEntry[];
  user_counter?: string;
  sync_state?: string;
  patient_name?: string;
  doctor_name?: string;
  doctor_reg_no?: string;
  // Who vouched for a restricted pack. The PIN they typed is never kept.
  pharmacist_id?: string;
  pharmacist_name?: string;
  pharmacist_reg_no?: string;
  pharmacist_confirmed_at?: number;
  notes?: string;
  external_id?: string;
  bill_discount_percent?: number;
  bill_discount_amount?: number;
  // Statutory compliance registry (recorded in the admin panel; pulled on demand)
  irn?: string;
  irn_ack_no?: string;
  irn_ack_date?: string;
  irn_qr?: string;
  irn_status?: string;
  irn_cancelled_at?: string;
  irn_cancel_reason?: string;
  irn_error?: string;
  irn_status_effective?: string;
  irn_applicable?: boolean;
  ewb_number?: string;
  ewb_date?: string;
  ewb_valid_until?: string;
  ewb_status?: string;
  ewb_status_effective?: string;
  ewb_applicable?: boolean;
  created_at: number;
  updated_at: number;
}

export interface InvoiceItemRecord {
  id: string;
  invoice_id: string;
  product_id: string;
  product_name: string;
  hsn_code?: string;
  batch_no: string;
  expiry_date: string;
  qty: number;
  loose_qty?: number;
  free_qty?: number;
  free_loose_qty?: number;
  units_per_pack?: number;
  unit_price: number;
  mrp?: number;
  discount_percent?: number;
  discount_amount?: number;
  taxable_amount?: number;
  gst_percent: number;
  tax_amount?: number;
  cgst_amount?: number;
  sgst_amount?: number;
  igst_amount?: number;
  cess_percent?: number;
  cess_amount?: number;
  total_amount: number;
}

export interface InvoiceFilterCriteria {
  searchQuery?: string;
  dateRange?: "today" | "yesterday" | "last7days" | "month" | "all" | "custom";
  startDate?: string;
  endDate?: string;
  paymentMode?: string;
  status?: string;
  user?: string;
  storeId?: string | number;
}

export interface InvoiceDiffResult {
  hasChanges: boolean;
  oldTotal: number;
  newTotal: number;
  totalDiff: number;
  changes: Array<{
    type: "ADDED" | "REMOVED" | "MODIFIED";
    productName: string;
    batchNo: string;
    oldQty?: number;
    newQty?: number;
    oldRate?: number;
    newRate?: number;
    oldAmount?: number;
    newAmount?: number;
  }>;
}

type ComplianceFields = Pick<
  InvoiceRecord,
  | "irn"
  | "irn_ack_no"
  | "irn_ack_date"
  | "irn_qr"
  | "irn_status"
  | "irn_cancelled_at"
  | "irn_cancel_reason"
  | "irn_error"
  | "irn_status_effective"
  | "irn_applicable"
  | "ewb_number"
  | "ewb_date"
  | "ewb_valid_until"
  | "ewb_status"
  | "ewb_status_effective"
  | "ewb_applicable"
>;

function extractComplianceFields(raw: any): ComplianceFields {
  return {
    irn: raw?.irn ?? undefined,
    irn_ack_no: raw?.irn_ack_no ?? undefined,
    irn_ack_date: raw?.irn_ack_date ?? undefined,
    irn_qr: raw?.irn_qr ?? undefined,
    irn_status: raw?.irn_status ?? undefined,
    irn_cancelled_at: raw?.irn_cancelled_at ?? undefined,
    irn_cancel_reason: raw?.irn_cancel_reason ?? undefined,
    irn_error: raw?.irn_error ?? undefined,
    irn_status_effective: raw?.irn_status_effective ?? undefined,
    irn_applicable: raw?.irn_applicable ?? undefined,
    ewb_number: raw?.ewb_number ?? undefined,
    ewb_date: raw?.ewb_date ?? undefined,
    ewb_valid_until: raw?.ewb_valid_until ?? undefined,
    ewb_status: raw?.ewb_status ?? undefined,
    ewb_status_effective: raw?.ewb_status_effective ?? undefined,
    ewb_applicable: raw?.ewb_applicable ?? undefined,
  };
}

/**
 * The name the server answers to for this bill: the row it filed, else the durable key this till
 * minted for it, else the number it printed. A local-only id is the last resort, never the first.
 */
function serverInvoiceRef(invoice: InvoiceRecord): string {
  const named = [invoice.server_id, invoice.external_id, invoice.invoice_number, invoice.id]
    .map((value) => (value === undefined || value === null ? "" : String(value).trim()))
    .find((value) => value !== "");

  return named ?? "";
}

export class InvoiceManagementService {
  /**
   * List invoices with filtering, full search across invoice/customer/product, and offline availability
   */
  async listInvoices(filters?: InvoiceFilterCriteria): Promise<InvoiceRecord[]> {
    const allInvoices = await sqliteStorage.findAll<InvoiceRecord>("invoices");
    const allItems = await sqliteStorage.findAll<InvoiceItemRecord>("invoice_items");
    const allCustomers = await sqliteStorage.findAll<any>("customers").catch(() => []);

    const phoneByCustId = new Map<string, string>();
    const phoneByCustName = new Map<string, string>();
    for (const c of allCustomers) {
      if (c.phone) {
        if (c.id) phoneByCustId.set(String(c.id), c.phone);
        if (c.server_id) phoneByCustId.set(String(c.server_id), c.phone);
        if (c.external_id) phoneByCustId.set(String(c.external_id), c.phone);
        if (c.name && c.name.toLowerCase() !== "walk-in customer") {
          phoneByCustName.set(c.name.toLowerCase(), c.phone);
        }
      }
    }

    for (const inv of allInvoices) {
      if (!inv.customer_phone) {
        if (inv.customer_id && phoneByCustId.has(String(inv.customer_id))) {
          inv.customer_phone = phoneByCustId.get(String(inv.customer_id));
        } else if (inv.customer_name && phoneByCustName.has(inv.customer_name.toLowerCase())) {
          inv.customer_phone = phoneByCustName.get(inv.customer_name.toLowerCase());
        }
      }
    }

    // Map invoice_id -> array of items for product-level searching
    const itemsByInvoice = new Map<string, InvoiceItemRecord[]>();
    for (const item of allItems) {
      if (!itemsByInvoice.has(item.invoice_id)) {
        itemsByInvoice.set(item.invoice_id, []);
      }
      itemsByInvoice.get(item.invoice_id)!.push(item);
    }

    const now = new Date();
    const storeTimeZone = getStoreTimezone(companySettingsService.getSettings());

    const todayStr = storeToday(companySettingsService.getSettings(), now);
    const yesterdayStr = addDaysToDateString(todayStr, -1);
    const sevenDaysAgoStr = addDaysToDateString(todayStr, -6);

    const monthStartStr = `${todayStr.slice(0, 7)}-01`;
    const lastDayOfMonth = new Date(
      Date.UTC(Number(todayStr.slice(0, 4)), Number(todayStr.slice(5, 7)), 0)
    ).getUTCDate();
    const monthEndStr = `${todayStr.slice(0, 7)}-${String(lastDayOfMonth).padStart(2, "0")}`;
    const formatStoreDate = (d: Date) => formatInStoreTZ(d, storeTimeZone);

    let startFilter = filters?.startDate;
    let endFilter = filters?.endDate;

    if (filters?.dateRange === "today") {
      startFilter = todayStr;
      endFilter = todayStr;
    } else if (filters?.dateRange === "yesterday") {
      startFilter = yesterdayStr;
      endFilter = yesterdayStr;
    } else if (filters?.dateRange === "last7days") {
      startFilter = sevenDaysAgoStr;
      endFilter = todayStr;
    } else if (filters?.dateRange === "month") {
      startFilter = monthStartStr;
      endFilter = monthEndStr;
    } else if (filters?.dateRange === "all") {
      startFilter = undefined;
      endFilter = undefined;
    } else if (!filters?.dateRange && !startFilter) {
      // Default to today
      startFilter = todayStr;
      endFilter = todayStr;
    }

    const query = filters?.searchQuery?.trim().toLowerCase();
    const queryDate = (() => {
      if (!query) return null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(query)) return query;
      const dmy = query.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
      if (!dmy) return null;
      return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
    })();

    const parseInvoiceDate = (inv: InvoiceRecord): string => {
      const raw = (inv.invoice_date || "").trim();
      if (!raw && inv.created_at) {
        return formatStoreDate(new Date(inv.created_at));
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        return raw;
      }
      if (raw.includes("Z") || raw.includes("+") || (raw.includes("T") && !raw.includes(" "))) {
        try {
          const d = new Date(raw);
          if (!isNaN(d.getTime())) {
            return formatStoreDate(d);
          }
        } catch {}
      }
      if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
        return raw.slice(0, 10);
      }
      try {
        const d = new Date(raw);
        if (!isNaN(d.getTime())) {
          return formatStoreDate(d);
        }
      } catch {}
      return raw.slice(0, 10);
    };

    const filtered = allInvoices.filter((inv) => {
      // Store filter
      if (filters?.storeId) {
        const sId = String(filters.storeId);
        if (inv.store_id && String(inv.store_id) !== sId) return false;
      }

      // Date filter (compare billing date in Asia/Kolkata store timezone)
      const invDateOnly = parseInvoiceDate(inv);
      if (startFilter && invDateOnly < startFilter) return false;
      if (endFilter && invDateOnly > endFilter) return false;

      // Status filter
      if (filters?.status && filters.status.toLowerCase() !== "all") {
        if ((inv.status || "issued").toLowerCase() !== filters.status.toLowerCase()) return false;
      }

      // Payment mode filter
      if (filters?.paymentMode && filters.paymentMode.toLowerCase() !== "all") {
        const targetPm = filters.paymentMode.toLowerCase();
        const invPm = (inv.payment_mode || "").toLowerCase();
        if (invPm !== targetPm && !invPm.includes(targetPm)) return false;
      }

      // User / Counter filter
      if (filters?.user && filters.user.toLowerCase() !== "all") {
        const u = inv.user_counter || (inv as any).counter_code || (inv as any).counter_name || "Counter 01";
        if (!u.toLowerCase().includes(filters.user.toLowerCase())) return false;
      }

      // Query Search: matches invoice number, customer name, customer phone,
      // billing date, or any product in items
      if (query) {
        const invNumMatch = inv.invoice_number?.toLowerCase().includes(query);
        const custNameMatch = inv.customer_name?.toLowerCase().includes(query);
        const custPhoneMatch = inv.customer_phone?.includes(query);
        const dateMatch = queryDate ? invDateOnly === queryDate : false;
        const items = itemsByInvoice.get(inv.id) || [];
        const productMatch = items.some(
          (it) =>
            it.product_name?.toLowerCase().includes(query) ||
            it.batch_no?.toLowerCase().includes(query)
        );

        if (!invNumMatch && !custNameMatch && !custPhoneMatch && !dateMatch && !productMatch) {
          return false;
        }
      }

      return true;
    });

    // Sort newest first
    return filtered.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  }

  /**
   * Fetch invoice details with its items and parsed audit history
   */
  async getInvoiceWithDetails(
    invoiceIdOrNumber: string
  ): Promise<{ invoice: InvoiceRecord; items: InvoiceItemRecord[]; auditLog: InvoiceAuditEntry[] } | null> {
    const allInvoices = await sqliteStorage.findAll<InvoiceRecord>("invoices");
    let invoice = allInvoices.find(
      (inv) =>
        String(inv.id) === String(invoiceIdOrNumber) ||
        inv.invoice_number === invoiceIdOrNumber ||
        (inv as any).external_id === invoiceIdOrNumber
    );

    const allItems = await sqliteStorage.findAll<InvoiceItemRecord>("invoice_items");
    let items = invoice
      ? allItems.filter(
          (it) =>
            String(it.invoice_id) === String(invoice!.id) ||
            String(it.invoice_id) === String(invoice!.invoice_number) ||
            String(it.invoice_id) === String(invoiceIdOrNumber) ||
            ((invoice as any).external_id && String(it.invoice_id) === String((invoice as any).external_id))
        )
      : [];

    // Fallback: If invoice not found in local cache OR items are empty, fetch from authoritative backend API
    // A locally-pending bill outranks that snapshot: the till has a revision the server has not
    // been given yet, and re-seeding from the server would put the pre-edit figures back.
    const isPendingLocal =
      !!invoice && (invoice.sync_state === "pending" || (invoice as { sync_status?: string }).sync_status === "pending");

    if ((!invoice || items.length === 0) && !isPendingLocal) {
      try {
        const baseUrl = onlineTransactionService.getEffectiveBaseUrl();
        const activeStore = storeRegistryService.getActiveStore();
        const storeId = activeStore?.id || "1";
        const res = await fetch(`${baseUrl}/api/invoices/${encodeURIComponent(invoiceIdOrNumber)}`, {
          headers: {
            Accept: "application/json",
            "X-Store-Id": String(storeId),
            "Store-Id": String(storeId),
          },
        });
        if (res.ok) {
          const sinv = await res.json();
          if (sinv && (sinv.id || sinv.invoice_number)) {
            // Write the snapshot onto whichever key this device already uses for the bill, so
            // pulling one up from the server cannot leave the till holding it twice.
            const identity = await canonicalizeInvoiceIdentity({
              id: sinv.id,
              external_id: sinv.external_id,
              invoice_number: sinv.invoice_number,
              store_id: sinv.store_id || storeId,
            });
            const invoiceKey = identity.canonicalKey || String(sinv.id);
            // An unpushed edit of this bill is still on the till, so the server copy in front of us
            // is older than the till's own book: read it, write nothing.
            const mirrorAllowed = !identity.skip;
            const serverInvoiceRecord: InvoiceRecord = {
              id: invoiceKey,
              external_id: identity.external_id,
              store_id: sinv.store_id,
              module_key: "invoice",
              invoice_number: sinv.invoice_number,
              invoice_date: sinv.invoice_date,
              customer_id: sinv.customer_id ? String(sinv.customer_id) : undefined,
              customer_name: sinv.customer_name || sinv.customer?.name || "Walk-in Customer",
              customer_phone: sinv.customer_phone || sinv.customer?.phone || (sinv as any).phone || "",
              customer_gstin: sinv.customer_gstin || sinv.customer?.gstin || "",
              place_of_supply: sinv.place_of_supply || "",
              subtotal: Number(sinv.subtotal) || 0,
              taxable_subtotal:
                sinv.taxable_subtotal != null ? Number(sinv.taxable_subtotal) || 0 : undefined,
              discount_total: Number(sinv.discount_total) || 0,
              tax_total: Number(sinv.tax_total) || 0,
              cgst_total: Number(sinv.cgst_total) || 0,
              sgst_total: Number(sinv.sgst_total) || 0,
              igst_total: Number(sinv.igst_total) || 0,
              round_off: Number(sinv.round_off) || 0,
              grand_total: Number(sinv.grand_total) || 0,
              paid_amount:
                sinv.paid_amount != null
                  ? Number(sinv.paid_amount) || 0
                  : Number(sinv.grand_total) || 0,
              payment_mode: sinv.payment_mode || "Cash",
              payment_status: sinv.payment_status || "paid",
              status: sinv.status || "issued",
              user_counter: sinv.counter_code ? `Counter ${sinv.counter_code}` : (sinv.user_counter || "Counter 01"),
              sync_state: "synced",
              created_at: sinv.created_at ? new Date(sinv.created_at).getTime() : Date.now(),
              updated_at: sinv.updated_at ? new Date(sinv.updated_at).getTime() : Date.now(),
              bill_discount_percent: sinv.bill_discount_percent ? Number(sinv.bill_discount_percent) : undefined,
              bill_discount_amount: sinv.bill_discount_amount ? Number(sinv.bill_discount_amount) : undefined,
              edit_history: sinv.edit_history || undefined,
            };

            Object.assign(serverInvoiceRecord, extractComplianceFields(sinv));
            if (mirrorAllowed) {
              await sqliteStorage.insertRecord("invoices", invoiceKey, serverInvoiceRecord);
              await clearInvoiceChildren(invoiceKey);
            }

            const serverItems: InvoiceItemRecord[] = [];
            if (Array.isArray(sinv.items)) {
              for (let idx = 0; idx < sinv.items.length; idx++) {
                const it = sinv.items[idx];
                const itemRec: InvoiceItemRecord = {
                  id: String(it.id || `item_${invoiceKey}_${idx}`),
                  invoice_id: invoiceKey,
                  product_id: String(it.product_id),
                  product_name: it.product_name,
                  batch_no: it.batch_no || "NO_BATCH",
                  expiry_date: it.expiry_date || "",
                  qty: Number(it.qty || 0),
                  loose_qty: Number(it.loose_qty || 0),
                  free_qty: Number(it.free_qty || 0),
                  free_loose_qty: Number(it.free_loose_qty || 0),
                  units_per_pack: Number(it.units_per_pack || 1),
                  unit_price: Number(it.unit_price || 0),
                  mrp: Number(it.mrp || it.unit_price || 0),
                  discount_percent: Number(it.discount_percent || 0),
                  discount_amount: Number(it.discount_amount || 0),
                  taxable_amount: it.taxable_amount != null ? Number(it.taxable_amount) : undefined,
                  gst_percent: Number(it.gst_percent || 0),
                  tax_amount: Number(it.tax_amount || 0),
                  cgst_amount: Number(it.cgst_amount || 0),
                  sgst_amount: Number(it.sgst_amount || 0),
                  igst_amount: Number(it.igst_amount || 0),
                  cess_amount: Number(it.cess_amount || 0),
                  total_amount: Number(it.total_amount || 0),
                };
                serverItems.push(itemRec);
                if (mirrorAllowed) await sqliteStorage.insertRecord("invoice_items", itemRec.id, itemRec);
              }
            }

            if (mirrorAllowed && Array.isArray(sinv.charges) && sinv.charges.length > 0) {
              await cacheServerInvoiceCharges(
                sinv.charges,
                invoiceKey,
                String(sinv.store_id),
                (id) => id
              );
            }

            if (Array.isArray(sinv.payments)) {
              for (let idx = 0; idx < sinv.payments.length; idx++) {
                const p = sinv.payments[idx];
                const paymentRec: any = {
                  id: String(p.id || `pay_${invoiceKey}_${idx}`),
                  store_id: p.store_id ? String(p.store_id) : String(sinv.store_id),
                  invoice_id: invoiceKey,
                  counter_id: p.counter_id ? String(p.counter_id) : undefined,
                  counter_code: p.counter_code ?? undefined,
                  payment_mode: p.payment_mode || p.mode || "Cash",
                  amount: Number(p.amount) || 0,
                  reference_no: p.reference_no ?? undefined,
                  status: p.status || "received",
                  extra_fields:
                    typeof p.extra_fields === "string"
                      ? p.extra_fields
                      : p.extra_fields
                        ? JSON.stringify(p.extra_fields)
                        : undefined,
                  notes: p.notes ?? undefined,
                  received_by: p.received_by ?? undefined,
                  created_at: p.created_at ? new Date(p.created_at).getTime() : Date.now(),
                  updated_at: p.updated_at ? new Date(p.updated_at).getTime() : Date.now(),
                };
                if (mirrorAllowed) await sqliteStorage.insertRecord("invoice_payments", paymentRec.id, paymentRec);
              }
            }

            if (mirrorAllowed) {
              invoice = serverInvoiceRecord;
              items = serverItems;
            }
          }
        }
      } catch (err) {
        console.warn("[getInvoiceWithDetails] Remote invoice lookup failed:", err);
      }
    }

    if (!invoice) return null;

    const allPayments = await sqliteStorage.findAll<InvoicePaymentRecord>("invoice_payments").catch(() => []);
    const payments = allPayments.filter((p) => p.invoice_id === invoice.id);
    // Cached invoices may carry their tender lines inline when the payments table is empty.
    invoice.payments = payments.length > 0 ? payments : invoice.payments;

    let auditLog: InvoiceAuditEntry[] = [];
    if (typeof invoice.edit_history === "string") {
      try {
        auditLog = JSON.parse(invoice.edit_history);
      } catch {
        auditLog = [];
      }
    } else if (Array.isArray(invoice.edit_history)) {
      auditLog = invoice.edit_history;
    }

    return { invoice, items, auditLog };
  }

  /**
   * Pull the authoritative IRN / e-way bill registry for an invoice and merge it
   * onto the cached local record. Returns null when offline or not applicable.
   */
  async refreshCompliance(invoiceIdOrNumber: string): Promise<ComplianceFields | null> {
    try {
      const baseUrl = onlineTransactionService.getEffectiveBaseUrl();
      const activeStore = storeRegistryService.getActiveStore();
      const storeId = activeStore?.id || "1";
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(`${baseUrl}/api/invoices/${encodeURIComponent(invoiceIdOrNumber)}`, {
        headers: {
          Accept: "application/json",
          "X-Store-Id": String(storeId),
          "Store-Id": String(storeId),
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (!res.ok) return null;

      const sinv = await res.json();
      const compliance = extractComplianceFields(sinv);
      const hasCompliance = Object.values(compliance).some(
        (v) => v !== undefined && v !== null && v !== ""
      );
      if (!hasCompliance) return null;

      const rows = await sqliteStorage.findAll<InvoiceRecord>("invoices").catch(() => []);
      const cached =
        rows.find((r) => r.server_id != null && String(r.server_id) === String(sinv.id)) ||
        rows.find((r) => r.invoice_number === (sinv.invoice_number || invoiceIdOrNumber)) ||
        rows.find(
          (r) =>
            String(r.id) === String(invoiceIdOrNumber) ||
            String((r as any).external_id) === String(invoiceIdOrNumber)
        );
      if (cached) {
        await sqliteStorage.insertRecord("invoices", String(cached.id), { ...cached, ...compliance });
      }
      return compliance;
    } catch {
      return null;
    }
  }

  /**
   * Compute a structured diff between original invoice items and revised cart lines
   */
  computeDiff(originalItems: InvoiceItemRecord[], newLines: PosCartLine[]): InvoiceDiffResult {
    const changes: InvoiceDiffResult["changes"] = [];
    const origMap = new Map<string, InvoiceItemRecord>();

    for (const it of originalItems) {
      const key = `${it.product_id}_${it.batch_no}`;
      origMap.set(key, it);
    }

    const processedKeys = new Set<string>();

    for (const line of newLines) {
      const key = `${line.product.id}_${line.selectedBatch.batch_no}`;
      processedKeys.add(key);

      const orig = origMap.get(key);
      if (!orig) {
        changes.push({
          type: "ADDED",
          productName: line.product.name,
          batchNo: line.selectedBatch.batch_no,
          newQty: line.qty,
          newRate: line.unit_price,
          newAmount: line.calculated.total_amount,
        });
      } else {
        const qtyChanged =
          orig.qty !== line.qty ||
          (orig.loose_qty || 0) !== (line.loose_qty || 0) ||
          (orig.free_qty || 0) !== (line.free_qty || 0) ||
          (orig.free_loose_qty || 0) !== (line.free_loose_qty || 0);
        const rateChanged = Math.abs(orig.unit_price - line.unit_price) > 0.01;

        if (qtyChanged || rateChanged) {
          changes.push({
            type: "MODIFIED",
            productName: line.product.name,
            batchNo: line.selectedBatch.batch_no,
            oldQty: orig.qty,
            newQty: line.qty,
            oldRate: orig.unit_price,
            newRate: line.unit_price,
            oldAmount: orig.total_amount,
            newAmount: line.calculated.total_amount,
          });
        }
      }
    }

    for (const [key, orig] of origMap.entries()) {
      if (!processedKeys.has(key)) {
        changes.push({
          type: "REMOVED",
          productName: orig.product_name,
          batchNo: orig.batch_no,
          oldQty: orig.qty,
          oldRate: orig.unit_price,
          oldAmount: orig.total_amount,
        });
      }
    }

    const oldTotal = originalItems.reduce((acc, it) => acc + (it.total_amount || 0), 0);
    const newTotal = newLines.reduce((acc, l) => acc + l.calculated.total_amount, 0);

    return {
      hasChanges: changes.length > 0 || Math.abs(oldTotal - newTotal) > 0.01,
      oldTotal: Math.round(oldTotal * 100) / 100,
      newTotal: Math.round(newTotal * 100) / 100,
      totalDiff: Math.round((newTotal - oldTotal) * 100) / 100,
      changes,
    };
  }

  /**
   * EXP-02: the income-ledger rows this bill already carries, in billing order. The edit screen
   * reloads them into the cart and the revision re-prices them, so a revision never drops money
   * the customer was charged.
   */
  async getInvoiceChargeRows(invoiceId: string): Promise<Record<string, any>[]> {
    const rows = await sqliteStorage.findAll<Record<string, any>>("invoice_charges").catch(() => []);
    return rows
      .filter((row) => String(row.invoice_id) === String(invoiceId))
      .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
  }

  /**
   * ONL-001 — one invoice command through the seam. A refusal is the server's answer and is
   * shown as it reads; an unanswered write is recorded for Failed saves under the same key, so a
   * retry asks about that bill instead of filing a second one.
   */
  private async runInvoiceCommand(
    kind: "invoice.revise" | "invoice.cancel",
    key: string,
    payload: Record<string, unknown>
  ): Promise<ServerDocument> {
    let outcome: SaveOutcome;
    try {
      outcome = await writeResolver.run({ key, kind, payload });
    } catch (error) {
      if (error instanceof SaveInProgressError) {
        throw new Error("This bill is already being saved. Wait for the server's answer.");
      }
      throw error;
    }

    if (outcome.status === "saved") return outcome.document;

    if (outcome.status === "not_saved") {
      const rule = parseBusinessRuleError(outcome.body ?? null);
      throw new Error(rule ? formatBusinessRuleError(rule) : outcome.reason || "The server refused the bill.");
    }

    uncertainSavesStore.record({ key, kind, payload }, outcome);
    throw new Error("The server never confirmed this bill. Do not save it again — retry it from Failed saves.");
  }

  /**
   * The bill as the server filed it, written onto the one key this till holds for it. Stock is
   * not recomputed here: the units the server moved reach the till with the server's own deltas.
   */
  private async mirrorInvoiceAnswer(
    document: ServerDocument,
    tillKey: string,
    /** What only the till knows — its own edit trail. */
    localOnly: Record<string, unknown> = {}
  ): Promise<string> {
    const raw = (document.raw ?? {}) as Record<string, any>;
    const storeId = String(raw.store_id || storeRegistryService.getActiveStore()?.id || "1");

    const identity = await canonicalizeInvoiceIdentity({
      id: document.id,
      external_id: raw.external_id ?? tillKey,
      invoice_number: document.number ?? raw.invoice_number,
      store_id: storeId,
    });
    const key = identity.canonicalKey || String(document.id ?? "") || tillKey;

    await clearInvoiceChildren(key);
    await sqliteStorage.insertRecord("invoices", key, {
      ...raw,
      id: key,
      external_id: identity.external_id ?? raw.external_id ?? tillKey,
      server_id: document.id,
      store_id: storeId,
      module_key: raw.module_key || "invoice",
      invoice_number: document.number ?? raw.invoice_number,
      invoice_date: String(raw.invoice_date ?? "").slice(0, 10),
      customer_phone: raw.customer_phone || raw.customer?.phone || "",
      created_at: serverTimeToEpoch(raw.created_at) || Date.now(),
      updated_at: Date.now(),
      sync_state: "synced",
      ...localOnly,
    });

    if (Array.isArray(raw.items)) {
      for (let idx = 0; idx < raw.items.length; idx++) {
        const item = raw.items[idx];
        const itemId = `item_${String(item?.id ?? `${key}_${idx}`)}`;
        await sqliteStorage.insertRecord("invoice_items", itemId, {
          ...item,
          id: itemId,
          invoice_id: key,
          store_id: storeId,
        });
      }
    }

    // An empty list is an answer too: the ledger the revision removed has no row left.
    if (Array.isArray(raw.charges)) {
      await cacheServerInvoiceCharges(raw.charges, key, storeId);
    }

    if (Array.isArray(raw.payments)) {
      for (let idx = 0; idx < raw.payments.length; idx++) {
        const payment = raw.payments[idx];
        const payId = String(payment?.id ?? `srv_pay_${key}_${idx}`);
        await sqliteStorage.insertRecord("invoice_payments", payId, {
          ...payment,
          id: payId,
          invoice_id: key,
          store_id: storeId,
          payment_mode: payment?.payment_mode || payment?.mode || "Cash",
          amount: Number(payment?.amount) || 0,
          status: payment?.status || "received",
          created_at: serverTimeToEpoch(payment?.created_at) || Date.now(),
          updated_at: Date.now(),
        });
      }
    }

    return key;
  }

  /**
   * ONL-001 — revise a bill the till already filed. The till sends the lines, the income
   * ledgers and the tender in front of the operator; the server re-prices them, moves only the
   * stock that differs, keeps the number it issued, and the till caches that answer.
   */
  async saveInvoiceEdit(
    originalInvoiceId: string,
    payload: {
      lines: PosCartLine[];
      customerName: string;
      customerPhone: string;
      customerGstin?: string;
      paymentMode?: string;
      notes?: string;
      reason?: string;
      operatorUser?: string;
      approval?: InvoiceEditApproval;
      /** The income-ledger rows as revised on screen; absent reloads the bill's stored rows. */
      charges?: ResolvedInvoiceCharge[];
    }
  ): Promise<{ success: boolean; invoiceId: string }> {
    const existing = await this.getInvoiceWithDetails(originalInvoiceId);
    if (!existing) {
      throw new Error(`Invoice ${originalInvoiceId} not found`);
    }

    const { invoice: originalInvoice, items: originalItems, auditLog } = existing;

    if (originalInvoice.status === "cancelled") {
      throw new Error("Cancelled invoices cannot be edited.");
    }

    const lock = this.checkInvoiceLockStatus(originalInvoice);
    // An administrator-issued or manager-approved grant is the only way past
    // the age lock. Cancelled invoices stay uneditable regardless.
    if (lock.isLocked && !payload.approval) {
      throw new Error(lock.lockReason || "Invoice is locked from editing");
    }

    if (payload.lines.length === 0) {
      throw new Error("Cannot save invoice with 0 items. Please cancel the bill instead.");
    }

    const now = Date.now();

    // The till prices the revision so the operator sees what it costs. The server re-prices the
    // same lines and its figures are the ones filed.
    const billingLines: BillingLineInput[] = payload.lines.map((l) => ({
      qty: l.qty,
      loose_qty: l.loose_qty,
      units_per_pack: l.product.units_per_pack,
      unit_price: l.unit_price,
      mrp: l.product.mrp,
      discount_percent: l.discount_percent,
      discount_amount: l.discount_amount,
      gst_percent: l.product.gst_percent,
      rate_basis: l.rate_basis,
    }));

    // EXP-02: the income ledgers this bill already carries are part of what is being revised;
    // dropping them here would silently unbill money the customer was charged. The screen
    // hands over the rows as revised; only a caller that sends none reloads the stored ones.
    const revisionCharges =
      payload.charges ?? chargesFromPayload(await this.getInvoiceChargeRows(originalInvoice.id));

    // A revision has to be re-priced with the store's own GST profile. Hard-coding a mode here
    // silently re-bases every exclusive-mode bill to inclusive the moment a cashier edits it.
    const storeSettings = companySettingsService.getSettings();
    const totals: InvoiceTotals = calculateInvoiceTotals(billingLines, { type: "amount", value: 0 }, {
      companyTaxMode: storeSettings.tax_mode,
      storeState: storeSettings.state_code,
      gstType: storeSettings.gst_type,
      customerGstin: payload.customerGstin ?? originalInvoice.customer_gstin ?? null,
      placeOfSupply: originalInvoice.place_of_supply ?? null,
    }, false, true, undefined, undefined, undefined, revisionCharges);

    // ONL-001: the revised lines, ledgers and tender are filed by the server. The line shape is
    // the one a new bill posts, so the header can never be stored against lines with no split.
    const items = payload.lines.map((line) => ({
      product_id: line.product.id,
      product_name: line.product.name,
      hsn_code: line.product.hsn_sac_code || null,
      batch_id: line.selectedBatch.id,
      batch_no: line.selectedBatch.batch_no,
      expiry_date: line.selectedBatch.expiry_date,
      qty: line.qty,
      loose_qty: line.loose_qty,
      free_qty: Math.max(0, Number(line.free_qty) || 0),
      free_loose_qty: Math.max(0, Number(line.free_loose_qty) || 0),
      units_per_pack: line.product.units_per_pack,
      unit_price: line.unit_price,
      mrp: line.product.mrp,
      discount_percent: line.discount_percent,
      discount_amount: line.discount_amount,
      gst_percent: line.product.gst_percent,
      rate_basis: line.rate_basis,
      taxable_amount: line.calculated.taxable_amount,
      cgst_amount: line.calculated.cgst_amount,
      sgst_amount: line.calculated.sgst_amount,
      igst_amount: line.calculated.igst_amount,
      cess_amount: line.calculated.cess_amount ?? 0,
      tax_amount: line.calculated.total_tax,
      total_amount: line.calculated.total_amount,
    }));

    // The edit screen charges one payable in one mode, so the money the counter took under the
    // old figures is superseded by the tender named here. Sending the charge list even when it is
    // empty is what removes a ledger the cashier deleted.
    const storedTenders = (
      await sqliteStorage.findAll<InvoicePaymentRecord>("invoice_payments").catch(() => [])
    ).filter((p) => String(p.invoice_id) === String(originalInvoice.id) && p.status !== "refunded");
    const tenderMode =
      payload.paymentMode || storedTenders[0]?.payment_mode || originalInvoice.payment_mode || "Cash";

    const document = await this.runInvoiceCommand(
      "invoice.revise",
      `inv_edit_${originalInvoice.external_id || originalInvoice.id}_${now}`,
      {
        id: serverInvoiceRef(originalInvoice),
        customer_name: payload.customerName || originalInvoice.customer_name,
        customer_phone: payload.customerPhone || originalInvoice.customer_phone,
        customer_gstin: payload.customerGstin ?? originalInvoice.customer_gstin ?? null,
        payment_mode: tenderMode,
        notes: payload.notes ?? originalInvoice.notes,
        grand_total: totals.grand_total,
        taxable_subtotal: totals.taxable_subtotal,
        tax_total: totals.total_tax,
        paid_amount: totals.grand_total,
        payments: totals.grand_total > 0 ? [{ mode: tenderMode, amount: totals.grand_total }] : [],
        approval_token: payload.approval?.token,
        items,
        charges: invoiceChargePayload(revisionCharges),
      }
    );

    // The till's audit trail records the revision it just had filed, against the figures the
    // operator was shown while deciding it.
    const diff = this.computeDiff(originalItems, payload.lines);
    const auditEntry: InvoiceAuditEntry = {
      timestamp: now,
      user: payload.approval?.approvedByName || payload.operatorUser || "Counter 01",
      action: "EDITED",
      reason: payload.reason || "Invoice revised from POS screen",
      diffSummary: `${diff.changes.length} change(s) made. Total changed from ₹${diff.oldTotal} to ₹${diff.newTotal}`,
      oldTotal: diff.oldTotal,
      newTotal: diff.newTotal,
      approvedBy: payload.approval?.approvedByName,
      approvalId: payload.approval?.id,
      approvalMode: payload.approval?.mode,
    };
    const updatedAuditLog = [...auditLog, auditEntry];

    // The till's own edit trail is the one thing it still writes for itself: no column of the
    // server's document carries it, and the bills drawer reads it off the cached row.
    const invoiceId = await this.mirrorInvoiceAnswer(document, originalInvoice.id, {
      is_revised: 1,
      edit_history: JSON.stringify(updatedAuditLog),
    });

    return { success: true, invoiceId };
  }

  /**
   * Cancel an invoice: the server restores the stock, reverses the money and keeps the number.
   * The till caches that answer and records the cancellation in its own edit trail.
   */
  async cancelInvoice(
    invoiceId: string,
    reason: string,
    operatorUser = "Counter 01",
    approval?: InvoiceEditApproval
  ): Promise<{ success: boolean }> {
    if (!reason || !reason.trim()) {
      throw new Error("A cancellation reason is mandatory");
    }

    const existing = await this.getInvoiceWithDetails(invoiceId);
    if (!existing) {
      throw new Error(`Invoice ${invoiceId} not found`);
    }

    const { invoice, auditLog } = existing;

    if (invoice.status === "cancelled") {
      throw new Error("Invoice is already cancelled");
    }

    const lock = this.checkInvoiceLockStatus(invoice);
    if (lock.isLocked && !approval) {
      throw new Error(lock.lockReason || "Invoice is locked from cancellation");
    }

    const now = Date.now();

    // ONL-001: the void is the server's — it restores the stock, refunds the tenders, gives the
    // customer's credit back and keeps the number the bill was filed under.
    const document = await this.runInvoiceCommand(
      "invoice.cancel",
      `inv_cnl_${invoice.external_id || invoice.id}_${now}`,
      {
        id: serverInvoiceRef(invoice),
        reason: reason.trim(),
        // G12: the server redeems this against the invoice; without it the void is refused.
        approval_token: approval?.token,
      }
    );

    const auditEntry: InvoiceAuditEntry = {
      timestamp: now,
      user: approval?.approvedByName || operatorUser,
      action: "CANCELLED",
      reason: reason.trim(),
      oldTotal: invoice.grand_total,
      newTotal: 0,
      diffSummary: `Invoice marked cancelled. ₹${invoice.grand_total} reversed.`,
      approvedBy: approval?.approvedByName,
      approvalId: approval?.id,
      approvalMode: approval?.mode,
    };

    await this.mirrorInvoiceAnswer(document, invoice.id, {
      edit_history: JSON.stringify([...auditLog, auditEntry]),
    });

    return { success: true };
  }

  /**
   * Receive payment against a credit or partially-paid invoice.
   */
  async recordInvoiceReceipt(
    invoiceId: string,
    payment: PaymentTenderLine,
    operator = "Counter 01",
    counterId = "Counter 01"
  ): Promise<{ success: boolean; newPaidAmount: number; newStatus: string }> {
    const existing = await this.getInvoiceWithDetails(invoiceId);
    if (!existing) throw new Error("Invoice not found");
    const { invoice } = existing;

    const amt = Number(payment.amount) || 0;
    if (amt <= 0) throw new Error("Payment amount must be greater than zero");

    const now = Date.now();
    const paymentId = payment.id || `rcpt_${now}_${Math.random().toString(16).slice(2, 6)}`;
    const storeId = String(invoice.store_id || storeRegistryService.getActiveStore()?.id || "1");

    // 1. Insert payment record
    const pRec: any = {
      id: paymentId,
      store_id: storeId,
      invoice_id: invoice.id,
      counter_id: counterId,
      payment_mode: payment.mode,
      amount: amt,
      reference_no: payment.reference_no,
      status: payment.status || "received",
      extra_fields: payment.extra_fields ? JSON.stringify(payment.extra_fields) : undefined,
      notes: payment.notes || "Receipt against pending balance",
      received_by: operator,
      created_at: now,
      updated_at: now,
    };
    await sqliteStorage.insertRecord("invoice_payments", paymentId, pRec as unknown as Record<string, unknown>);

    // 2. Update Invoice paid_amount and payment_status
    const newPaid = Math.round(((Number(invoice.paid_amount) || 0) + amt + Number.EPSILON) * 100) / 100;
    const gTotal = Math.round(((Number(invoice.grand_total) || 0) + Number.EPSILON) * 100) / 100;
    const newStatus = newPaid >= gTotal - 0.01 ? "paid" : "partially_paid";

    await sqliteStorage.insertRecord("invoices", invoice.id, {
      ...invoice,
      paid_amount: newPaid,
      payment_status: newStatus,
      updated_at: now,
    });

    // 3. Update customer outstanding if registered
    if (invoice.customer_id) {
      const cust = await sqliteStorage.findById<any>("customers", invoice.customer_id);
      if (cust) {
        await sqliteStorage.insertRecord("customers", invoice.customer_id, {
          ...cust,
          current_balance: Math.max(0, (Number(cust.current_balance) || 0) - amt),
          outstanding_balance: Math.max(0, (Number(cust.outstanding_balance) || 0) - amt),
          updated_at: now,
        });
      }
    }

    // 4. The counter's drawer is not touched here. Once this receipt reaches the
    // server's payment door, the shift the server holds counts it (T3.2/T3.3).

    return { success: true, newPaidAmount: newPaid, newStatus };
  }

  /**
   * Check store rules for locking invoices:
   * 1. Already cancelled bills are locked
   * 2. Bills older than maxDays (default 30) are locked
   */
  checkInvoiceLockStatus(invoice: InvoiceRecord, maxDays = 30): { isLocked: boolean; lockReason?: string } {
    if (invoice.status === "cancelled") {
      return { isLocked: true, lockReason: "This invoice is cancelled and cannot be edited." };
    }

    const invDate = new Date(invoice.invoice_date);
    const now = new Date();
    const diffDays = Math.floor((now.getTime() - invDate.getTime()) / (1000 * 60 * 60 * 24));

    if (diffDays > maxDays) {
      return {
        isLocked: true,
        lockReason: `Invoice is ${diffDays} days old (exceeds ${maxDays}-day editing limit). Please issue a Sales Return / Credit Note instead.`,
      };
    }

    return { isLocked: false };
  }

  /**
   * Release the edit lock a counter holds on an invoice. Safe to call when the
   * terminal is offline: the lock also expires server-side after five minutes.
   */
  async releaseInvoiceLock(invoiceId: string, counterCode = "C01"): Promise<boolean> {
    try {
      const baseUrl = onlineTransactionService.getEffectiveBaseUrl();
      const res = await fetch(`${baseUrl}/api/invoices/${encodeURIComponent(invoiceId)}/unlock`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Store-Id": String(storeRegistryService.getActiveStore()?.id || ""),
        },
        body: JSON.stringify({ counter_code: counterCode }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

}

export const invoiceManagementService = new InvoiceManagementService();
