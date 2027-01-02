import { toStoreDateString, addDaysToDateString } from "../dateTimeUtils";
import { memoryCache } from "../data/memoryCache";
import {
  fetchProduct,
  listBatchPage,
  listBatches,
  listProducts,
  MASTER_CACHE_KEYS,
  listProductPage,
  mirrorHeldBatch,
  mirrorHeldProduct,
  removeHeldProduct,
} from "../data/serverMasters";

/**
 * GAP-01 / T3.1 — the catalogue this counter sells from is the server's.
 *
 * The till used to answer "do we stock this?" from its own database, so a product
 * created at another counter, a price changed in the panel or a batch received in
 * a purchase reached this bill only at the next pull. Every list here is a read of
 * `/api/till/masters/*`, held in memory for the length of a screen's work and
 * dropped by the write that made it wrong (ONL-013). Nothing is written first and
 * reconciled later: the `upsert*` methods below only fold a row the server already
 * authored into the copy this device is holding.
 */
export type BatchStatus = "active" | "blocked" | "quarantined" | "expired";

export interface ProductBatch {
  id: string;
  product_id: string;
  batch_no: string;
  mfg_date?: string;
  expiry_date: string;
  stock_qty: number;
  mrp?: number;
  purchase_rate?: number;
  landed_cost_rate?: number;
  selling_rate?: number;
  units_per_pack?: number;
  scheme_rule?: string;
  mrp_includes_tax?: boolean;
  manufacturer_id?: string;
  manufacturer_name?: string;
  status?: BatchStatus;
  status_reason?: string;
  purchase_id?: string;
  supplier_id?: string;
  supplier_name?: string;
  supplier_invoice_no?: string;
  purchase_entry_no?: string;
  purchase_date?: string;
  barcode?: string;
  rack_location?: string;
  shelf_location?: string;
  store_id?: string;
}

/**
 * Parses any expiry string (ISO timestamp, YYYY-MM-DD, YYYY-MM, or MM/YY)
 * without time-zone shifting (e.g. 18:30Z UTC which represents midnight IST is preserved as intended day).
 */
export function parseExpiryDateParts(raw: string | null | undefined): { month: string; year: string; fullDateStr: string } | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;

  // Case: MM/YY or MM/YYYY (e.g. 10/27, 05/2028)
  const slashMatch = s.match(/^(\d{1,2})\/(\d{2,4})$/);
  if (slashMatch) {
    const m = slashMatch[1].padStart(2, "0");
    const y = slashMatch[2].length === 4 ? slashMatch[2].slice(-2) : slashMatch[2];
    const fullYear = slashMatch[2].length === 4 ? slashMatch[2] : `20${slashMatch[2]}`;
    return { month: m, year: y, fullDateStr: `${fullYear}-${m}-01` };
  }

  // Case: ISO timestamp with T, e.g. 2027-10-09T18:30:00.000000Z
  if (s.includes("T")) {
    const d = new Date(s);
    if (!isNaN(d.getTime())) {
      // Adding 5.5 hours (+05:30 IST) gives the intended calendar date in India
      const istTime = new Date(d.getTime() + 5.5 * 3600 * 1000);
      const m = String(istTime.getUTCMonth() + 1).padStart(2, "0");
      const y = String(istTime.getUTCFullYear()).slice(-2);
      const fullYear = String(istTime.getUTCFullYear());
      const day = String(istTime.getUTCDate()).padStart(2, "0");
      return { month: m, year: y, fullDateStr: `${fullYear}-${m}-${day}` };
    }
  }

  // Case: YYYY-MM-DD or YYYY-MM
  const dashMatch = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/);
  if (dashMatch) {
    const fullYear = dashMatch[1];
    const y = fullYear.slice(-2);
    const m = dashMatch[2].padStart(2, "0");
    const day = dashMatch[3] ? dashMatch[3].padStart(2, "0") : "01";
    return { month: m, year: y, fullDateStr: `${fullYear}-${m}-${day}` };
  }

  return null;
}

/** Formats an expiry date string as MM/YY for display */
export function formatExpiryDisplay(raw: string | null | undefined): string {
  const parts = parseExpiryDateParts(raw);
  if (!parts) return raw ? String(raw) : "—";
  return `${parts.month}/${parts.year}`;
}

