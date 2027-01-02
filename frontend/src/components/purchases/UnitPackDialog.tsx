import React, { useEffect, useState } from "react";
import { Dialog } from "../ui/Dialog";
import { Button } from "../ui/Button";
import { UnitAutocompleteInput } from "../UnitAutocompleteInput";
import { unitsStore, type UnitMaster } from "../../lib/masters/unitsStore";

export interface UnitPackValues {
  packName: string;
  unitsPerPack: number;
  looseName: string;
  persistMaster: boolean;
}

interface UnitPackDialogProps {
  open: boolean;
  productName: string;
  unitName: string;
  unitsPerPack: number;
  baseUnitName: string;
  onClose: () => void;
  onSave: (values: UnitPackValues) => void | Promise<void>;
}

/** Parent unit, how many it contains, base unit. Enter walks the three and applies. */
export const UnitPackDialog: React.FC<UnitPackDialogProps> = ({
  open,
  productName,
  unitName,
  unitsPerPack,
  baseUnitName,
  onClose,
  onSave,
}) => {
  const [packName, setPackName] = useState(unitName);
  const [qty, setQty] = useState(String(unitsPerPack));
  const [looseName, setLooseName] = useState(baseUnitName);
  const [persistMaster, setPersistMaster] = useState(false);
  const [units, setUnits] = useState<UnitMaster[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    unitsStore.getAllUnits(true).then(setUnits).catch(() => {});
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const count = Number(qty);
    if (!Number.isInteger(count) || count < 1) {
      setError("Contains qty must be a whole number, 1 or more.");
      return;
    }
    const pack = packName.trim() || (count > 1 ? "pack" : "pc");
    const loose = looseName.trim() || (count > 1 ? "pc" : "unit");
    setError("");
    setSaving(true);
    try {
      await onSave({ packName: pack, unitsPerPack: count, looseName: loose, persistMaster });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the unit.");
      setSaving(false);
    }
  };

  const label = "mb-1 block text-xs font-semibold text-ink-2";

  return (
    <Dialog open={open} onClose={onClose} title="Unit and pack size" description={productName} size="sm" hideClose>
      <form onSubmit={submit} data-enter-last="submit" noValidate>
        <div
          className="grid grid-cols-[1fr_6rem_1fr] gap-2"
          onFocus={(e) => (e.target as HTMLInputElement).select?.()}
        >
          <div>
            <span className={label}>Parent unit</span>
            <UnitAutocompleteInput value={packName} onChange={setPackName} units={units} />
          </div>
          <label>
            <span className={label}>Contains qty</span>
            <input
              type="text"
              inputMode="numeric"
              value={qty}
              onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ""))}
              className="w-full rounded border border-line bg-surface px-2.5 py-1.5 text-center font-mono text-xs font-semibold text-ink outline-none focus:border-accent focus:ring-1 focus:ring-accent"
            />
          </label>
          <div>
            <span className={label}>Base unit</span>
            <UnitAutocompleteInput value={looseName} onChange={setLooseName} units={units} placeholder="e.g. Tablet, ml" />
          </div>
        </div>
        <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-ink-2">
          <input
            type="checkbox"
            data-enter-skip
            checked={persistMaster}
            onChange={(e) => setPersistMaster(e.target.checked)}
          />
          Also save to the product master
        </label>
        {error && (
          <p role="alert" className="mt-2 text-xs text-danger">
            {error}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            Apply
          </Button>
        </div>
      </form>
    </Dialog>
  );
};
