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
      className="flex items-start gap-2 rounded border border-danger-line bg-danger-bg px-3 py-2 text-sm font-medium text-danger"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{block.message}</span>
    </div>
  );
}
