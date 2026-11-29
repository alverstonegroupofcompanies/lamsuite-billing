import { sqliteStorage } from "../db/sqliteStorage";
import { getResolvedApiBaseUrl } from "../../config/env";
import { syncCursorStore } from "./syncCursorStore";
import { pullAndApply, type PullClient } from "./deltaPullService";
import { BackendPullClient, buildSyncHeaders } from "./syncRuntime";

/**
 * SYN-004 / T7.1: the till's half of the integrity check. For each type the
 * server answers a count and a checksum of sorted (id, version) pairs; the till
 * computes the same over the rows it holds in the same window. Only a type that
 * disagrees is re-fetched — the queue and every other type stay as they are.
 *
 * A type with unsynced local writes is skipped rather than compared: the local
 * row is honestly ahead of the server, and pushing will reconcile it.
 */

export interface TypeChecksum {
  count: number;
  hash: string;
}

export type LocalChecksums = Record<string, TypeChecksum | null>;

export interface DriftItem {
  type: string;
  localCount: number | null;
  localHash: string | null;
  serverCount: number;
  serverHash: string;
}

export interface DriftReport {
  windowDays: number;
  drifted: DriftItem[];
  failed: string[];
}

export interface DriftDeps {
  storeId: string;
  serverChecksums: () => Promise<{ window_days?: number; types: Record<string, TypeChecksum> }>;
  localChecksums: (windowDays: number) => Promise<LocalChecksums>;
  repairType: (type: string) => Promise<void>;
  pullClient?: PullClient;
}

const PARTY_TABLES = ["customers", "suppliers", "doctors", "patients"];

const TABLES_FOR_TYPE: Record<string, string[]> = {
  product: ["products"],
  product_batch: ["product_batches"],
  party: PARTY_TABLES,
  salesperson: ["salespeople"],
  lookup: ["master_lookups"],
  price_list: ["price_lists"],
  price_list_item: ["price_list_items"],
};

/** Queue entity types that write locally into each feed type's tables. */
const QUEUE_TYPES_FOR_TYPE: Record<string, string[]> = {
  product: ["product", "product_batch"],
  product_batch: ["product", "product_batch"],
  party: ["party", "customer", "supplier", "doctor", "patient"],
  lookup: ["lookup", "unit", "charge_head"],
  price_list: ["price_list", "price_list_item"],
  price_list_item: ["price_list", "price_list_item"],
};

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function digestTables(tables: string[], cutoffMs: number): Promise<TypeChecksum> {
  const pairs: string[] = [];
  for (const table of tables) {
    const rows = await sqliteStorage.findAll<any>(table).catch(() => []);
    for (const row of rows) {
      if (!row || row.version === null || row.version === undefined) continue;
      const version = Number(row.version);
      if (!Number.isFinite(version) || version <= 0) continue;
      const updatedAt = row.updated_at ? Date.parse(String(row.updated_at)) : NaN;
      if (!Number.isFinite(updatedAt) || updatedAt < cutoffMs) continue;
      pairs.push(`${row.id}:${version}`);
    }
  }
  pairs.sort();
  return { count: pairs.length, hash: await sha256Hex(pairs.join("\n")) };
}

async function pendingTypes(): Promise<Set<string>> {
  const queued = await sqliteStorage.findAll<any>("sync_queue").catch(() => []);
  const types = new Set<string>();
  for (const item of queued) {
    if (!item || item.status === "synced") continue;
    if (typeof item.entity_type === "string") types.add(item.entity_type);
  }
  return types;
}

export async function localChecksumsFromStore(windowDays: number, now = Date.now()): Promise<LocalChecksums> {
  const cutoffMs = now - Math.max(1, windowDays) * 24 * 60 * 60 * 1000;
  const pending = await pendingTypes();
  const sums: LocalChecksums = {};

  for (const [type, tables] of Object.entries(TABLES_FOR_TYPE)) {
    const busy = (QUEUE_TYPES_FOR_TYPE[type] ?? [type]).some((queueType) => pending.has(queueType));
    // A skipped type is an explicit null: "no data to judge", never "drifted".
    sums[type] = busy ? null : await digestTables(tables, cutoffMs);
  }

  return sums;
}

async function fetchServerChecksums(storeId: string, days = 30): Promise<{ window_days?: number; types: Record<string, TypeChecksum> }> {
  const params = new URLSearchParams();
  params.set("days", String(days));
  const res = await fetch(`${getResolvedApiBaseUrl()}/api/sync/checksums?${params.toString()}`, {
    headers: await buildSyncHeaders(storeId),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) {
    throw new Error(`Checksums HTTP ${res.status}: ${body?.message || res.statusText}`);
  }
  return body;
}

export async function checkAndRepairDrift(deps: DriftDeps): Promise<DriftReport> {
  const server = await deps.serverChecksums();
  const windowDays = Number(server.window_days) || 30;
  const local = await deps.localChecksums(windowDays);

  const drifted: DriftItem[] = [];
  for (const [type, summary] of Object.entries(server.types || {})) {
    const mine = local[type];
    if (mine === null) continue; // Unsynced local writes: not comparable right now.
    if (!mine || mine.count !== summary.count || mine.hash !== summary.hash) {
      drifted.push({
        type,
        localCount: mine ? mine.count : null,
        localHash: mine ? mine.hash : null,
        serverCount: summary.count,
        serverHash: summary.hash,
      });
    }
  }

  const failed: string[] = [];
  for (const item of drifted) {
    try {
      await deps.repairType(item.type);
    } catch {
      failed.push(item.type);
    }
  }

  return { windowDays, drifted, failed };
}

/** Default wiring: clear the drifted type's cursor, then pull that type alone. */
export async function checkAndRepairDriftFromServer(storeId: string, pullClient?: PullClient): Promise<DriftReport> {
  const client = pullClient ?? new BackendPullClient();
  return checkAndRepairDrift({
    storeId,
    pullClient: client,
    serverChecksums: () => fetchServerChecksums(storeId),
    localChecksums: (days) => localChecksumsFromStore(days),
    repairType: async (type) => {
      await syncCursorStore.clearType(storeId, type);
      await pullAndApply(storeId, client, [type]);
    },
  });
}