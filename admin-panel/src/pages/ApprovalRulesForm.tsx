import React, { useEffect, useState } from "react";
import { api } from "../services/api";

/**
 * PRF-007 — when a counter has to ask an approver.
 *
 * The server reads an empty limit as "never ask", so switching a rule off saves
 * null for it. Only the keys named here are sent; the rest of the counter's
 * profile is left as it is.
 */
type LimitKey = "discount" | "price" | "returns" | "stock";
type FlagKey = "edits" | "cancels" | "beyondStock";
type Limit = { on: boolean; value: string };

const LIMITS: Array<{ key: LimitKey; label: string; unit: string; fallback: string; max?: number }> = [
  { key: "discount", label: "Discount above", unit: "%", fallback: "10", max: 100 },
  { key: "price", label: "Price change above", unit: "%", fallback: "10", max: 100 },
  { key: "returns", label: "Sales return worth more than", unit: "₹", fallback: "1000" },
  { key: "stock", label: "Stock adjustment of more than", unit: "qty", fallback: "10" },
];

const FLAGS: Array<{ key: FlagKey; label: string }> = [
  { key: "edits", label: "Editing a saved bill" },
  { key: "cancels", label: "Cancelling a bill" },
  { key: "beyondStock", label: "Selling beyond available stock" },
];

const numberClass =
  "w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-sm text-slate-900 dark:text-white disabled:opacity-40";

// Editing and cancelling ask for a manager unless switched off, so an unset switch reads as on.
const asksApprover = (rule: any) => rule?.till_approval !== false || Boolean(rule?.approval_required);
const billRule = (on: boolean) => (on ? { till_approval: true } : { till_approval: false, approval_required: false });

const asText = (value: unknown) => (value === null || value === undefined ? "" : String(value));

export const ApprovalRulesForm: React.FC<{
  counter: { id: number; counter_name: string };
  /** The other live counters of the same store. */
  others: Array<{ id: number }>;
  onSaved: () => void;
}> = ({ counter, others, onSaved }) => {
  const [limits, setLimits] = useState<Record<LimitKey, Limit> | null>(null);
  const [flags, setFlags] = useState<Record<FlagKey, boolean>>({ edits: true, cancels: true, beyondStock: false });
  const [maxDiscount, setMaxDiscount] = useState("");
  const [applyToAll, setApplyToAll] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    api
      .get<any>(`/admin/counters/${counter.id}/profile`)
      .then((res) => {
        if (!current) return;
        const rules = res.profile?.permissions ?? {};
        const limit = (value: unknown): Limit => ({
          on: value !== null && value !== undefined,
          value: asText(value),
        });
        setLimits({
          discount: limit(rules.discount?.approval_pct),
          price: limit(rules.price_override?.approval_pct),
          returns: limit(rules.returns?.approval_value_limit),
          stock: limit(rules.stock_adjustments?.approval_limit_qty),
        });
        setFlags({
          edits: asksApprover(rules.edits),
          cancels: asksApprover(rules.cancellations),
          beyondStock: Boolean(rules.sell_beyond_stock?.approval_required),
        });
        setMaxDiscount(asText(rules.discount?.max_pct));
      })
      .catch((err: any) => {
        if (current) setError(err?.message || "The approval rules could not be read.");
      });
    return () => {
      current = false;
    };
  }, [counter.id]);

  if (!limits) {
    return (
      <p role={error ? "alert" : undefined} className="text-xs text-slate-600 dark:text-slate-300">
        {error || "Loading approval rules…"}
      </p>
    );
  }

  const turnAllOff = () => {
    setLimits((prev) =>
      prev
        ? {
            discount: { ...prev.discount, on: false },
            price: { ...prev.price, on: false },
            returns: { ...prev.returns, on: false },
            stock: { ...prev.stock, on: false },
          }
        : prev
    );
    setFlags({ edits: false, cancels: false, beyondStock: false });
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (LIMITS.some(({ key }) => limits[key].on && limits[key].value.trim() === "")) {
      setError("Enter a number for every rule that is switched on.");
      return;
    }

    const value = (key: LimitKey) => (limits[key].on ? Number(limits[key].value) : null);
    const profile = {
      discount: {
        approval_pct: value("discount"),
        max_pct: maxDiscount.trim() === "" ? null : Number(maxDiscount),
      },
      price_override: { approval_pct: value("price") },
      returns: { approval_value_limit: value("returns") },
      stock_adjustments: { approval_limit_qty: value("stock") },
      edits: billRule(flags.edits),
      cancellations: billRule(flags.cancels),
      sell_beyond_stock: { approval_required: flags.beyondStock },
    };

    setIsSaving(true);
    setError(null);
    try {
      const targets = [counter, ...(applyToAll ? others : [])];
      for (const target of targets) {
        await api.put(`/admin/counters/${target.id}/profile`, { profile });
      }
      onSaved();
    } catch (err: any) {
      setError(err?.message || "The approval rules could not be saved.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs text-slate-600 dark:text-slate-300">
          {counter.counter_name} asks for an approver only for the ticked rules.
        </p>
        <button
          type="button"
          onClick={turnAllOff}
          className="shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300"
        >
          Turn all off
        </button>
      </div>

      <div className="space-y-2 text-xs text-slate-700 dark:text-slate-200">
        {LIMITS.map(({ key, label, unit, fallback, max }) => (
          <div key={key} className="flex items-center justify-between gap-3">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={limits[key].on}
                onChange={(e) =>
                  setLimits({
                    ...limits,
                    [key]: { on: e.target.checked, value: limits[key].value || fallback },
                  })
                }
              />
              <span>{label}</span>
            </label>
            <span className="flex items-center gap-1.5">
              <input
                aria-label={`${label} (${unit})`}
                type="number"
                min={0}
                max={max}
                step="any"
                disabled={!limits[key].on}
                value={limits[key].value}
                onChange={(e) => setLimits({ ...limits, [key]: { on: true, value: e.target.value } })}
                className={numberClass}
              />
              <span className="w-7 text-slate-500 dark:text-slate-400">{unit}</span>
            </span>
          </div>
        ))}

        {FLAGS.map(({ key, label }) => (
          <label key={key} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={flags[key]}
              onChange={(e) => setFlags({ ...flags, [key]: e.target.checked })}
            />
            <span>{label}</span>
          </label>
        ))}
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-slate-200 dark:border-slate-700 pt-3 text-xs text-slate-700 dark:text-slate-200">
        <span>Highest discount allowed, even with approval (blank = no limit)</span>
        <span className="flex items-center gap-1.5">
          <input
            aria-label="Highest discount allowed (%)"
            type="number"
            min={0}
            max={100}
            step="any"
            value={maxDiscount}
            onChange={(e) => setMaxDiscount(e.target.value)}
            className={numberClass}
          />
          <span className="w-7 text-slate-500 dark:text-slate-400">%</span>
        </span>
      </div>

      {others.length > 0 && (
        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
          <input type="checkbox" checked={applyToAll} onChange={(e) => setApplyToAll(e.target.checked)} />
          <span>Apply to all {others.length + 1} counters of this store</span>
        </label>
      )}

      {error && (
        <p role="alert" className="text-xs font-bold text-rose-700 dark:text-rose-300">
          {error}
        </p>
      )}

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={isSaving}
          className="px-3 py-1.5 rounded-lg text-xs font-bold bg-indigo-600 text-white disabled:opacity-60"
        >
          Save rules
        </button>
      </div>
    </form>
  );
};
