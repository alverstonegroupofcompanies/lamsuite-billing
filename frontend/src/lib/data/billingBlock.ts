import { ServerRefusal } from "./transport";

/**
 * ONL-007 / R7 — the four refusals that are about the counter and the store,
 * not about the bill. Each has a fixed sentence: the operator cannot fix it by
 * retyping, and reading or printing is still allowed while it stands.
 */
export type BillingBlockCode =
  | "STORE_DISABLED"
  | "COUNTER_REVOKED"
  | "COUNTER_LOCKED"
  | "APP_VERSION_TOO_OLD";

export interface BillingBlock {
  code: BillingBlockCode;
  message: string;
}

export const BILLING_BLOCK_MESSAGES: Record<BillingBlockCode, string> = {
  STORE_DISABLED:
    "This store is switched off by the owner. Bills cannot be saved; reading and printing stay open.",
  COUNTER_REVOKED:
    "This counter has been revoked. Bills cannot be saved here; ask the owner to claim it again.",
  COUNTER_LOCKED:
    "This counter is locked. Bills cannot be saved, but you can still read and print.",
  APP_VERSION_TOO_OLD:
    "Update the app before billing again. Reading and printing stay open.",
};

export function isBillingBlockCode(code: string | null | undefined): code is BillingBlockCode {
  return code !== null && code !== undefined && code in BILLING_BLOCK_MESSAGES;
}

/** null for every ordinary refusal: a missing discount approval is not a block. */
export function billingBlockFrom(error: unknown): BillingBlock | null {
  if (!(error instanceof ServerRefusal)) return null;
  if (!isBillingBlockCode(error.code)) return null;

  return { code: error.code, message: BILLING_BLOCK_MESSAGES[error.code] };
}

let activeBlock: BillingBlock | null = null;
const blockListeners = new Set<(block: BillingBlock | null) => void>();

export const billingBlockStore = {
  get(): BillingBlock | null {
    return activeBlock;
  },
  set(block: BillingBlock | null): void {
    activeBlock = block;
    for (const listener of blockListeners) {
      listener(activeBlock);
    }
  },
  subscribe(listener: (block: BillingBlock | null) => void): () => void {
    blockListeners.add(listener);
    return () => blockListeners.delete(listener);
  },
};