/** Check if batch expiry date is in the past relative to reference date */
export const isBatchExpired = (expiryDate: string, referenceDate: Date = new Date()): boolean => {
  if (!expiryDate) return false;
  const parts = parseExpiryDateParts(expiryDate);
  const todayStr = toStoreDateString(referenceDate);
  if (parts) {
    if (parts.fullDateStr.endsWith("-01") && (expiryDate.length === 7 || expiryDate.includes("/"))) {
      return `${parts.fullDateStr.slice(0, 7)}` < todayStr.slice(0, 7);
    }
    return parts.fullDateStr < todayStr;
  }
  return expiryDate < todayStr;
};

/** A batch can be selected in billing if its status is active, it is not expired (or override allowed), and out-of-stock batches are allowed when allowNegativeStock is true */
export const isBatchSelectable = (
  batch: ProductBatch,
  referenceDate: Date = new Date(),
  allowNegativeStock = true,
  allowExpired = false
): boolean => {
  const status = (batch.status || "active").toLowerCase();
  if (status === "blocked" || status === "quarantined" || status === "expired") return false;
  const isExpired = isBatchExpired(batch.expiry_date, referenceDate);
  if (isExpired && !allowExpired) return false;
  const isOutOfStock = (batch.stock_qty || 0) <= 0;
  if (isOutOfStock && !allowNegativeStock) return false;
  return true;
};

/** Returns true if a non-expired batch expires within `warningDays` days. */
export const isBatchNearExpiry = (
  batch: ProductBatch,
  warningDays = 90,
  referenceDate: Date = new Date()
): boolean => {
  const expiryDate = parseExpiryDateParts(batch.expiry_date)?.fullDateStr;
  if (!expiryDate) return false;
  const todayStr = toStoreDateString(referenceDate);
  if (expiryDate < todayStr) return false;
  const limitDate = addDaysToDateString(todayStr, Math.max(0, warningDays));
  return expiryDate <= limitDate;
};

export type BatchListRow = ProductBatch & { product_name: string; product_units_per_pack?: number };

export interface ProductItem {
  id: string;
  name: string;
  print_name?: string;
  barcode?: string | null;
  secondary_barcodes?: string[];
  hsn_sac_code?: string;
  category_id?: string;
  brand_id?: string;
  manufacturer_id?: string;
  unit_id?: string;
  mrp: number;
  sel_rate: number;
  ptr?: number;
  pts?: number;
  ptss?: number;
  gst_percent: number;
  units_per_pack: number;
  unit_name?: string;
  sub_unit_name?: string;
  allow_loose_sale?: boolean;
  /** Billed in loose units only; null or absent follows the store setting. */
  loose_only?: boolean | null;
  loose_selling_rate?: number;
  loose_mrp?: number;
  precision?: number;
  generic_name?: string;
  strength?: string;
  rack_location?: string;
  shelf_location?: string;
  reorder_level?: number;
  current_stock?: number;
  schedule_type?: "H" | "H1" | "X" | "G" | "NONE";
  is_active: boolean;
  external_id?: string;
  /** Store this catalog row belongs to (P-STORE-SCOPE: products are per-store). */
  store_id?: string;
  /** Kept for legacy rows; every row written through the seam is "synced". */
  sync_state?: "pending" | "synced";
}

