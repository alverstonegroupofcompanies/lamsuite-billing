import { sqliteStorage } from "../db/sqliteStorage";
import { canonicalizeInvoiceIdentity, clearInvoiceChildren } from "../db/invoiceCacheIdentity";
import { cacheServerInvoiceCharges } from "../db/invoiceChargeMirror";
import type { InvoiceRecord } from "../billing/invoiceManagementService";
import { companySettingsService } from "../settings/companySettingsService";
import { getStoreTimezone, toStoreDateString } from "../dateTimeUtils";
import { storeDeviceService } from "../auth/storeDeviceService";
import { counterSessionService } from "../auth/counterSessionService";
import { storeRegistryService } from "../auth/storeRegistryService";
import { onlineTransactionService } from "./onlineTransactionService";

/**
 * The invoice list is tenant data: the server answers it only to the counter's own
 * credential. Every caller here used to send the store id and no token, which the
 * device guard refused with 401 — silently, because the caller fell back to the
 * till's own cache. A bill another counter or the panel wrote therefore reached the
 * reports only when someone happened to open it, and the sales register of a store
 * billed from two tills showed one till's half.
 */
export const normalizeServerPayments = (raw: unknown): InvoiceRecord["payments"] => {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return raw.map((p: any, idx: number) => ({
    id: String(p.id ?? idx),
    invoice_id: String(p.invoice_id ?? ""),
    store_id: p.store_id ? String(p.store_id) : undefined,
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
  })) as InvoiceRecord["payments"];
};

/** The one shape a server bill takes in the till's cache and on the bills screen. */
export function serverInvoiceToRecord(
  sinv: any,
  storeId: string,
  timeZone?: string
): InvoiceRecord {
  return {
    id: String(sinv.id),
    external_id: sinv.external_id ?? undefined,
    store_id: String(sinv.store_id || storeId),
    module_key: sinv.module_key || "invoice",
    invoice_number: sinv.invoice_number,
    invoice_date: toStoreDateString(sinv.invoice_date, timeZone),
    customer_id: sinv.customer_id ? String(sinv.customer_id) : undefined,
    customer_name: sinv.customer_name || "Walk-in Customer",
    customer_phone: sinv.customer_phone || sinv.customer?.phone || (sinv as any).phone || "",
    customer_gstin: sinv.customer_gstin || "",
    subtotal: Number(sinv.subtotal) || 0,
    taxable_subtotal: sinv.taxable_subtotal != null ? Number(sinv.taxable_subtotal) || 0 : undefined,
    discount_total: Number(sinv.discount_total) || 0,
    tax_total: Number(sinv.tax_total) || 0,
    cgst_total: Number(sinv.cgst_total) || 0,
    sgst_total: Number(sinv.sgst_total) || 0,
    igst_total: Number(sinv.igst_total) || 0,
    round_off: Number(sinv.round_off) || 0,
    grand_total: Number(sinv.grand_total) || 0,
    paid_amount:
      sinv.paid_amount != null ? Number(sinv.paid_amount) || 0 : Number(sinv.grand_total) || 0,
    payment_mode: sinv.payment_mode || "Cash",
    payment_status: sinv.payment_status || "paid",
    payments: normalizeServerPayments(sinv.payments),
    status: sinv.status || "issued",
    user_counter: sinv.counter_code ? `Counter ${sinv.counter_code}` : sinv.user_counter || "Counter 01",
    sync_state: "synced",
    created_at: sinv.created_at ? new Date(sinv.created_at).getTime() : Date.now(),
    updated_at: sinv.updated_at ? new Date(sinv.updated_at).getTime() : Date.now(),
  };
}

/**
 * Writes one server bill, its lines, tenders and income ledgers under the single key
 * this device keeps for that document. A bill the till has revised but not pushed is
 * left alone: the server snapshot predates its edits.
 */
