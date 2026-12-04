import { getResolvedApiBaseUrl } from "../../config/env";
import { APP_VERSION } from "../../config/version";
import { storeRegistryService } from "../auth/storeRegistryService";
import { pullAndApply, type PullClient, type PullResponse } from "./deltaPullService";
import { QueueV2Drainer } from "./queueV2Drain";
import { SyncOrchestrator, type SyncPhase, type SyncRunResult, type SyncTrigger } from "./syncOrchestrator";
import { NoticeChannel, type Notice } from "./noticeChannel";
import { SyncTriggers } from "./syncTriggers";
import { fetchWithSyncRetry } from "./syncBackoff";
import { getSyncProtocol } from "./syncProtocol";

/**
 * SYNC-105/110 / T6.1–T6.2: the thing that actually runs on a counter —
 * the boot pipeline (critical masters first so billing can start, then the
 * queue), the notice channel that wakes it when the server moves, and the
 * triggers that ask it to run.
 */
export const PHASE_TYPES: Record<Exclude<SyncPhase, "push">, string[]> = {
  critical: ["product", "product_batch", "price_list", "price_list_item", "lookup"],
  masters: ["party", "salesperson"],
  documents: [],
  derived: [],
};

/** The feed's shape this build understands; the server answers anything else with a resync. */
export const SYNC_SCHEMA_VERSION = 1;

export async function buildSyncHeaders(storeId: string): Promise<Record<string, string>> {
  const headers: Record<string, string> = { Accept: "application/json", "X-App-Version": APP_VERSION };
  const hasServerStore = storeId !== "" && !/^store_/i.test(storeId);
  if (hasServerStore) {
    headers["X-Store-Id"] = storeId;
    headers["Store-Id"] = storeId;
  }

  try {
    const { storeDeviceService } = await import("../auth/storeDeviceService");
    const deviceHeaders = await storeDeviceService.getDeviceAuthHeaders(storeId);
    if (deviceHeaders["X-Device-Token"]) headers["X-Device-Token"] = deviceHeaders["X-Device-Token"];
    if (deviceHeaders["X-Device-UUID"]) headers["X-Device-UUID"] = deviceHeaders["X-Device-UUID"];
  } catch {
    // Unpaired install: the server refuses anonymous tenant reads.
  }

  return headers;
}

export class BackendPullClient implements PullClient {
  constructor(private baseUrl?: string) {}

  async pull(
    storeId: string,
    cursors: Record<string, number>,
    types?: string[],
    epoch?: number,
  ): Promise<PullResponse> {
    const params = new URLSearchParams();
    for (const type of types ?? []) {
      params.append("types[]", type);
      params.set(`cursors[${type}]`, String(cursors[type] ?? 0));
    }
    params.set("limit", "500");
    params.set("schema_version", String(SYNC_SCHEMA_VERSION));
    // A restore moves the epoch; sending ours lets the server say so instead of
    // serving rows from a lineage these cursors never saw.
    if (epoch !== undefined) params.set("epoch", String(epoch));

    const res = await fetchWithSyncRetry(`${this.baseUrl || getResolvedApiBaseUrl()}/api/sync/pull?${params.toString()}`, {
      headers: await buildSyncHeaders(storeId),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) {
      throw new Error(`Pull v2 HTTP ${res.status}: ${body?.message || res.statusText}`);
    }

    return body as PullResponse;
  }
}

export class BackendNoticeClient {
  constructor(private baseUrl?: string) {}

