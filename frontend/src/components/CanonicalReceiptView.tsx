import { assertReceiptIsFiled, receiptFromServerDocument } from "../lib/data/canonicalReceipt";
import type { ServerDocument } from "../lib/data/types";

/**
 * T3.6 — the saved bill as the server committed it: its number, its totals, its
 * tax and the stock it moved. The screen's preview is deliberately not a prop.
 */
export function CanonicalReceiptView({ document }: { document: ServerDocument }) {
  const receipt = receiptFromServerDocument(document);
  assertReceiptIsFiled(receipt);

  return (
    <section aria-label="Saved bill" className="space-y-1 text-xs">
      <div className="flex items-center justify-between">
        <span className="text-[var(--color-text-muted)]">Bill number</span>
        <span className="font-mono font-semibold">{receipt.number}</span>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-[var(--color-text-muted)]">Grand total</span>
        <span className="font-mono tabular-nums">{receipt.grandTotal.toFixed(2)}</span>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-[var(--color-text-muted)]">Tax</span>
        <span className="font-mono tabular-nums">{receipt.taxTotal.toFixed(2)}</span>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-[var(--color-text-muted)]">Discount</span>
        <span className="font-mono tabular-nums">{receipt.discountTotal.toFixed(2)}</span>
      </div>

      <ul aria-label="Saved bill lines" className="space-y-0.5">
        {receipt.items.map((item, index) => (
          <li key={`${item.name ?? "line"}-${index}`} className="flex items-center justify-between">
            <span>{item.name ?? "Item"}</span>
            <span className="font-mono tabular-nums">
              {item.qty}
              {item.unitPrice !== null ? ` × ${item.unitPrice.toFixed(2)}` : ""}
            </span>
          </li>
        ))}
      </ul>

      {receipt.stockEffect.length > 0 && (
        <ul aria-label="Stock written by the server" className="space-y-0.5">
          {receipt.stockEffect.map((effect, index) => (
            <li key={`${String(effect.batchId)}-${index}`} className="flex items-center justify-between">
              <span>{effect.batchNo ?? `Batch ${effect.batchId}`}</span>
              <span className="font-mono tabular-nums">{effect.remainingStock ?? "—"} left</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
