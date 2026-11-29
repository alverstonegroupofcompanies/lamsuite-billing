/**
 * SYNC-008 / T7.6: the owner's build floor, as the heartbeat reports it. An
 * outdated (or unprovable) build keeps reading, but `isBillingReadOnly()` turns
 * true so every billing door can refuse new documents with the reason.
 */
export interface AppVersionGate {
  version?: string | null;
  min_version: string;
  read_only_billing: boolean;
  reason?: string | null;
}

let current: AppVersionGate | null = null;
const listeners = new Set<(gate: AppVersionGate) => void>();

export function applyVersionGate(gate: AppVersionGate | null | undefined): void {
  if (!gate || typeof gate.read_only_billing !== "boolean") return;
  current = { ...gate };
  for (const listener of listeners) listener(current);
}

export function getVersionGate(): AppVersionGate | null {
  return current;
}

export function isBillingReadOnly(): boolean {
  return current?.read_only_billing === true;
}

export function billingBlockedReason(): string | null {
  if (!current?.read_only_billing) return null;
  if (current.reason === "version_unknown") {
    return "This counter could not report its app version; billing is disabled until it does.";
  }
  return `Update the app to ${current.min_version} or newer to bill.`;
}

export function subscribeVersionGate(listener: (gate: AppVersionGate) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export class BillingReadOnlyError extends Error {
  readonly code = "APP_VERSION_UNSUPPORTED";

  constructor(message: string) {
    super(message);
    this.name = "BillingReadOnlyError";
  }
}

/** Throws where a new document would be written; reading and printing stay open. */
export function assertBillingAllowed(): void {
  const reason = billingBlockedReason();
  if (reason) throw new BillingReadOnlyError(reason);
}

export function __resetVersionGate(): void {
  current = null;
  listeners.clear();
}