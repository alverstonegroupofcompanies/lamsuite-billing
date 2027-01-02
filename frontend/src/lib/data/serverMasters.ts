import { apiRequest, ServerRefusal, type ApiRequestOptions } from "./transport";
import { memoryCache, type CacheScope } from "./memoryCache";
import { masterReplica } from "./masterReplica";
import type { MasterKind } from "./types";

/**
 * ONL-001 / T3.1 — the masters this till shows are the server's.
 *
 * Writes go to the door that owns the row and return its reply (with the server
 * id); nothing is written locally first and reconciled later. Reads go to
 * `/api/till/masters/*` and are held in `memoryCache` only — a screen that needs
 * the newest answer passes `force`, and a write drops the tags it touched.
 * A type-ahead over the same rows lives in `serverSearch`.
 */

interface MasterDoor {
  collection: string;
}

const DOORS: Record<MasterKind, MasterDoor> = {
  product: { collection: "/api/products" },
  // T3.1: the whole party directory — customer, supplier, doctor, patient — is the
  // server's `parties` table, and the till writes it through the same rules the
  // panel applies. `/api/customers` stays the customer-only door for old clients.
  party: { collection: "/api/till/masters/parties" },
  salesperson: { collection: "/api/salespeople" },
};

/** The server names a customer `customer`; the seam calls the kind `party`. */
const RECORD_KEYS: Record<MasterKind, string[]> = {
  product: ["product"],
  party: ["party", "customer"],
  salesperson: ["salesperson"],
};

export interface SaveMasterDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
}

export interface SaveMasterOptions extends SaveMasterDeps {
  /** Present when editing; absent when creating. */
  id?: string | number | null;
  key?: string;
}

export interface MasterReply {
  id: string | number;
  raw: Record<string, unknown>;
}

export async function saveMaster(
  kind: MasterKind,
  payload: Record<string, unknown>,
  options: SaveMasterOptions = {},
): Promise<MasterReply> {
  const door = DOORS[kind];
  if (!door) throw new Error(`Unknown master kind: ${String(kind)}`);

  const editing = options.id !== undefined && options.id !== null && options.id !== "";
  const response = await apiRequest<Record<string, unknown>>({
    method: editing ? "PUT" : "POST",
    path: editing ? `${door.collection}/${encodeURIComponent(String(options.id))}` : door.collection,
    body: payload,
    idempotencyKey: options.key,
    fetchFn: options.fetchFn,
    identity: options.identity,
    timeoutMs: options.timeoutMs,
  });

  const body = response.body ?? {};
  let record: Record<string, unknown> | undefined;
  for (const key of RECORD_KEYS[kind]) {
    const candidate = body[key];
    if (candidate && typeof candidate === "object") {
      record = candidate as Record<string, unknown>;
      break;
    }
  }
  record ??= (body.data as Record<string, unknown> | undefined) ?? body;

  const id = record.id ?? body.id;
  if (id === undefined || id === null) {
    throw new Error("The server answered without the saved master's id.");
  }

  return { id: id as string | number, raw: record };
}

/** A new batch on a product is its own server row; opening stock posts with it. */
export async function saveBatch(
  productId: string | number,
  payload: Record<string, unknown>,
  options: SaveMasterDeps & { key?: string } = {},
): Promise<MasterReply> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "POST",
    path: `/api/products/${encodeURIComponent(String(productId))}/batches`,
    body: payload,
    idempotencyKey: options.key,
    fetchFn: options.fetchFn,
    identity: options.identity,
    timeoutMs: options.timeoutMs,
  });

  const body = response.body ?? {};
  const record = (body.batch as Record<string, unknown> | undefined) ?? body;
  const id = record.id ?? body.id;
  if (id === undefined || id === null) {
    throw new Error("The server answered without the saved batch's id.");
  }
  return { id: id as string | number, raw: record };
}

