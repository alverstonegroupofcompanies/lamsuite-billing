import React, { useEffect, useState } from "react";
import { api } from "../../services/api";
import { localDate } from "../../utils/localDate";

interface OpeningStock {
  opening_qty: number;
  opening_date: string | null;
  current_qty: number;
}

const FIELD =
  "w-full px-3 py-2 font-mono rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white";

/**
 * Admin correction of what a batch really held when it was opened. It sits
 * outside the batch form, so Enter here never saves the batch.
 */
export const OpeningStockSection: React.FC<{
  batchId: number | string;
  onSaved: () => void;
  onError: (message: string) => void;
}> = ({ batchId, onSaved, onError }) => {
  const [saved, setSaved] = useState<OpeningStock | null>(null);
  const [openingQty, setOpeningQty] = useState("");
  const [openingDate, setOpeningDate] = useState("");
  /** Null until typed: stock on hand then moves with the opening figure. */
  const [currentDraft, setCurrentDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    setSaved(null);
    api
      .get<OpeningStock>(`/admin/batches/${batchId}/opening-stock`)
      .then((res) => {
        if (!live) return;
        setSaved(res);
        setOpeningQty(String(res.opening_qty));
        setOpeningDate(res.opening_date || localDate());
        setCurrentDraft(null);
      })
      .catch((err: any) => live && onError(err?.message || "Could not read the opening stock."));
    return () => {
      live = false;
    };
  }, [batchId]);

  if (!saved) return null;

  const followed = Math.round((saved.current_qty + (Number(openingQty) || 0) - saved.opening_qty) * 1000) / 1000;
  const currentQty = currentDraft ?? String(followed);

  const save = async () => {
    if (openingQty === "" || !openingDate || currentQty === "") {
      onError("Enter the opening quantity, its date and the stock on hand now.");
      return;
    }
    setSaving(true);
    try {
      await api.put(`/admin/batches/${batchId}/opening-stock`, {
        opening_qty: Number(openingQty),
        opening_date: openingDate,
        current_qty: Number(currentQty),
      });
      onSaved();
    } catch (err: any) {
      onError(err?.message || "Could not save the opening stock.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-enter-scope className="space-y-3 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
      <h4 className="font-bold text-slate-900 dark:text-white">Opening stock</h4>
      <p className="text-slate-500">
        Enter what this batch really held on that date, then the stock on the shelf now. This changes past months'
        figures.
      </p>
      <div className="grid grid-cols-3 gap-3">
        <label className="block font-medium text-slate-700 dark:text-slate-300">
          Opening quantity
          <input type="number" step="any" min="0" value={openingQty} onChange={(e) => setOpeningQty(e.target.value)} className={FIELD} />
        </label>
        <label className="block font-medium text-slate-700 dark:text-slate-300">
          Opening date
          <input type="date" max={localDate()} value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} className={FIELD} />
        </label>
        <label className="block font-medium text-slate-700 dark:text-slate-300">
          Stock now
          <input type="number" step="any" value={currentQty} onChange={(e) => setCurrentDraft(e.target.value)} className={FIELD} />
        </label>
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          data-enter-primary
          onClick={save}
          disabled={saving}
          className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-50"
        >
          {saving ? "Saving..." : "Save opening stock"}
        </button>
      </div>
    </div>
  );
};
