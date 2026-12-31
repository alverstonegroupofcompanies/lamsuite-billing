import React, { useState } from "react";
import { X } from "lucide-react";
import type { PosCartLine } from "../lib/billing/posCartService";
import type { ProductBatch } from "../lib/masters/productsStore";
import { formatExpiryDisplay } from "../lib/billing/unitConversion";
import { parseExpiryInput } from "../lib/purchases/purchaseEntryUtils";
import { useModalEscape } from "../lib/ui/modalEscapeManager";

export interface NewBatchValues {
  batchNo: string;
  expiryDate: string;
  mrp: number;
  rate: number;
  packsInHand: number;
}

interface AddBatchModalProps {
  line: PosCartLine;
  typedBatchNo: string;
  suggestions: ProductBatch[];
  /** True where a batch with no stock cannot be sold, so the count has to be given. */
  requireStock: boolean;
  onUseBatch: (batch: ProductBatch) => void;
  onSave: (values: NewBatchValues) => Promise<void>;
  onClose: () => void;
}

const field =
  "w-full rounded border border-line bg-surface px-2.5 py-1.5 text-sm font-mono text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent";

/** Records a batch that is on the shelf but not yet in the system, then bills it. */
export const AddBatchModal: React.FC<AddBatchModalProps> = ({
  line,
  typedBatchNo,
  suggestions,
  requireStock,
  onUseBatch,
  onSave,
  onClose,
}) => {
  useModalEscape(true, onClose);

  const [batchNo, setBatchNo] = useState(typedBatchNo);
  const [expiryText, setExpiryText] = useState("");
  const [mrp, setMrp] = useState(String(line.selectedBatch.mrp ?? line.product.mrp ?? ""));
  const [rate, setRate] = useState(String(line.selectedBatch.selling_rate ?? line.product.sel_rate ?? ""));
  const [packs, setPacks] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const unit = line.product.unit_name || ((line.product.units_per_pack || 1) > 1 ? "strip" : "pc");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const expiry = parseExpiryInput(expiryText);
    const values = { mrp: Number(mrp), rate: Number(rate), packsInHand: Number(packs) };
    if (!batchNo.trim()) return setError("Type the batch number.");
    if (!expiry.isValid) return setError("Type the expiry from the pack as MM/YY.");
    if (expiry.isExpired) return setError(`Expiry ${expiry.display} is already past.`);
    if (!(values.mrp > 0)) return setError("Type the MRP printed on the pack.");
    if (!(values.rate > 0) || values.rate > values.mrp) return setError("The rate must be above zero and not above the MRP.");
    if (requireStock && !(values.packsInHand >= line.qty)) {
      return setError(`Type how many ${unit}s you have; this bill needs ${line.qty}.`);
    }
    setError("");
    setSaving(true);
    try {
      await onSave({
        batchNo: batchNo.trim().toUpperCase(),
        expiryDate: expiry.isoDate,
        mrp: values.mrp,
        rate: values.rate,
        packsInHand: requireStock ? values.packsInHand : 0,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "The batch could not be saved.");
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 font-sans"
      // Billing shortcuts stay off while this is open; Esc goes on to the modal manager.
      onKeyDown={(e) => {
        if (e.key !== "Escape") e.stopPropagation();
      }}
    >
      <form
        onSubmit={submit}
        role="dialog"
        aria-label="Add batch"
        className="w-full max-w-md rounded border border-line bg-surface shadow-dialog"
      >
        <div className="flex items-start justify-between border-b border-line px-5 py-3">
          <div>
            <h3 className="text-sm font-semibold text-ink">Add batch</h3>
            <p className="text-xs text-ink-2">{line.product.name}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="ui-focus rounded p-1 text-ink-2 hover:text-ink">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 px-5 py-4">
          {suggestions.length > 0 && (
            <div className="rounded border border-warn-line bg-warn-bg p-2.5 text-xs text-warn">
              <span className="font-semibold">Did you mean an existing batch?</span>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {suggestions.map((batch) => (
                  <button
                    key={batch.id}
                    type="button"
                    onClick={() => onUseBatch(batch)}
                    className="ui-focus rounded border border-line bg-surface px-2 py-1 font-mono font-semibold text-ink hover:border-accent"
                  >
                    {batch.batch_no} · {formatExpiryDisplay(batch.expiry_date)}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs text-ink-2">
              Batch number
              <input className={`${field} uppercase`} value={batchNo} onChange={(e) => setBatchNo(e.target.value)} />
            </label>
            <label className="text-xs text-ink-2">
              Expiry (MM/YY)
              <input autoFocus className={field} value={expiryText} onChange={(e) => setExpiryText(e.target.value)} />
            </label>
            <label className="text-xs text-ink-2">
              MRP per {unit}
              <input className={field} inputMode="decimal" value={mrp} onChange={(e) => setMrp(e.target.value)} />
            </label>
            <label className="text-xs text-ink-2">
              Selling rate per {unit}
              <input className={field} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
            </label>
            {requireStock && (
              <label className="col-span-2 text-xs text-ink-2">
                {unit}s in hand
                <input className={field} inputMode="numeric" value={packs} onChange={(e) => setPacks(e.target.value)} />
                <span className="mt-1 block">Added as stock now, so do not enter these again as a purchase.</span>
              </label>
            )}
          </div>

          {error && (
            <p role="alert" className="text-xs font-medium text-danger">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-3 border-t border-line-soft bg-surface-subtle px-5 py-2.5">
          <button type="button" onClick={onClose} className="ui-focus rounded px-3 py-1.5 text-xs font-medium text-ink-2">
            Cancel (Esc)
          </button>
          <button
            type="submit"
            disabled={saving}
            className="ui-focus rounded bg-accent px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
          >
            {saving ? "Saving…" : "Add batch & bill it"}
          </button>
        </div>
      </form>
    </div>
  );
};