/** Update an existing batch on a product (e.g. batch-specific units_per_pack). */
export async function updateBatch(
  productId: string | number,
  batchId: string | number,
  payload: Record<string, unknown>,
  options: SaveMasterDeps & { key?: string } = {},
): Promise<MasterReply> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "PUT",
    path: `/api/products/${encodeURIComponent(String(productId))}/batches/${encodeURIComponent(String(batchId))}`,
    body: payload,
    idempotencyKey: options.key,
    fetchFn: options.fetchFn,
    identity: options.identity,
    timeoutMs: options.timeoutMs,
  });

  const body = response.body ?? {};
  const record = (body.batch as Record<string, unknown> | undefined) ?? body;
  const id = record.id ?? body.id ?? batchId;
  return { id: id as string | number, raw: record };
}

/** Attach a secondary barcode (optionally linked to a unit) to an existing product. */
export async function attachProductBarcode(
  productId: string | number,
  barcode: string,
  unitName?: string,
  options: SaveMasterDeps & { key?: string } = {},
): Promise<Record<string, unknown>> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "POST",
    path: `/api/products/${encodeURIComponent(String(productId))}/barcodes`,
    body: { barcode, unit_name: unitName || undefined },
    idempotencyKey: options.key,
    fetchFn: options.fetchFn,
    identity: options.identity,
    timeoutMs: options.timeoutMs,
  });
  return response.body ?? {};
}

/** Resolve a scanned barcode against product barcodes and optional batch barcodes. */
export async function resolveScannedBarcode(
  code: string,
  allowBatchBarcode = true,
  options: SaveMasterDeps = {},
): Promise<{
  found: boolean;
  barcode: string;
  unit_name?: string | null;
  product?: Record<string, unknown>;
  batch?: Record<string, unknown> | null;
}> {
  try {
    const response = await apiRequest<Record<string, unknown>>({
      method: "GET",
      path: `/api/till/barcodes/resolve?code=${encodeURIComponent(code)}&allow_batch_barcode=${allowBatchBarcode ? "1" : "0"}`,
      fetchFn: options.fetchFn,
      identity: options.identity,
      timeoutMs: options.timeoutMs,
    });
    const body = response.body ?? {};
    return {
      found: Boolean(body.found),
      barcode: String(body.barcode ?? code),
      unit_name: (body.unit_name as string | null | undefined) ?? null,
      product: body.product as Record<string, unknown> | undefined,
      batch: (body.batch as Record<string, unknown> | null | undefined) ?? null,
    };
  } catch {
    return { found: false, barcode: code };
  }
}

/** Deactivation is a server soft delete; the till only mirrors it afterwards. */
export async function deleteProduct(
  id: string | number,
  options: SaveMasterDeps & { key?: string } = {},
): Promise<void> {
  await apiRequest({
    method: "DELETE",
    path: `/api/products/${encodeURIComponent(String(id))}`,
    idempotencyKey: options.key,
    fetchFn: options.fetchFn,
    identity: options.identity,
    timeoutMs: options.timeoutMs,
  });
}

export const saveProduct = (
  payload: Record<string, unknown>,
  options: Omit<SaveMasterOptions, "id"> & { id?: string | number | null } = {},
): Promise<MasterReply> => saveMaster("product", payload, options);

export const saveParty = (
  payload: Record<string, unknown>,
  options: Omit<SaveMasterOptions, "id"> & { id?: string | number | null } = {},
): Promise<MasterReply> => saveMaster("party", payload, options);

export const saveSalesperson = (
  payload: Record<string, unknown>,
  options: Omit<SaveMasterOptions, "id"> & { id?: string | number | null } = {},
): Promise<MasterReply> => saveMaster("salesperson", payload, options);

/** Every master write carries a key so a dropped answer can be retried safely. */
export function masterWriteKey(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
}

/* -------------------------------------------------------------------------- */
/* T3.1 — the read model                                                      */
/* -------------------------------------------------------------------------- */

export type MasterEntity = "product" | "party" | "batch" | "salesperson" | "lookup";

