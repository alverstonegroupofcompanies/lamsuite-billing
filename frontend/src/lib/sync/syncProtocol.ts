/**
 * SYN-005 / T8.4: the owner's canary switch, as the till reads it. `v2` is the
 * feed; `v1` is the master-delta pull kept for the compatibility window and is
 * the answer when a store's `sync_protocol_v2` capability is explicitly off.
 */
export type SyncProtocol = "v2" | "v1";

export interface SyncCapabilities {
  sync_protocol_v2?: unknown;
}

export function resolveSyncProtocol(capabilities: SyncCapabilities | null | undefined): SyncProtocol {
  return capabilities && capabilities.sync_protocol_v2 === false ? "v1" : "v2";
}

let current: SyncProtocol = "v2";

export function setSyncProtocol(protocol: SyncProtocol): void {
  current = protocol;
}

export function getSyncProtocol(): SyncProtocol {
  return current;
}

export function __resetSyncProtocol(): void {
  current = "v2";
}