export async function ingestServerInvoice(
  sinv: any,
  storeId: string,
  timeZone?: string
): Promise<"ingested" | "skipped"> {
  const identity = await canonicalizeInvoiceIdentity({
    id: sinv.id,
    external_id: sinv.external_id,
    invoice_number: sinv.invoice_number,
    store_id: sinv.store_id || storeId,
  });
  if (identity.skip || !identity.canonicalKey) return "skipped";

  const invoiceKey = identity.canonicalKey;
  const rec = { ...serverInvoiceToRecord(sinv, storeId, timeZone), id: invoiceKey };
  await sqliteStorage.insertRecord("invoices", invoiceKey, rec as unknown as Record<string, unknown>);
  await clearInvoiceChildren(invoiceKey);

  if (Array.isArray(sinv.items)) {
    for (const item of sinv.items) {
      const itemKey = `item_${item.id || Math.random()}`;
      await sqliteStorage.insertRecord("invoice_items", itemKey, {
        id: itemKey,
        invoice_id: invoiceKey,
        product_id: String(item.product_id),
        product_name: item.product_name,
        hsn_code: item.hsn_code,
        batch_no: item.batch_no,
        expiry_date: item.expiry_date,
        qty: Number(item.qty || 0),
        loose_qty: Number(item.loose_qty || 0),
        units_per_pack: Number(item.units_per_pack || 1),
        unit_price: Number(item.unit_price || 0),
        mrp: Number(item.mrp || item.unit_price || 0),
        discount_percent: Number(item.discount_percent || 0),
        discount_amount: Number(item.discount_amount || 0),
        taxable_amount: item.taxable_amount != null ? Number(item.taxable_amount) : undefined,
        gst_percent: Number(item.gst_percent || 0),
        tax_amount: Number(item.tax_amount || 0),
        cgst_amount: Number(item.cgst_amount || 0),
        sgst_amount: Number(item.sgst_amount || 0),
        igst_amount: Number(item.igst_amount || 0),
        cess_amount: Number(item.cess_amount || 0),
        total_amount: Number(item.total_amount || 0),
      });
    }
  }

  const payments = normalizeServerPayments(sinv.payments);
  if (payments) {
    for (const p of payments) {
      await sqliteStorage.insertRecord("invoice_payments", p.id, {
        ...p,
        invoice_id: invoiceKey,
        store_id: String(sinv.store_id || storeId),
      } as unknown as Record<string, unknown>);
    }
  }

  // The list carries the ledgers now, so the report's charges column and the
  // return reversal both read them without a per-bill detail fetch.
  if (Array.isArray(sinv.charges)) {
    await cacheServerInvoiceCharges(sinv.charges, invoiceKey, String(sinv.store_id || storeId));
  }

  return "ingested";
}

export interface ServerInvoicePullRequest {
  /** The server store id. A local registry key ("store_main") cannot address the server. */
  storeId?: string;
  page?: number;
  perPage?: number;
  maxPages?: number;
  startDate?: string;
  endDate?: string;
  status?: string;
  paymentMode?: string;
  search?: string;
  /** Only bills the server touched at or after this instant (background poll). */
  updatedSince?: string;
  timeoutMs?: number;
  /** Whole-pull budget across pages; the register cannot wait longer than this. */
  deadlineMs?: number;
  /** Bypass the short-lived reuse of an identical recent pull. */
  force?: boolean;
}

export interface ServerInvoicePullResult {
  /** False when the server refused or could not be reached; the local book still answers. */
  ok: boolean;
  status: number;
  invoices: any[];
  page: number;
  lastPage: number;
  total: number;
  totalStoreInvoices: number;
  ingested: number;
  skipped: number;
  /** Newest server updated_at seen, for the poll's watermark. */
  latestUpdatedAt: string | null;
}

const RECENT_TTL_MS = 20_000;
const MAX_CACHED_PULLS = 12;
const recentPulls = new Map<string, { at: number; result: ServerInvoicePullResult }>();
const inFlight = new Map<string, Promise<ServerInvoicePullResult>>();

function resolveActiveStoreId(): string {
  try {
    const reg = storeRegistryService.getActiveStore();
    const fromRegistry = String(reg?.id || "");
    if (fromRegistry && !/^store_/i.test(fromRegistry)) return fromRegistry;
  } catch {}
  try {
    const fromCounter = String(counterSessionService.state().storeId || "");
    if (fromCounter && !/^store_/i.test(fromCounter)) return fromCounter;
  } catch {}
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      const fromStorage = String(window.localStorage.getItem("lamsuite_active_store_id") || "");
      if (fromStorage && !/^store_/i.test(fromStorage)) return fromStorage;
    } catch {}
  }
  return "";
}

const emptyResult = (page: number): ServerInvoicePullResult => ({
  ok: false,
  status: 0,
  invoices: [],
  page,
  lastPage: 0,
  total: 0,
  totalStoreInvoices: 0,
  ingested: 0,
  skipped: 0,
  latestUpdatedAt: null,
});

/**
 * Pulls the store's bills from the server and writes them into the till's cache.
 * Pages forward until the last page, the page budget or the deadline — whichever
 * comes first — so a register over a busy month still answers quickly.
 */