/** `master_lookups` as the server stores it: the symbol is `code`, the rest is `config`. */
export interface ServerLookup {
  id: number | string;
  type: string;
  name: string;
  code?: string | null;
  description?: string | null;
  config?: Record<string, unknown> | null;
  is_active: boolean;
  store_id?: number | string | null;
}

export interface MasterReadParams {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Shorter than the scope's cap, never longer — the cache owns the ceiling. */
  ttlMs?: number;
  /** Ignore the held copy — what a screen does immediately after it saves. */
  force?: boolean;
  /** Ask for one page of a long list; the cache key carries it. */
  page?: number;
  page_size?: number;
  /** Narrow on the server: the same `q` the type-ahead sends, the same door answers. */
  q?: string;
  /** Only for `product`: match `q` anywhere in the fields, not only at their start. */
  match?: "contains";
  /** Only for `product`: a scanned code, matched whole on the main or extra barcodes. */
  barcode?: string;
  /** Only for `party` (customer/supplier/doctor/patient) and `lookup` (unit/charge_head). */
  type?: string;
  /** Only for `party`: `frequent` ranks by how often the store bills the customer. */
  sort?: string;
  /** Only for `batch`. */
  productId?: number | string;
}

const ROW_KEYS: Record<MasterEntity, string[]> = {
  product: ["products", "data"],
  party: ["parties", "customers", "data"],
  batch: ["batches", "data"],
  salesperson: ["salespeople", "people", "data"],
  lookup: ["lookups", "data"],
};

const COLLECTIONS: Record<MasterEntity, string> = {
  product: "products",
  party: "parties",
  batch: "batches",
  salesperson: "salespeople",
  lookup: "lookups",
};

/** A batch row carries stock, so it lives and dies on the stock clock. */
function scopeOf(entity: MasterEntity): CacheScope {
  return entity === "batch" ? "stock" : "masters";
}

/** `masters:lookup:unit` and `stock:batch:7` are different answers about different rows. */
function cacheKey(entity: MasterEntity, params: MasterReadParams): string {
  const parts: string[] = [scopeOf(entity), entity];
  if ((entity === "lookup" || entity === "party") && params.type) parts.push(params.type);
  if (entity === "batch" && params.productId !== undefined) parts.push(String(params.productId));
  // A search is its own held answer: the full list must stay whole for the screen
  // that scrolls it, and the narrowed one must not be reused for another term.
  // "Most billed" and "all by name" are different answers about the same rows.
  if (params.sort) parts.push(`s${params.sort}`);
  if (params.q) parts.push(`q${params.q.toLowerCase()}`);
  if (params.barcode) parts.push(`b${params.barcode}`);
  if (params.page !== undefined) parts.push(`p${params.page}`);
  return parts.join(":");
}

/** The most one request may ask for — the masters door's own ceiling. */
const DOOR_PAGE_MAX = 2000;

/** Lists a screen needs every row of. Lookups already answer whole. */
const PAGED_ENTITIES: ReadonlySet<MasterEntity> = new Set(["product", "batch", "party", "salesperson"]);

