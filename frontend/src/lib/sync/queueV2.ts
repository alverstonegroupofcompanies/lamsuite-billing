/**
 * SYNC-107 / SYNC-108: the v2 queue contract on the till.
 *
 * Every queued write has a stable queue id, a store sequence and (for masters)
 * the version it started from. The drain follows store sequence, never
 * insertion luck, and stops feeding documents once a master ahead of them was
 * refused — a bill must not land against a product the server just rejected.
 */

export interface QueueV2Like {
  id: string;
  queue_id?: string;
  store_seq?: number;
  entity_type: string;
  entity_id: string;
  status: "pending" | "in_progress" | "failed" | "synced";
  created_at?: number;
  stranded_refused?: boolean;
  conflict_state?: string;
  next_retry_at?: number;
}

export const MASTER_TYPES: ReadonlySet<string> = new Set([
  "product",
  "party",
  "customer",
  "supplier",
  "lookup",
  "unit",
  "charge_head",
  "group",
  "brand",
  "manufacturer",
  "discount_schema",
  "tax_rate",
  "expense_head",
  "bank",
  "settings",
  "setting",
  "staff",
  "staff_user",
  "salesperson",
  "price_list",
]);

/** UUIDv4 shape; the server treats it as an opaque key. */
export function newQueueId(random: () => number = Math.random): string {
  const hex = (n: number) =>
    Array.from({ length: n }, () => Math.floor(random() * 16).toString(16)).join("");
  const variant = (8 + Math.floor(random() * 4)).toString(16);

  return `${hex(8)}-${hex(4)}-4${hex(3)}-${variant}${hex(3)}-${hex(12)}`;
}

export function nextStoreSeq(rows: Array<{ store_seq?: number }>): number {
  return rows.reduce((max, row) => Math.max(max, Number(row.store_seq) || 0), 0) + 1;
}

/** Store sequence first; a row that predates v2 keeps its saved order. */
export function sortDrainOrder<T extends QueueV2Like>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const seqA = Number(a.store_seq) || 0;
    const seqB = Number(b.store_seq) || 0;
    if (seqA !== seqB) return seqA - seqB;
    const byTime = (a.created_at || 0) - (b.created_at || 0);
    if (byTime !== 0) return byTime;
    return String(a.queue_id ?? a.id).localeCompare(String(b.queue_id ?? b.id));
  });
}

export function isRefused(row: QueueV2Like): boolean {
  if (row.stranded_refused) return true;
  if (row.status !== "failed") return false;
  // A barcode clash is not settled either: documents naming the twin product
  // must wait until a person merges it.
  return row.conflict_state === "rejected" || row.conflict_state === "merge_offer";
}

export interface DrainPlan<T extends QueueV2Like> {
  drainable: T[];
  waiting: Array<{ item: T; reason: "master_refused" | "waiting_on_rejected_master"; blocked_by?: string }>;
}

/**
 * Items go out in order until a master is refused. That master and everything
 * behind it wait for a person (Sync centre) rather than being skipped or sent
 * in a different order.
 */
export function planDrain<T extends QueueV2Like>(rows: T[]): DrainPlan<T> {
  const plan: DrainPlan<T> = { drainable: [], waiting: [] };
  let barrier: T | null = null;

  for (const row of sortDrainOrder(rows)) {
    if (row.status === "synced" || row.status === "in_progress") {
      continue;
    }

    if (barrier !== null) {
      plan.waiting.push({
        item: row,
        reason: "waiting_on_rejected_master",
        blocked_by: barrier.queue_id ?? barrier.id,
      });
      continue;
    }

    if (MASTER_TYPES.has(row.entity_type) && isRefused(row)) {
      barrier = row;
      plan.waiting.push({ item: row, reason: "master_refused" });
      continue;
    }

    plan.drainable.push(row);
  }

  return plan;
}

export interface RestartCandidate {
  id: string;
  status: string;
}

/**
 * A kill during a push leaves rows marked in_progress; nothing else will ever
 * pick them up. They go back to pending, keeping their payload and sequence.
 * Returns the ids that were restored.
 */
export async function recoverInFlightRows(
  loadAll: () => Promise<RestartCandidate[]>,
  save: (row: RestartCandidate) => Promise<void>
): Promise<string[]> {
  const rows = await loadAll();
  const stuck = rows.filter((row) => row.status === "in_progress");

  for (const row of stuck) {
    await save({ ...row, status: "pending" });
  }

  return stuck.map((row) => row.id);
}