import { SyncRuntime, PHASE_TYPES } from "./syncRuntime";
import { syncQueueService } from "./syncQueueService";
import { syncStatusStore } from "./syncStatusStore";
import { checkAndRepairDriftFromServer } from "./syncDriftService";
import { companySettingsService } from "../settings/companySettingsService";

/**
 * SYNC-110 / T6.1–T6.3: one runtime per open store. Boot starts the pipeline
 * and the notice channel; reconnect and returning to the tab ask for a run;
 * the badge is fed from the queue and the runs themselves.
 */
interface Mounted {
  storeId: string;
  runtime: SyncRuntime;
  cleanup: () => void;
}

let mounted: Mounted | null = null;

// SYN-004 / T7.1: the integrity check is a boot/manual exercise, not a
// per-beat one; at most once every six hours on a long-lived counter.
let lastDriftCheck = 0;
const DRIFT_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

function maybeCheckDrift(storeId: string): void {
  if (!navigator.onLine) return;
  const now = Date.now();
  if (lastDriftCheck !== 0 && now - lastDriftCheck < DRIFT_CHECK_INTERVAL_MS) return;
  lastDriftCheck = now;
  checkAndRepairDriftFromServer(storeId).catch(() => {});
}

export function startCounterSyncRuntime(storeId: string): void {
  if (!storeId || mounted?.storeId === storeId) return;

  stopCounterSyncRuntime();

  const runtime = new SyncRuntime({
    storeId,
    refreshSettings: async () => {
      await companySettingsService.fetchRemoteSettings(storeId);
    },
    onRun: (result) => {
      if (result.failures.length > 0) {
        const first = result.failures[0];
        syncStatusStore.failed(first.phase, first.error);
        return;
      }
      syncStatusStore.pulled([...PHASE_TYPES.critical, ...PHASE_TYPES.masters, "document"]);
      if (result.trigger === "boot" || result.trigger === "manual") {
        maybeCheckDrift(storeId);
      }
    },
  });
  const unsubQueue = syncQueueService.subscribe((state) =>
    syncStatusStore.queue(state.unsentCount, state.isProcessing)
  );

  const onOnline = () => {
    syncStatusStore.network(true);
    runtime.triggers.online().catch(() => {});
  };
  const onOffline = () => syncStatusStore.network(false);
  const onVisibility = () => {
    runtime.triggers.visibility(!document.hidden);
  };
  const safety = window.setInterval(() => {
    runtime.triggers.tick();
  }, 60_000);

  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  document.addEventListener("visibilitychange", onVisibility);
  syncStatusStore.network(navigator.onLine);

  runtime.start().catch(() => {});

  mounted = {
    storeId,
    runtime,
    cleanup: () => {
      runtime.stop();
      unsubQueue();
      window.clearInterval(safety);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}

export function stopCounterSyncRuntime(): void {
  mounted?.cleanup();
  mounted = null;
}

export function currentSyncRuntime(): SyncRuntime | null {
  return mounted?.runtime ?? null;
}