async function readMasters<T>(
  entity: MasterEntity,
  params: MasterReadParams,
): Promise<T[]> {
  const key = cacheKey(entity, params);

  const readOne = async (page: number | undefined, pageSize: number | undefined) => {
    const response = await apiRequest<Record<string, unknown>>({
      method: "GET",
      path: `/api/till/masters/${COLLECTIONS[entity]}`,
      query: {
        type: entity === "party" || entity === "lookup" ? params.type : undefined,
        sort: entity === "party" ? params.sort : undefined,
        product_id: entity === "batch" ? params.productId : undefined,
        q: params.q,
        match: entity === "product" ? params.match : undefined,
        barcode: entity === "product" ? params.barcode : undefined,
        page,
        page_size: pageSize,
      },
      fetchFn: params.fetchFn,
      identity: params.identity,
      signal: params.signal,
      timeoutMs: params.timeoutMs,
    });

    const body = response.body ?? {};
    const total = Number(body.total_count);
    for (const rowKey of ROW_KEYS[entity]) {
      const rows = body[rowKey];
      if (Array.isArray(rows)) return { rows: rows as T[], total };
    }
    const data = body.data;
    if (data && typeof data === "object" && Array.isArray((data as Record<string, unknown>).data)) {
      return { rows: (data as Record<string, unknown>).data as T[], total };
    }

    throw new Error(`The server answered the ${entity} list without a list in it.`);
  };

  // A caller that names no window wants the whole list, however long it is.
  const whole =
    PAGED_ENTITIES.has(entity) && params.page === undefined && params.page_size === undefined && !params.barcode;

  return memoryCache.load(key, async () => {
    // The till's own copy first; the server when it cannot answer.
    if (entity === "lookup" && params.type && params.page === undefined && params.page_size === undefined && !params.q) {
      const local = await masterReplica.lookups(params.type);
      if (local) return local as T[];
    }
    if (entity === "product" || entity === "batch" || entity === "party") {
      const local = await masterReplica.answer(entity, params);
      if (local) return local as T[];
    }
    if (!whole) return (await readOne(params.page, params.page_size)).rows;

    const first = await readOne(1, DOOR_PAGE_MAX);
    if (!(first.total > first.rows.length) || first.rows.length === 0) return first.rows;

    // The first answer says how long the list is; the rest are asked for together.
    const pages = Math.ceil(first.total / first.rows.length);
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, i) => readOne(i + 2, DOOR_PAGE_MAX)),
    );

    // A row written between two pages can shift onto both.
    const byId = new Map<string, T>();
    for (const row of [first, ...rest].flatMap((answer) => answer.rows)) {
      byId.set(String((row as { id?: unknown }).id), row);
    }
    return [...byId.values()];
  }, { scope: scopeOf(entity), force: params.force, ttlMs: params.ttlMs });
}

/**
 * How many rows a master list holds on the server, as the list door's own
 * `total_count` says — not the length of the page this till holds, which stops
 * at the page size on a long catalogue. Asks for a one-row page and keeps nothing,
 * so a count read straight after a save or an import is the store's figure.
 */
export async function countMasters(
  entity: Exclude<MasterEntity, "lookup" | "salesperson">,
  params: Pick<MasterReadParams, "fetchFn" | "identity" | "signal" | "timeoutMs"> = {},
): Promise<number> {
  const local = await masterReplica.page(entity, { page: 1, page_size: 1 });
  if (local) return local.total;

  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: `/api/till/masters/${COLLECTIONS[entity]}`,
    query: { page: 1, page_size: 1 },
    fetchFn: params.fetchFn,
    identity: params.identity,
    signal: params.signal,
    timeoutMs: params.timeoutMs,
  });
  const total = Number((response.body ?? {}).total_count);
  if (!Number.isFinite(total)) {
    throw new Error(`The server answered the ${entity} list without a total.`);
  }
  return total;
}

export const listProducts = (params: MasterReadParams = {}): Promise<Record<string, unknown>[]> =>
  readMasters("product", params);

export interface ProductPageParams extends Pick<MasterReadParams, "fetchFn" | "identity" | "signal" | "timeoutMs"> {
  q?: string;
  page: number;
  page_size: number;
}

/**
 * One page of the catalogue with the server's count of everything that matches.
 * The masters screen scrolls through these, so nothing is held: a page read after
 * a save or an import is the store's.
 */
export async function listProductPage(
  params: ProductPageParams,
): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const local = await masterReplica.page("product", {
    q: params.q,
    match: params.q ? "contains" : undefined,
    page: params.page,
    page_size: params.page_size,
  });
  if (local && (local.total > 0 || !params.q)) return local;

  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/till/masters/products",
    query: {
      q: params.q || undefined,
      // A search on this screen matches the middle of a name, not only its start.
      match: params.q ? "contains" : undefined,
      page: params.page,
      page_size: params.page_size,
    },
    fetchFn: params.fetchFn,
    identity: params.identity,
    signal: params.signal,
    timeoutMs: params.timeoutMs,
  });
  const body = response.body ?? {};
  const rows = body.products;
  const total = Number(body.total_count);
  if (!Array.isArray(rows) || !Number.isFinite(total)) {
    throw new Error("The server answered the product list without a list in it.");
  }
  return { rows: rows as Record<string, unknown>[], total };
}

