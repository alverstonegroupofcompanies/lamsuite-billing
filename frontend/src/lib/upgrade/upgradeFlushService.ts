import { prefs } from "../prefs";

export interface LegacyPendingItem {
  id: string;
  idempotency_key: string;
  entity_type: string;
  action: "create" | "update" | "delete";
  payload: Record<string, unknown>;
}

export interface LegacyProbeResult {
  hasLegacyDb: boolean;
  dbPath: string | null;
  pendingItems: LegacyPendingItem[];
}

export interface FlushItemOutcome {
  id: string;
  idempotencyKey: string;
  status: "accepted" | "duplicate" | "rejected" | "failed";
  error?: string;
}

export interface FlushReport {
  allSucceeded: boolean;
  pushed: number;
  failed: number;
  outcomes: FlushItemOutcome[];
}

export interface UpgradeBridge {
  probeLegacyDb: () => Promise<LegacyProbeResult>;
  wipeLegacyFiles: () => Promise<{ wiped: boolean; removed: string[] }>;
}

export const defaultBrowserUpgradeBridge: UpgradeBridge = {
  async probeLegacyDb() {
    return { hasLegacyDb: false, dbPath: null, pendingItems: [] };
  },
  async wipeLegacyFiles() {
    return { wiped: true, removed: [] };
  },
};

export async function probeLegacyInstall(bridge: UpgradeBridge): Promise<LegacyProbeResult> {
  return bridge.probeLegacyDb();
}

export async function flushPendingChanges(
  items: LegacyPendingItem[],
  pushItem: (item: LegacyPendingItem) => Promise<{ ok: boolean; status: "accepted" | "duplicate" | "rejected"; error?: string }>
): Promise<FlushReport> {
  const outcomes: FlushItemOutcome[] = [];
  let pushed = 0;
  let failed = 0;

  for (const item of items) {
    try {
      const res = await pushItem(item);
      if (res.ok && (res.status === "accepted" || res.status === "duplicate")) {
        pushed += 1;
        outcomes.push({ id: item.id, idempotencyKey: item.idempotency_key, status: res.status });
      } else {
        failed += 1;
        outcomes.push({
          id: item.id,
          idempotencyKey: item.idempotency_key,
          status: res.status === "rejected" ? "rejected" : "failed",
          error: res.error || "Server rejected item",
        });
      }
    } catch (err) {
      failed += 1;
      outcomes.push({
        id: item.id,
        idempotencyKey: item.idempotency_key,
        status: "failed",
        error: err instanceof Error ? err.message : "Network error during flush",
      });
    }
  }

  return {
    allSucceeded: failed === 0,
    pushed,
    failed,
    outcomes,
  };
}

/**
 * Removes legacy business keys while keeping user preferences
 * and OS secure storage device token intact, and wipes legacy DB files
 * ONLY when `flushReport.allSucceeded` is true.
 */
export async function completeUpgradeWipe(
  bridge: UpgradeBridge,
  flushReport: FlushReport
): Promise<{ wiped: boolean; removed: string[] }> {
  if (!flushReport.allSucceeded) {
    throw new Error("UPGRADE_ABORTED_UNFLUSHED_ITEMS");
  }

  const result = await bridge.wipeLegacyFiles();
  prefs.clearNonPrefKeys();

  return result;
}
