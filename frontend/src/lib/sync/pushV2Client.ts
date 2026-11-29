import { getResolvedApiBaseUrl } from "../../config/env";
import { storeRegistryService } from "../auth/storeRegistryService";
import { DeviceAuthError, deviceAuthErrorFrom, isDeviceAuthFailure } from "../auth/deviceAuthFailure";

export interface PushV2Verdict {
  status: "accepted" | "duplicate" | "rejected" | "conflict";
  entity_type: string;
  entity_id?: string | null;
  server_version?: number | null;
  duplicate_of?: Record<string, unknown> | null;
  /** A different product already wears this barcode; merging is a choice. */
  merge_offer?: boolean;
  /** The server row was deleted after this till last saw it. */
  restore_available?: boolean;
  diff?: Record<string, { local: unknown; server: unknown }>;
  merged_fields?: string[];
  renumbered?: Array<Record<string, unknown>>;
  reason?: string;
  message?: string;
  field_errors?: Record<string, string[]>;
}

export interface PushV2Response {
  success: boolean;
  verdict: PushV2Verdict;
  error?: string;
  message?: string;
}

export interface PushV2Body {
  entity_type: string;
  action: string;
  entity_id?: string;
  payload: Record<string, unknown>;
  base_version?: number;
}

export interface PushV2Client {
  pushItem(item: PushV2Body, idempotencyKey: string): Promise<PushV2Response>;
}

export class BackendPushV2Client implements PushV2Client {
  constructor(private baseUrl?: string) {}

  private getEffectiveBaseUrl(): string {
    return this.baseUrl || getResolvedApiBaseUrl();
  }

  private async headers(activeStoreId: string, idempotencyKey: string): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Idempotency-Key": idempotencyKey,
    };
    const hasServerStore = activeStoreId !== "" && !/^store_/i.test(activeStoreId);
    if (hasServerStore) {
      headers["X-Store-Id"] = activeStoreId;
      headers["Store-Id"] = activeStoreId;
    }

    try {
      const { storeDeviceService } = await import("../auth/storeDeviceService");
      const deviceHeaders = await storeDeviceService.getDeviceAuthHeaders();
      if (!hasServerStore || deviceHeaders["X-Store-Id"] === activeStoreId) {
        if (deviceHeaders["X-Device-Token"]) headers["X-Device-Token"] = deviceHeaders["X-Device-Token"];
        if (deviceHeaders["X-Device-UUID"]) headers["X-Device-UUID"] = deviceHeaders["X-Device-UUID"];
      }
    } catch (_) {
      // Unpaired install: the server refuses anonymous tenant writes.
    }

    return headers;
  }

  async pushItem(item: PushV2Body, idempotencyKey: string): Promise<PushV2Response> {
    const activeStoreId = String(storeRegistryService.getActiveStore()?.id || "1");
    const res = await fetch(`${this.getEffectiveBaseUrl()}/api/sync/push`, {
      method: "POST",
      headers: await this.headers(activeStoreId, idempotencyKey),
      body: JSON.stringify({ ...item, store_id: activeStoreId }),
    });

    const body = await res.json().catch(() => null);
    if (!res.ok) {
      if (isDeviceAuthFailure(res.status, body)) {
        throw deviceAuthErrorFrom(res.status, body);
      }
      // A 409 (key reused / still filing) is not a verdict about the item; it
      // is a client bug the drain must stop on rather than mark rejected.
      throw new Error(`Push v2 HTTP ${res.status}: ${body?.message || res.statusText}`);
    }

    return body as PushV2Response;
  }
}

export const defaultPushV2Client = new BackendPushV2Client();

export { DeviceAuthError };