/** One page of the batch register, each row naming its product. */
export async function listBatchPage(params: {
  q?: string;
  productId?: string | number;
  page: number;
  page_size: number;
}): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const query = { q: params.q || undefined, match: params.q ? ("contains" as const) : undefined };
  const local = await masterReplica.page("batch", {
    ...query,
    productId: params.productId,
    page: params.page,
    page_size: params.page_size,
    names: true,
  });
  if (local && (local.total > 0 || !params.q)) return local;

  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/till/masters/batches",
    query: { ...query, product_id: params.productId, page: params.page, page_size: params.page_size, names: 1 },
  });
  const rows = response.body?.batches;
  const total = Number(response.body?.total_count);
  if (!Array.isArray(rows) || !Number.isFinite(total)) {
    throw new Error("The server answered the batch list without a list in it.");
  }
  return { rows: rows as Record<string, unknown>[], total };
}

/**
 * One product by id. The masters door is a list door, and a catalogue longer than
 * a page means a row can be named by an id the held list does not carry — a batch
 * event from another counter, a line restored from a draft. The store still comes
 * from the token, so an id from another branch answers as missing.
 */
export async function fetchProduct(
  id: string | number,
  params: MasterReadParams = {},
): Promise<Record<string, unknown> | null> {
  const local = await masterReplica.product(id);
  if (local) return local;

  let body: Record<string, unknown>;
  try {
    const response = await apiRequest<Record<string, unknown>>({
      method: "GET",
      path: `/api/products/${encodeURIComponent(String(id))}`,
      fetchFn: params.fetchFn,
      identity: params.identity,
      signal: params.signal,
      timeoutMs: params.timeoutMs,
    });
    body = response.body ?? {};
  } catch (refusal) {
    // Another branch's product is a product this store does not have, not a request
    // that went wrong.
    if (refusal instanceof ServerRefusal && refusal.status === 404) return null;
    throw refusal;
  }

  const record =
    (body.product as Record<string, unknown> | undefined) ??
    (body.data as Record<string, unknown> | undefined) ??
    body;

  return record.id === undefined || record.id === null ? null : record;
}

export const listParties = (params: MasterReadParams = {}): Promise<Record<string, unknown>[]> =>
  readMasters("party", params);

/**
 * One party by id, for an id the held page does not carry (a bill recalled from
 * another counter, a line restored from a draft). The door is store-scoped by the
 * token, so an id from another branch answers as missing.
 */
export async function fetchParty(
  id: string | number,
  params: MasterReadParams = {},
): Promise<Record<string, unknown> | null> {
  let body: Record<string, unknown>;
  try {
    const response = await apiRequest<Record<string, unknown>>({
      method: "GET",
      path: `/api/customers/${encodeURIComponent(String(id))}`,
      fetchFn: params.fetchFn,
      identity: params.identity,
      signal: params.signal,
      timeoutMs: params.timeoutMs,
    });
    body = response.body ?? {};
  } catch (refusal) {
    if (refusal instanceof ServerRefusal && refusal.status === 404) return null;
    throw refusal;
  }

  const record =
    (body.party as Record<string, unknown> | undefined) ??
    (body.customer as Record<string, unknown> | undefined) ??
    (body.data as Record<string, unknown> | undefined) ??
    body;

  return record.id === undefined || record.id === null ? null : record;
}

export const listBatches = (params: MasterReadParams = {}): Promise<Record<string, unknown>[]> =>
  readMasters("batch", params);

export const listSalespeople = (params: MasterReadParams = {}): Promise<Record<string, unknown>[]> =>
  readMasters("salesperson", params);

