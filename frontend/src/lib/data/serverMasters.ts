import { apiRequest, type ApiRequestOptions } from "./transport";
import type { MasterKind } from "./types";

/**
 * ONL-001 — master writes are server writes too.
 *
 * A dialog that adds a product, a party or a salesperson gets the server's row
 * back (with its server id); nothing is written locally first and reconciled
 * later. Reads live in `serverSearch`.
 */

interface MasterDoor {
  collection: string;
}

const DOORS: Record<MasterKind, MasterDoor> = {
  product: { collection: "/api/products" },
  party: { collection: "/api/customers" },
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