  async fetchNotice(storeId: string, since: Notice | null, waitSeconds: number): Promise<Notice> {
    const params = new URLSearchParams();
    if (since) {
      params.set("since_seq", String(since.seq));
      params.set("epoch", String(since.epoch));
    }
    if (waitSeconds > 0) params.set("wait", String(waitSeconds));

    const res = await fetchWithSyncRetry(`${this.baseUrl || getResolvedApiBaseUrl()}/api/sync/notice?${params.toString()}`, {
      headers: await buildSyncHeaders(storeId),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) {
      throw new Error(`Notice HTTP ${res.status}: ${body?.message || res.statusText}`);
    }

    return { epoch: Number(body.epoch) || 1, seq: Number(body.seq) || 0 };
  }
}

export interface SyncRuntimeDeps {
  storeId: string;
  pullClient?: PullClient;
  drainer?: Pick<QueueV2Drainer, "drain">;
  noticeFetch?: (since: Notice | null, waitSeconds: number) => Promise<Notice>;
  pullDocuments?: (trigger: SyncTrigger) => Promise<void>;
  onRun?: (result: SyncRunResult) => void;
  /** SYNC-111 / T6.5: pull the owner's settings document so switches apply live. */
  refreshSettings?: () => Promise<void>;
  /** How often settings are re-read on ordinary runs; boot and manual always read. */
  settingsRefreshMs?: number;
  now?: () => number;
  random?: () => number;
  longPollSeconds?: number;
}

export class SyncRuntime {
  readonly orchestrator: SyncOrchestrator;
  readonly triggers: SyncTriggers;
  private notice: NoticeChannel;
  private lastSettingsRefresh = 0;

  constructor(private deps: SyncRuntimeDeps) {
    const storeId = deps.storeId;
    const pullClient = deps.pullClient ?? new BackendPullClient();
    const drainer = deps.drainer ?? new QueueV2Drainer();
    const noticeClient = new BackendNoticeClient();

    this.orchestrator = new SyncOrchestrator({
      runPhase: async (phase, trigger) => {
        if (phase === "push") {
          const outcome = await drainer.drain();
          if (outcome.transportError) {
            throw new Error(outcome.transportError);
          }
          return;
        }

        if (phase === "documents") {
          await deps.pullDocuments?.(trigger);
          return;
        }

        const types = PHASE_TYPES[phase];
        if (types.length > 0) {
          if (getSyncProtocol() === "v1") {
            // SYN-005 / T8.4: the store is off the v2 feed; the kept v1
            // master-delta pull applies the same masters for this phase.
            const { cloudDeltaSyncService } = await import("./cloudDeltaSyncService");
            const { masterDeltaClient } = await import("./masterDeltaFetch");
            await cloudDeltaSyncService.pullMasterDelta(masterDeltaClient(storeId));
          } else {
            await pullAndApply(storeId, pullClient, types);
          }
        }
        if (phase === "masters") {
          await this.refreshSettingsIfDue(trigger);
        }
      },
      onResult: deps.onRun,
    });

    this.triggers = new SyncTriggers({ run: (trigger) => this.orchestrator.run(trigger), now: deps.now });

    this.notice = new NoticeChannel(
      {
        fetchNotice: (since, waitSeconds) =>
          deps.noticeFetch ? deps.noticeFetch(since, waitSeconds) : noticeClient.fetchNotice(storeId, since, waitSeconds),
        onNotice: async () => {
          await this.orchestrator.run("notice");
        },
        random: deps.random,
      },
      { longPollSeconds: deps.longPollSeconds ?? 0 }
    );
  }

  /** Boot pull (billing gate + background phases), then start listening. */
  start(): Promise<SyncRunResult> {
    this.notice.start();
    return this.orchestrator.boot();
  }

  stop(): void {
    this.notice.stop();
  }

  /**
   * Boot, a manual Sync now, and the first run after mount always read the
   * settings document; ordinary notice/interval runs share one read per window.
   * A failed read keeps the cached document; the next run tries again.
   */
  private async refreshSettingsIfDue(trigger: SyncTrigger): Promise<void> {
    if (!this.deps.refreshSettings) return;
    const now = (this.deps.now ?? Date.now)();
    const interval = this.deps.settingsRefreshMs ?? 60_000;
    const due =
      trigger === "boot" ||
      trigger === "manual" ||
      this.lastSettingsRefresh === 0 ||
      now - this.lastSettingsRefresh >= interval;
    if (!due) return;

    try {
      await this.deps.refreshSettings();
      this.lastSettingsRefresh = now;
    } catch {
      // The till keeps the settings it has; freshness is retried next run.
    }
  }

  noticeChannel(): NoticeChannel {
    return this.notice;
  }
}

export function activeStoreId(): string {
  return String(storeRegistryService.getActiveStore()?.id || "");
}