export const listLookups = (type: string, params: MasterReadParams = {}): Promise<ServerLookup[]> =>
  readMasters<ServerLookup>("lookup", { ...params, type });

/**
 * A change was written here, so the copies this device holds are wrong now.
 * The live notice does the same thing for another counter's change; this is the
 * one that must not wait for the socket.
 */
export function invalidateMasters(...entities: MasterEntity[]): void {
  for (const entity of entities) memoryCache.dropTag(entity);
}

/**
 * The keys holding one store's answers, named so a module outside the seam — the
 * type-ahead, whose questions are per keystroke — can drop the same copies.
 */
export const MASTER_CACHE_KEYS = {
  products: (page?: number, q?: string): string => cacheKey("product", { page, q }),
  parties: (type?: string, page?: number, q?: string): string => cacheKey("party", { type, page, q }),
  salespeople: (page?: number, q?: string): string => cacheKey("salesperson", { page, q }),
  batches: (productId?: number | string, page?: number, q?: string): string => cacheKey("batch", { productId, page, q }),
  lookups: (type: string, page?: number, q?: string): string => cacheKey("lookup", { type, page, q }),
};

/**
 * A row the till wrote through the server, folded into the copy it holds.
 *
 * The server authored the row, so putting it in the held list is not the till
 * keeping its own books: the list still dies on the clock it was born on
 * (`memoryCache.replace` keeps the expiry), and a list nobody is holding stays
 * unheld so the next screen asks the server. This is what lets a cashier edit a
 * price and see it on the same bill without refetching a thousand rows.
 */
function mirrorRow(key: string, row: Record<string, unknown>, remove = false): void {
  const held = memoryCache.peek<Record<string, unknown>[]>(key);
  if (!Array.isArray(held)) return;

  const id = String(row.id ?? "");
  const index = held.findIndex((existing) => String(existing.id) === id);
  if (index < 0) {
    if (remove || id === "") return;
    memoryCache.replace(key, [...held, row]);
    return;
  }

  if (remove) {
    memoryCache.replace(key, held.filter((_, at) => at !== index));
    return;
  }

  const next = [...held];
  next[index] = row;
  memoryCache.replace(key, next);
}

export const mirrorHeldProduct = (row: Record<string, unknown>): void =>
  mirrorRow(MASTER_CACHE_KEYS.products(), row);

export const removeHeldProduct = (id: string | number): void =>
  mirrorRow(MASTER_CACHE_KEYS.products(), { id }, true);

/** A batch row belongs to the batch list of the product it was read for. */
export const mirrorHeldBatch = (row: Record<string, unknown>): void =>
  mirrorRow(MASTER_CACHE_KEYS.batches(String(row.product_id ?? "")), row);

/**
 * A party is listed both by kind (the POS customer box, the supplier picker) and
 * whole (the masters directory), so a row the server authored is folded into both
 * copies the device is holding.
 */
export function mirrorHeldParty(row: Record<string, unknown>): void {
  mirrorRow(MASTER_CACHE_KEYS.parties(), row);
  const type = row.type === undefined ? undefined : String(row.type);
  if (type) mirrorRow(MASTER_CACHE_KEYS.parties(type), row);
}

/**
 * A store switch and a sign-out. The server scopes every answer by the token that
 * asked, so the copy of the old store's catalogue is not merely useless — it is
 * the wrong store's, and a screen that reads it would sell the wrong price.
 */
export function clearMastersScope(): void {
  memoryCache.clear();
}

export interface LookupWriteOptions extends SaveMasterDeps {
  key?: string;
}

async function sendLookup(
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body: Record<string, unknown> | undefined,
  options: LookupWriteOptions,
): Promise<Record<string, unknown>> {
  try {
    const response = await apiRequest<Record<string, unknown>>({
      method,
      path,
      body,
      idempotencyKey: options.key,
      fetchFn: options.fetchFn,
      identity: options.identity,
      timeoutMs: options.timeoutMs,
    });
    return response.body ?? {};
  } catch (refusal) {
    // A 409 here is the server describing the rows that block it, which the caller
    // turns into a choice for the operator — not a request that went wrong.
    if (refusal instanceof ServerRefusal && refusal.status === 409) {
      return refusal.body ?? { code: refusal.code, message: refusal.message };
    }
    throw refusal;
  }
}

