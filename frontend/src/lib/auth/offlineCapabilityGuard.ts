import { onlineTransactionService } from "../sync/onlineTransactionService";
import { companySettingsService } from "../settings/companySettingsService";

export type OfflineOperation =
  | "create_sale"
  | "hold_bill"
  | "sales_return"
  | "create_quotation"
  | "receive_payment"
  | "print_receipt"
  | "cancel_synced_bill"
  | "edit_synced_bill"
  | "stock_adjustment"
  | "stock_transfer"
  | "purchase_entry"
  | "master_edit"
  | "live_reports";

export interface OperationGuardResult {
  allowed: boolean;
  isOffline: boolean;
  reason?: string;
  isWatermarked?: boolean;
}

const DEFAULT_OFFLINE_ALLOWED: Set<OfflineOperation> = new Set([
  "create_sale",
  "hold_bill",
  "sales_return",
  "create_quotation",
  "receive_payment",
  "print_receipt",
  "live_reports", // Allowed with cached watermark
]);

export class OfflineCapabilityGuard {
  isOperationAllowed(operation: OfflineOperation, userRole = "cashier"): OperationGuardResult {
    const health = onlineTransactionService.getHealthSnapshot();
    // Synchronously check state
    const isOffline = (onlineTransactionService as any).connectionState === "offline";

    if (!isOffline) {
      return { allowed: true, isOffline: false };
    }

    // Check custom store settings permissions if configured
    try {
      const settings = companySettingsService.getSettings();
      // SYNC-111 / T6.5: the owner switched offline billing off for this store.
      // Unset (an older store that never chose) keeps billing offline as before.
      if (settings?.allow_offline_billing === false) {
        return {
          allowed: false,
          isOffline: true,
          reason: "The store owner has switched offline billing off. Reconnect to the store server to keep billing.",
        };
      }
      const customAllowed = settings?.offline_permissions?.[userRole];
      if (Array.isArray(customAllowed)) {
        // A role the owner has written a policy for is governed by that policy,
        // even when it is shorter than this till's built-in allowances.
        return customAllowed.includes(operation)
          ? {
              allowed: true,
              isOffline: true,
              isWatermarked: operation === "live_reports",
            }
          : {
              allowed: false,
              isOffline: true,
              reason: `The store owner does not allow ${operation.replace(/_/g, " ")} at this counter while offline.`,
            };
      }
    } catch {
      // Use defaults
    }

    if (DEFAULT_OFFLINE_ALLOWED.has(operation)) {
      return {
        allowed: true,
        isOffline: true,
        isWatermarked: operation === "live_reports",
      };
    }

    // Operation is blocked while offline
    const reasons: Record<string, string> = {
      cancel_synced_bill: "Cancelling synced invoices requires a live cloud connection to maintain store ledger integrity.",
      edit_synced_bill: "Editing historical invoices requires live document locking across all counters.",
      stock_adjustment: "Manual stock adjustments are disabled in offline mode to prevent reconciliation conflicts.",
      stock_transfer: "Inter-store transfers require live cloud connection with the destination branch.",
      purchase_entry: "Posting purchases and updating supplier balances requires live cloud validation.",
      master_edit: "Editing products, batches, or selling rates while offline is disabled to prevent data drift.",
    };

    return {
      allowed: false,
      isOffline: true,
      reason: reasons[operation] || "This operation is restricted while running in offline fallback mode.",
    };
  }
}

export const offlineCapabilityGuard = new OfflineCapabilityGuard();
