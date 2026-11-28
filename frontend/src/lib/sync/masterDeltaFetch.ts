import { getResolvedApiBaseUrl } from "../../config/env";
import { deviceAuthErrorFrom, isDeviceAuthFailure } from "../auth/deviceAuthFailure";
import { storeDeviceService } from "../auth/storeDeviceService";

/**
 * The master-delta document is tenant data, so the server answers it only to the
 * counter's own credential. Every pull in the app used to send the store id and
 * no token, which the server refused with 401 and the caller swallowed — leaving
 * a migrated store billing against an empty catalog.
 */
export async function fetchMasterDeltas(
  storeId: string | number | null | undefined,
  sinceWatermark = 0,
  timeoutMs = 15000
): Promise<any> {
  const id = String(storeId ?? "").trim();
  // A local registry key ("store_main") is not a server store; sending it would
  // be treated as a tenant-isolation violation, so the token decides instead.
  const isServerStore = id !== "" && !/^store_/i.test(id);

  const deviceHeaders = await storeDeviceService
    .getDeviceAuthHeaders()
    .catch(() => ({}) as Record<string, string>);

  const headers: Record<string, string> = { Accept: "application/json" };
  if (!isServerStore || !deviceHeaders["X-Store-Id"] || deviceHeaders["X-Store-Id"] === id) {
    if (deviceHeaders["X-Device-Token"]) headers["X-Device-Token"] = deviceHeaders["X-Device-Token"];
    if (deviceHeaders["X-Device-UUID"]) headers["X-Device-UUID"] = deviceHeaders["X-Device-UUID"];
  }
  if (!isServerStore && !headers["X-Device-Token"]) {
    throw new Error("Master delta pull refused: this workstation holds no counter credential.");
  }
  if (isServerStore) {
    headers["X-Store-Id"] = id;
    headers["Store-Id"] = id;
  }

  const storeQuery = isServerStore ? `&store_id=${encodeURIComponent(id)}` : "";
  const res = await fetch(
    `${getResolvedApiBaseUrl()}/api/sync/pull/deltas?since_watermark=${sinceWatermark}${storeQuery}`,
    { headers, signal: AbortSignal.timeout(timeoutMs) }
  );

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    if (isDeviceAuthFailure(res.status, body)) throw deviceAuthErrorFrom(res.status, body);
    throw new Error(`Master delta pull HTTP ${res.status}: ${res.statusText}`);
  }

  return res.json();
}

/** The shape cloudDeltaSyncService.pullMasterDelta takes. */
export function masterDeltaClient(storeId: string | number | null | undefined) {
  return {
    fetchMasterDeltas: async (sinceWatermark: number) =>
      fetchMasterDeltas(storeId, sinceWatermark),
  };
}
