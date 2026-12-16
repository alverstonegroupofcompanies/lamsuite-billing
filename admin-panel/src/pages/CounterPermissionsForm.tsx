import React, { useEffect, useState } from "react";
import { api } from "../services/api";

/**
 * What a counter may write on its Masters screen, plus stock adjustment and purchase entry.
 * Everything is on unless the owner switches it off; the server refuses what is off.
 */
const MASTER_ACTIONS = [
  { key: "add_product", label: "Add products" },
  { key: "edit_product", label: "Edit products" },
  { key: "delete_product", label: "Delete products" },
  { key: "add_batch", label: "Add batches" },
  { key: "edit_batch", label: "Edit batches" },
] as const;

type ActionKey = (typeof MASTER_ACTIONS)[number]["key"];

interface Form {
  screen: boolean;
  masters: Record<ActionKey, boolean>;
  stockAdjust: boolean;
  purchaseEntry: boolean;
}

export const CounterPermissionsForm: React.FC<{
  counter: { id: number; counter_name: string };
  /** The other live counters of the same store. */
  others: Array<{ id: number }>;
  onSaved: () => void;
}> = ({ counter, others, onSaved }) => {
  const [form, setForm] = useState<Form | null>(null);
  const [applyToAll, setApplyToAll] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = async (id: number): Promise<any> => {
    const res = await api.get<any>(`/admin/counters/${id}/profile`);
    const rules = res.profile?.permissions;
    if (!rules || !Array.isArray(rules.modules)) {
      throw new Error("The counter's permissions could not be read.");
    }
    return rules;
  };

  useEffect(() => {
    let current = true;
    read(counter.id)
      .then((rules) => {
        if (!current) return;
        setForm({
          screen: rules.modules.includes("masters"),
          masters: Object.fromEntries(
            MASTER_ACTIONS.map(({ key }) => [key, rules.masters?.[key] !== false])
          ) as Record<ActionKey, boolean>,
          stockAdjust: rules.stock_adjustments?.allowed !== false,
          purchaseEntry: rules.purchase_entry !== false,
        });
      })
      .catch((err: any) => {
        if (current) setError(err?.message || "The counter's permissions could not be read.");
      });
    return () => {
      current = false;
    };
  }, [counter.id]);

  if (!form) {
    return (
      <p role={error ? "alert" : undefined} className="text-xs text-slate-600 dark:text-slate-300">
        {error || "Loading permissions…"}
      </p>
    );
  }

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsSaving(true);
    setError(null);
    try {
      for (const target of [counter, ...(applyToAll ? others : [])]) {
        // 'modules' is a list and replaces whole, so each counter keeps its own other screens.
        const kept: string[] = (await read(target.id)).modules.filter((m: string) => m !== "masters");
        await api.put(`/admin/counters/${target.id}/profile`, {
          profile: {
            modules: form.screen ? [...kept, "masters"] : kept,
            masters: form.masters,
            stock_adjustments: { allowed: form.stockAdjust },
            purchase_entry: form.purchaseEntry,
          },
        });
      }
      onSaved();
    } catch (err: any) {
      setError(err?.message || "The permissions could not be saved.");
    } finally {
      setIsSaving(false);
    }
  };

  const check = (label: string, checked: boolean, onChange: (on: boolean) => void, disabled = false) => (
    <label key={label} className={`flex items-center gap-2 ${disabled ? "opacity-40" : ""}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );

  return (
    <form onSubmit={save} className="space-y-3 text-xs text-slate-700 dark:text-slate-200">
      {check("Open the Masters screen", form.screen, (screen) => setForm({ ...form, screen }))}
      <div className="space-y-2 pl-6">
        {MASTER_ACTIONS.map(({ key, label }) =>
          check(
            label,
            form.masters[key],
            (on) => setForm({ ...form, masters: { ...form.masters, [key]: on } }),
            !form.screen
          )
        )}
      </div>
      <div className="space-y-2 border-t border-slate-200 dark:border-slate-700 pt-3">
        {check("Adjust stock", form.stockAdjust, (stockAdjust) => setForm({ ...form, stockAdjust }))}
        {check("Enter purchase bills", form.purchaseEntry, (purchaseEntry) =>
          setForm({ ...form, purchaseEntry })
        )}
      </div>

      {others.length > 0 && (
        <label className="flex items-center gap-2 border-t border-slate-200 dark:border-slate-700 pt-3">
          <input type="checkbox" checked={applyToAll} onChange={(e) => setApplyToAll(e.target.checked)} />
          <span>Apply to all {others.length + 1} counters of this store</span>
        </label>
      )}

      {error && (
        <p role="alert" className="text-rose-600">
          {error}
        </p>
      )}

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={isSaving}
          className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white font-bold disabled:opacity-50"
        >
          {isSaving ? "Saving…" : "Save permissions"}
        </button>
      </div>
    </form>
  );
};