/** The server hands decimals back as strings and booleans as 0/1. */
function num(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function text(value: unknown): string | undefined {
  return value === null || value === undefined || value === "" ? undefined : String(value);
}

/** Absent means active: a list row that never carried the flag was never withdrawn. */
function isActive(value: unknown): boolean {
  return value !== false && value !== 0 && value !== "0" && value !== "false";
}

function toProduct(row: Record<string, unknown>): ProductItem {
  const schedule = text(row.schedule_code) ?? text(row.schedule_type);

  return {
    id: String(row.id),
    name: String(row.name ?? ""),
    print_name: text(row.print_name),
    barcode: text(row.barcode),
    secondary_barcodes: Array.isArray(row.secondary_barcodes)
      ? (row.secondary_barcodes as unknown[]).map(String)
      : [],
    hsn_sac_code: text(row.hsn_sac_code),
    category_id: text(row.category_id),
    brand_id: text(row.brand_id),
    manufacturer_id: text(row.manufacturer_id),
    unit_id: text(row.unit_id),
    mrp: num(row.mrp),
    sel_rate: num(row.sel_rate),
    ptr: num(row.ptr),
    pts: num(row.pts),
    ptss: num(row.ptss),
    gst_percent: num(row.gst_percent),
    units_per_pack: num(row.units_per_pack, 1),
    unit_name: text(row.unit_name),
    sub_unit_name: text(row.sub_unit_name),
    allow_loose_sale: isActive(row.allow_loose_sale) && row.allow_loose_sale !== undefined,
    loose_only: row.loose_only === null || row.loose_only === undefined ? null : isActive(row.loose_only),
    loose_selling_rate: row.loose_selling_rate === undefined ? undefined : num(row.loose_selling_rate),
    loose_mrp: row.loose_mrp === undefined ? undefined : num(row.loose_mrp),
    precision: row.precision === undefined ? undefined : num(row.precision),
    generic_name: text(row.generic_name),
    strength: text(row.strength),
    rack_location: text(row.rack_location),
    shelf_location: text(row.shelf_location),
    reorder_level: num(row.reorder_level),
    current_stock: num(row.current_stock),
    schedule_type: schedule === "NONE" ? undefined : (schedule as ProductItem["schedule_type"]),
    is_active: isActive(row.is_active),
    external_id: text(row.external_id),
    store_id: text(row.store_id),
    sync_state: "synced",
  };
}

function toBatch(row: Record<string, unknown>): ProductBatch {
  return {
    id: String(row.id),
    product_id: String(row.product_id),
    batch_no: String(row.batch_no ?? ""),
    mfg_date: text(row.mfg_date),
    expiry_date: String(row.expiry_date ?? ""),
    stock_qty: num(row.stock_qty),
    mrp: row.mrp === undefined ? undefined : num(row.mrp),
    purchase_rate: row.purchase_rate === undefined ? undefined : num(row.purchase_rate),
    landed_cost_rate: row.landed_cost_rate === undefined ? undefined : num(row.landed_cost_rate),
    selling_rate: row.selling_rate === undefined ? undefined : num(row.selling_rate),
    units_per_pack:
      row.units_per_pack !== undefined && row.units_per_pack !== null && Number(row.units_per_pack) >= 1
        ? Math.trunc(Number(row.units_per_pack))
        : undefined,
    scheme_rule: text(row.scheme_rule),
    mrp_includes_tax: row.mrp_includes_tax === undefined ? undefined : isActive(row.mrp_includes_tax),
    manufacturer_id: text(row.manufacturer_id),
    manufacturer_name: text(row.manufacturer_name),
    status: (text(row.status)?.toLowerCase() as BatchStatus) || "active",
    status_reason: text(row.status_reason),
    purchase_id: text(row.purchase_id),
    supplier_id: text(row.supplier_id),
    supplier_name: text(row.supplier_name),
    supplier_invoice_no: text(row.supplier_invoice_no),
    purchase_entry_no: text(row.purchase_entry_no),
    purchase_date: text(row.purchase_date),
    barcode: text(row.barcode),
    rack_location: text(row.rack_location),
    shelf_location: text(row.shelf_location),
    store_id: text(row.store_id),
  };
}

/** Effective pack size: batch-level units_per_pack wins over the product default. */
export function resolveBatchUnitsPerPack(
  product?: Pick<ProductItem, "units_per_pack"> | null,
  batch?: Pick<ProductBatch, "units_per_pack"> | null
): number {
  return Math.max(1, Number(batch?.units_per_pack) || Number(product?.units_per_pack) || 1);
}

/** A product carries the typed term in more than one place, and a scanner has no patience. */
function matches(row: ProductItem, needle: string): boolean {
  const fields = [
    row.name,
    row.print_name,
    row.generic_name,
    row.barcode,
    row.hsn_sac_code,
    ...(row.secondary_barcodes ?? []),
  ];
  return fields.some((field) => String(field ?? "").toLowerCase().includes(needle));
}

export class ProductsStore {
  /**
   * The store's catalogue, read from the server and held for the length of a
   * screen's work (ONL-013) — never on the device, so a price changed in the
   * panel is on this counter before the next bill rather than the next restart.
   * `force` is what a master screen asks for immediately after it saves.
   */
  async getAllProducts(force = false): Promise<ProductItem[]> {
    return (await listProducts({ force })).map(toProduct);
  }

  /** One page of the whole catalogue, searched on the server. */
  async getProductPage(params: { q?: string; page: number; page_size: number }): Promise<{ rows: ProductItem[]; total: number }> {
    const answer = await listProductPage(params);
    return { rows: answer.rows.map(toProduct), total: answer.total };
  }

  /**
   * One product, without reading the whole catalogue to find it: the held list if
   * there is one, else that row alone.
   */
  async getProductById(id: string, force = false): Promise<ProductItem | null> {
    const same = (row: ProductItem) => String(row.id) === String(id);
    const held = force ? undefined : this.heldProducts()?.find(same);
    if (held) return held;

    const raw = await fetchProduct(id).catch(() => null);
    if (raw) return toProduct(raw);

    // The by-id door knows the server's numeric id only.
    if (/^\d+$/.test(String(id))) return null;
    return (await this.getAllProducts(force)).find(same) ?? null;
  }

  private heldProducts(): ProductItem[] | undefined {
    return memoryCache.peek<Record<string, unknown>[]>(MASTER_CACHE_KEYS.products())?.map(toProduct);
  }

  /**
   * Warm the catalogue a screen is about to show. The store is the token's, so the
   * id a boot sequence passes changes nothing about the answer — it is there so a
   * caller can say which store it was standing in when it asked.
   */
  async ensureCatalogPopulated(_storeId?: string): Promise<{ populated: boolean; count: number; source: string }> {
    const rows = await this.getAllProducts(true);
    return { populated: rows.length > 0, count: rows.length, source: "server" };
  }

  /** A scan is answered by an exact match on the main code or any of the extra ones. */
  async findProductByBarcode(barcode: string): Promise<ProductItem | null> {
    const clean = String(barcode || "").trim();
    if (!clean) return null;

    const rows = (await listProducts({ barcode: clean })).map(toProduct);
    return rows.find((row) => row.is_active) ?? rows[0] ?? null;
  }

  /**
   * Type-ahead. The server searches the whole catalogue, anywhere in the fields,
   * prefix hits first. A held catalogue adds matches past the first 25; it is
   * never waited for, because a keystroke must not download every product.
   */
  async searchProducts(query: string): Promise<ProductItem[]> {
    const term = query.trim();
    if (!term) return [];
    const needle = term.toLowerCase();

    const server = (await listProducts({ q: term, match: "contains", page_size: 25, ttlMs: 0 }))
      .map(toProduct)
      .filter((row) => row.is_active);

    const catalogue = this.heldProducts();
    if (!catalogue) void this.getAllProducts().catch(() => {});

    const seen = new Set(server.map((row) => String(row.id)));
    const held = (catalogue ?? [])
      .filter((row) => row.is_active && !seen.has(String(row.id)) && matches(row, needle))
      .sort((a, b) => a.name.localeCompare(b.name));

    return [...server, ...held];
  }

  /** Cache write only: the server door (`serverMasters`) authored this row. */
  async upsertProduct(product: ProductItem): Promise<void> {
    mirrorHeldProduct(product as unknown as Record<string, unknown>);
  }

  /** Cache write only: deactivation goes through `deleteProduct` first. */
  async deactivateProduct(id: string): Promise<void> {
    removeHeldProduct(id);
  }

  /** Cache write only: a new batch goes through `saveBatch` first. */
  async upsertBatch(batch: ProductBatch): Promise<void> {
    mirrorHeldBatch(batch as unknown as Record<string, unknown>);
  }

  /** FEFO: the batch that leaves the shelf first is the one that expires first. */
  async getBatchesForProduct(productId: string, onlyInStock = true): Promise<ProductBatch[]> {
    const rows = (await listBatches({ productId })).map(toBatch);
    return rows
      .filter((batch) => !onlyInStock || batch.stock_qty > 0)
      .sort((a, b) => (a.expiry_date || "").localeCompare(b.expiry_date || ""));
  }

  /** One page of the batch register, searched by batch number, with product names. */
  async getBatchPage(params: {
    q?: string;
    productId?: string;
    page: number;
    page_size: number;
  }): Promise<{ rows: BatchListRow[]; total: number }> {
    const answer = await listBatchPage(params);
    // A server not yet updated sends no names: take them from the catalogue, as the screen used to.
    const names = answer.rows.some((row) => row.product_name === undefined)
      ? new Map((await this.getAllProducts()).map((p) => [p.id, p.name]))
      : null;
    return {
      rows: answer.rows.map((row) => {
        const batch = toBatch(row);
        return {
          ...batch,
          product_name: String(row.product_name ?? names?.get(batch.product_id) ?? ""),
          product_units_per_pack: Number(row.product_units_per_pack) || undefined,
        };
      }),
      total: answer.total,
    };
  }

  /** The store's whole batch register — for the screens that total over every batch. */
  async getAllBatches(force = false): Promise<ProductBatch[]> {
    return (await listBatches({ force })).map(toBatch);
  }

  async getEarliestExpiringBatch(productId: string): Promise<ProductBatch | null> {
    const batches = await this.getBatchesForProduct(productId, true);
    return batches.length > 0 ? batches[0] : null;
  }
}

export const productsStore = new ProductsStore();