/** Creating a unit, a charge head or a schedule is a keyed server write. */
export async function createLookup(
  payload: Record<string, unknown>,
  options: LookupWriteOptions = {},
): Promise<MasterReply> {
  const body = await sendLookup("POST", "/api/till/masters/lookups", payload, options);
  invalidateMasters("lookup");
  const record = (body.lookup as Record<string, unknown> | undefined) ?? body;
  const id = record.id ?? body.id;
  if (id === undefined || id === null) {
    throw new Error("The server answered without the saved lookup's id.");
  }
  return { id: id as string | number, raw: record };
}

export async function updateLookup(
  id: number | string,
  payload: Record<string, unknown>,
  options: LookupWriteOptions = {},
): Promise<MasterReply> {
  const body = await sendLookup(
    "PUT",
    `/api/till/masters/lookups/${encodeURIComponent(String(id))}`,
    payload,
    options,
  );
  invalidateMasters("lookup");
  const record = (body.lookup as Record<string, unknown> | undefined) ?? body;
  return { id: (record.id ?? id) as string | number, raw: record };
}

/**
 * A unit assigned to products, or a charge head a posted bill used, is not
 * deletable until those rows are moved onto a replacement. The server names both
 * so the dialog can offer the change instead of failing on a number.
 */
export class LookupInUse extends Error {
  readonly references: unknown[];
  readonly candidates: unknown[];

  constructor(message: string, references: unknown[], candidates: unknown[]) {
    super(message);
    this.name = "LookupInUse";
    this.references = references;
    this.candidates = candidates;
  }
}

export async function deleteLookup(
  id: number | string,
  options: LookupWriteOptions & { reassignTo?: number | string } = {},
): Promise<number> {
  const body = await sendLookup(
    "DELETE",
    `/api/till/masters/lookups/${encodeURIComponent(String(id))}`,
    options.reassignTo === undefined ? undefined : { reassign_to: options.reassignTo },
    options,
  );

  if (body.reassignment_required === true || body.code === "LOOKUP_IN_USE") {
    throw new LookupInUse(
      String(body.message ?? "This record is still in use."),
      (body.referencing_products ?? body.referencing_bills ?? body.references ?? []) as unknown[],
      (body.candidate_units ?? body.candidate_heads ?? body.candidates ?? []) as unknown[],
    );
  }

  invalidateMasters("lookup");

  return Number(body.reassigned_count ?? 0);
}

/**
 * What a delete would be refused for, read without attempting it: the rows still
 * naming this unit or head, and the replacements that could take them.
 */
export async function lookupReferences(
  id: number | string,
  options: SaveMasterDeps = {},
): Promise<{ references: unknown[]; candidates: unknown[] }> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: `/api/till/masters/lookups/${encodeURIComponent(String(id))}/references`,
    fetchFn: options.fetchFn,
    identity: options.identity,
    timeoutMs: options.timeoutMs,
  });

  const body = response.body ?? {};

  return {
    references: (body.references ?? []) as unknown[],
    candidates: (body.candidates ?? []) as unknown[],
  };
}

/** Restore the store's default unit / charge head set; the server decides what is unused. */
export async function resetLookups(
  type: "unit" | "charge_head",
  options: LookupWriteOptions = {},
): Promise<{ seeded: string[]; removed: string[]; kept: string[] }> {
  const body = await sendLookup("POST", `/api/till/masters/lookups/reset-${type === "unit" ? "units" : "charge-heads"}`, {}, options);
  invalidateMasters("lookup");
  return {
    seeded: (body.seeded as string[] | undefined) ?? [],
    removed: (body.removed as string[] | undefined) ?? [],
    kept: (body.kept as string[] | undefined) ?? [],
  };
}

