import { AlertTriangle } from "lucide-react";
import { billingBlockFrom } from "../lib/data/billingBlock";

/**
 * ONL-007 — shown when the server refused a save because of the store, the
 * counter or the build. It explains and it does not hide reading: the screens
 * stay usable, only the save doors are shut.
 */
export function BillingBlockNotice({ error }: { error: unknown }) {
  const block = billingBlockFrom(error);
  if (!block) return null;

  return (
    <div
      role="alert"
      data-billing-block={block.code}
      className="flex items-start gap-2 rounded border border-red-300 bg-red-50 px-3 py-2 text-[11px] font-medium text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-400"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{block.message}</span>
    </div>
  );
}