export async function pullServerInvoices(
  req: ServerInvoicePullRequest = {}
): Promise<ServerInvoicePullResult> {
  let storeId = String(req.storeId || "").trim();
  if (!storeId) storeId = resolveActiveStoreId();
  if (!storeId || /^store_/i.test(storeId)) return emptyResult(req.page ?? 1);

  const page = Math.max(1, Number(req.page) || 1);
  const perPage = Math.min(500, Math.max(1, Number(req.perPage) || 100));
  const maxPages = Math.max(1, Number(req.maxPages) || 1);
  const timeoutMs = Math.max(500, Number(req.timeoutMs) || 4000);
  const deadline = Date.now() + Math.max(timeoutMs, Number(req.deadlineMs) || timeoutMs);
  const updatedSince = String(req.updatedSince || "").trim();
  const status = String(req.status || "").trim();
  const paymentMode = String(req.paymentMode || "").trim();
  const search = String(req.search || "").trim();

  const key = [
    storeId,
    page,
    perPage,
    maxPages,
    req.startDate || "",
    req.endDate || "",
    status.toLowerCase() === "all" ? "" : status,
    paymentMode.toLowerCase() === "all" ? "" : paymentMode,
    search,
    updatedSince,
  ].join("|");

  if (!req.force) {
    const cached = recentPulls.get(key);
    if (cached && Date.now() - cached.at < RECENT_TTL_MS) return cached.result;
    const running = inFlight.get(key);
    if (running) return running;
  }

  const run = performPull({
    storeId,
    page,
    perPage,
    maxPages,
    updatedSince,
    startDate: req.startDate,
    endDate: req.endDate,
    status,
    paymentMode,
    search,
    timeoutMs,
    deadline,
  });

  if (!req.force) {
    inFlight.set(key, run);
    run.finally(() => inFlight.delete(key)).catch(() => {});
  }

  const result = await run;
  if (!req.force && result.ok) {
    if (recentPulls.size >= MAX_CACHED_PULLS) {
      const oldest = [...recentPulls.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) recentPulls.delete(oldest[0]);
    }
    recentPulls.set(key, { at: Date.now(), result });
  }
  return result;
}

async function performPull(args: {
  storeId: string;
  page: number;
  perPage: number;
  maxPages: number;
  updatedSince: string;
  startDate?: string;
  endDate?: string;
  status?: string;
  paymentMode?: string;
  search?: string;
  timeoutMs: number;
  deadline: number;
}): Promise<ServerInvoicePullResult> {
  const result = emptyResult(args.page);

  const deviceHeaders = await storeDeviceService
    .getDeviceAuthHeaders()
    .catch(() => ({}) as Record<string, string>);

  // The token is the tenant authority: when it names a different server store than
  // the caller passed, asking for the other one would be refused as a violation.
  let storeId = args.storeId;
  const tokenStore = String(deviceHeaders["X-Store-Id"] || "");
  if (tokenStore && tokenStore !== storeId) storeId = tokenStore;

  const headers: Record<string, string> = { Accept: "application/json", ...deviceHeaders };
  if (!headers["X-Store-Id"]) {
    headers["X-Store-Id"] = storeId;
    headers["Store-Id"] = storeId;
  }

  let timeZone: string | undefined;
  try {
    timeZone = getStoreTimezone(companySettingsService.getSettings());
  } catch {}

  const baseUrl = onlineTransactionService.getEffectiveBaseUrl();
  let latestUpdated = 0;

  for (let p = args.page; p < args.page + args.maxPages; p++) {
    if (p > result.lastPage && result.lastPage > 0) break;
    if (p > args.page && Date.now() > args.deadline) break;

    const query = new URLSearchParams();
    query.set("store_id", storeId);
    query.set("page", String(p));
    query.set("per_page", String(args.perPage));
    if (args.startDate) query.set("start_date", args.startDate);
    if (args.endDate) query.set("end_date", args.endDate);
    if (args.status && args.status.toLowerCase() !== "all") query.set("status", args.status);
    if (args.paymentMode && args.paymentMode.toLowerCase() !== "all") {
      query.set("payment_mode", args.paymentMode);
    }
    if (args.search) query.set("search", args.search);
    if (args.updatedSince) query.set("updated_since", args.updatedSince);

    const res = await fetch(`${baseUrl}/api/invoices?${query.toString()}`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(args.timeoutMs),
    });

    if (!res.ok) {
      const body = await res.json().catch(() => null);
      result.ok = false;
      result.status = res.status;
      if (res.status === 401 || res.status === 403) return result;
      const message = body?.message ? `: ${body.message}` : "";
      throw new Error(`Invoice pull HTTP ${res.status}${message}`);
    }

    const json = await res.json();
    const rows: any[] = Array.isArray(json) ? json : json.data || [];
    if (Array.isArray(json) && result.lastPage === 0) {
      result.lastPage = 1;
      result.total = rows.length;
      result.totalStoreInvoices = rows.length;
    } else {
      result.total = json.total !== undefined ? json.total : rows.length;
      result.totalStoreInvoices =
        json.total_store_invoices !== undefined ? json.total_store_invoices : result.total;
      result.lastPage = json.last_page || 1;
    }

    for (const sinv of rows) {
      const outcome = await ingestServerInvoice(sinv, storeId, timeZone);
      if (outcome === "ingested") result.ingested++;
      else result.skipped++;
      const stamp = sinv.updated_at ? new Date(sinv.updated_at).getTime() : 0;
      if (stamp > latestUpdated) latestUpdated = stamp;
    }
    result.invoices.push(...rows);
    result.ok = true;

    if (Date.now() > args.deadline) break;
  }

  result.latestUpdatedAt = latestUpdated > 0 ? new Date(latestUpdated).toISOString() : null;
  return result;
}

export const invoicePullService = { pullServerInvoices, ingestServerInvoice, normalizeServerPayments };