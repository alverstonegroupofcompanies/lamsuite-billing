import React, { useState, useEffect } from "react";
import { formatINR } from "./ui/format";
import { X, Layers, Check, Sparkles, Store, Pill, ShoppingBag, Database } from "lucide-react";
import type { PosCartLine } from "../lib/billing/posCartService";
import { useModalEscape } from "../lib/ui/modalEscapeManager";
import { unitsStore, type UnitMaster } from "../lib/masters/unitsStore";
import { resolveBatchUnitsPerPack } from "../lib/masters/productsStore";
import { UnitAutocompleteInput } from "./UnitAutocompleteInput";

interface ConversionModalProps {
  isOpen: boolean;
  line: PosCartLine | null;
  defaultPersistMaster?: boolean;
  onClose: () => void;
  onSave: (
    lineId: string,
    unitsPerPack: number,
    packName: string,
    looseName: string,
    persistMaster: boolean,
    allowLoose: boolean
  ) => void | Promise<void>;
}

interface PresetItem {
  label: string;
  upp: number;
  pack: string;
  loose: string;
}

const CATEGORY_PRESETS: { id: string; name: string; icon: any; presets: PresetItem[] }[] = [
  {
    id: "cosmetics_retail",
    name: "Cosmetics & Retail",
    icon: Store,
    presets: [
      { label: "1 Box = 12 Pcs", upp: 12, pack: "box", loose: "pc" },
      { label: "1 Box = 6 Pcs", upp: 6, pack: "box", loose: "pc" },
      { label: "1 Pack = 6 Bottles", upp: 6, pack: "pack", loose: "bottle" },
      { label: "1 Carton = 24 Jars", upp: 24, pack: "carton", loose: "jar" },
      { label: "1 Set = 3 Items", upp: 3, pack: "set", loose: "item" },
      { label: "1 Single Unit (No Loose)", upp: 1, pack: "pc", loose: "pc" },
    ],
  },
  {
    id: "pharmacy",
    name: "Pharmacy & Clinical",
    icon: Pill,
    presets: [
      { label: "10 tabs / strip", upp: 10, pack: "strip", loose: "tab" },
      { label: "15 tabs / strip", upp: 15, pack: "strip", loose: "tab" },
      { label: "20 tabs / strip", upp: 20, pack: "strip", loose: "tab" },
      { label: "10 caps / strip", upp: 10, pack: "strip", loose: "capsule" },
      { label: "100 tabs / box", upp: 100, pack: "box", loose: "tab" },
      { label: "1 Bottle (Syrup)", upp: 1, pack: "bottle", loose: "ml" },
    ],
  },
  {
    id: "grocery_fmcg",
    name: "FMCG & Grocery",
    icon: ShoppingBag,
    presets: [
      { label: "1 Carton = 12 Bottles", upp: 12, pack: "carton", loose: "bottle" },
      { label: "1 Case = 24 Cans", upp: 24, pack: "case", loose: "can" },
      { label: "1 Box = 20 Packs", upp: 20, pack: "box", loose: "pack" },
      { label: "1 Kg = 1000 Grams", upp: 1000, pack: "kg", loose: "g" },
      { label: "1 Litre = 1000 ml", upp: 1000, pack: "litre", loose: "ml" },
      { label: "1 Piece (Single)", upp: 1, pack: "piece", loose: "piece" },
    ],
  },
];

export const ConversionModal: React.FC<ConversionModalProps> = ({
  isOpen,
  line,
  defaultPersistMaster = true,
  onClose,
  onSave,
}) => {
  useModalEscape(isOpen && Boolean(line), onClose);

  const [activeCategory, setActiveCategory] = useState<string>("cosmetics_retail");
  const [unitsPerPack, setUnitsPerPack] = useState<number>(resolveBatchUnitsPerPack(line?.product, line?.selectedBatch));
  const [allowLoose, setAllowLoose] = useState<boolean>(line?.product.allow_loose_sale ?? (resolveBatchUnitsPerPack(line?.product, line?.selectedBatch) > 1));
  const [packName, setPackName] = useState<string>(line?.product.unit_name || ((line?.product.units_per_pack || 1) > 1 ? "pack" : "pc"));
  const [looseName, setLooseName] = useState<string>(line?.product.sub_unit_name || ((line?.product.units_per_pack || 1) > 1 ? "pc" : "unit"));
  const [persistMaster, setPersistMaster] = useState<boolean>(defaultPersistMaster);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [masterUnits, setMasterUnits] = useState<UnitMaster[]>([]);

  useEffect(() => {
    if (isOpen) {
      unitsStore.getAllUnits(true).then((u) => setMasterUnits(u)).catch(() => {});
    }
  }, [isOpen]);

  useEffect(() => {
    if (line) {
      const upp = resolveBatchUnitsPerPack(line.product, line.selectedBatch);
      setUnitsPerPack(upp);
      setAllowLoose(line.product.allow_loose_sale ?? upp > 1);
      setPackName(line.product.unit_name || (upp > 1 ? "pack" : "pc"));
      setLooseName(line.product.sub_unit_name || (upp > 1 ? "pc" : "unit"));
      setPersistMaster(defaultPersistMaster);
      setSaveError(null);

      // Auto-select tab based on naming
      if (line.product.unit_name === "strip" || line.product.sub_unit_name === "tab") {
        setActiveCategory("pharmacy");
      } else if (line.product.unit_name === "kg" || line.product.unit_name === "litre") {
        setActiveCategory("grocery_fmcg");
      } else {
        setActiveCategory("cosmetics_retail");
      }
    }
  }, [line]);

  if (!isOpen || !line) return null;

  const isPackInMaster = Boolean(
    packName.trim() &&
      masterUnits.some(
        (u) =>
          u.name.toLowerCase() === packName.trim().toLowerCase() ||
          u.symbol.toLowerCase() === packName.trim().toLowerCase()
      )
  );

  const isLooseInMaster = Boolean(
    looseName.trim() &&
      masterUnits.some(
        (u) =>
          u.name.toLowerCase() === looseName.trim().toLowerCase() ||
          u.symbol.toLowerCase() === looseName.trim().toLowerCase()
      )
  );

  const handleApplyPreset = (preset: PresetItem) => {
    setUnitsPerPack(preset.upp);
    setPackName(preset.pack);
    setLooseName(preset.loose);
  };

  const handleSave = async () => {
    const upp = Math.max(1, Number(unitsPerPack) || 1);
    const finalPack = packName.trim() || (upp > 1 ? "pack" : "pc");
    const finalLoose = looseName.trim() || (upp > 1 ? "pc" : "unit");

    // Automatically create the unit in master if not present
    try {
      if (finalPack) {
        await unitsStore.ensureUnitExists(finalPack);
      }
      if (finalLoose) {
        await unitsStore.ensureUnitExists(finalLoose);
      }
    } catch (err) {
      console.warn("Could not ensure unit exists in master:", err);
    }

    setSaveError(null);
    setIsSaving(true);
    try {
      await onSave(
        line.id,
        upp,
        finalPack,
        finalLoose,
        persistMaster,
        allowLoose
      );
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save unit conversion.");
    } finally {
      setIsSaving(false);
    }
  };

  const effectivePrice = line.unit_price;
  const derivedLooseRate = unitsPerPack > 1 ? (effectivePrice / unitsPerPack).toFixed(2) : effectivePrice.toFixed(2);
  const activePresetCategory = CATEGORY_PRESETS.find((c) => c.id === activeCategory) || CATEGORY_PRESETS[0];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 select-none font-sans duration-100">
      <div className="w-full max-w-lg rounded bg-surface shadow-dialog border border-line overflow-hidden flex flex-col">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-line flex items-center justify-between bg-canvas">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-accent-soft text-accent rounded">
              <Layers className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-ink">Adjust Product Unit & Packaging</h2>
              <p className="text-xs text-ink-2 truncate max-w-[320px] font-medium">
                {line.product.name}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-ink-2 hover:text-ink rounded hover:bg-surface transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-5 space-y-4 text-xs bg-surface">
          {/* Industry Preset Category Tabs */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-semibold text-ink-2 ">
                Packaging Presets by Store Type
              </label>
            </div>
            <div className="flex gap-1.5 p-1 bg-canvas border border-line rounded mb-3">
              {CATEGORY_PRESETS.map((cat) => {
                const Icon = cat.icon;
                const isActive = activeCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setActiveCategory(cat.id)}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded text-xs font-semibold transition-colors cursor-pointer ${
                      isActive
                        ? "bg-surface text-accent shadow-2xs border border-line font-semibold"
                        : "text-ink-2 hover:text-ink"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{cat.name}</span>
                  </button>
                );
              })}
            </div>

            {/* Presets Grid */}
            <div className="grid grid-cols-3 gap-2">
              {activePresetCategory.presets.map((preset) => {
                const isSelected = unitsPerPack === preset.upp && packName.toLowerCase() === preset.pack.toLowerCase();
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => handleApplyPreset(preset)}
                    className={`py-2 px-2 rounded text-xs font-medium border text-center transition-colors cursor-pointer ${
                      isSelected
                        ? "bg-accent-soft border-accent text-accent shadow-2xs font-semibold"
                        : "bg-canvas border-line text-ink hover:bg-surface"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Conversion Equation Input */}
          <div className="p-4 bg-canvas border border-line rounded">
            <label className="block text-xs font-semibold text-ink mb-2 ">
              Custom Packaging Ratio & Names:
            </label>
            <div className="flex items-center gap-2">
              <div className="flex-1">
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-xs text-ink-2 font-semibold block">1 Parent Unit (Pack / Box)</span>
                  {packName.trim() && (
                    <span
                      className={`text-xs font-semibold px-1.5 py-0.5 rounded ${
                        isPackInMaster
                          ? "text-ok bg-ok-bg"
                          : "text-warn bg-warn-bg"
                      }`}
                    >
                      {isPackInMaster ? "Master Unit" : "+ Creates in Master"}
                    </span>
                  )}
                </div>
                <UnitAutocompleteInput
                  value={packName}
                  onChange={setPackName}
                  units={masterUnits}
                  placeholder="e.g. Strip, Box, Bottle"
                />
              </div>
              <span className="text-base font-semibold text-ink-2 mt-4">=</span>
              <div className="w-24">
                <span className="text-xs text-accent font-semibold block mb-0.5">Contains Qty</span>
                <input
                  type="number"
                  min="1"
                  max="10000"
                  value={unitsPerPack}
                  onChange={(e) => setUnitsPerPack(Math.max(1, parseInt(e.target.value) || 1))}
                  className="w-full px-2.5 py-1.5 rounded border border-accent bg-surface font-semibold font-mono text-accent text-center text-xs focus:ring-1 focus:ring-accent outline-none"
                />
              </div>
              <div className="flex-1">
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-xs text-ink-2 font-semibold block">Base Unit (Loose / Sub-unit)</span>
                  {looseName.trim() && (
                    <span
                      className={`text-xs font-semibold px-1.5 py-0.5 rounded ${
                        isLooseInMaster
                          ? "text-ok bg-ok-bg"
                          : "text-warn bg-warn-bg"
                      }`}
                    >
                      {isLooseInMaster ? "Master Unit" : "+ Creates in Master"}
                    </span>
                  )}
                </div>
                <UnitAutocompleteInput
                  value={looseName}
                  onChange={setLooseName}
                  units={masterUnits}
                  placeholder="e.g. Tabs, Piece, ml, g"
                />
              </div>
            </div>

            <label className="mt-3 flex items-center gap-2 text-xs cursor-pointer select-none">
              <input
                type="checkbox"
                checked={unitsPerPack > 1 && allowLoose}
                disabled={unitsPerPack <= 1}
                onChange={(e) => setAllowLoose(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-line text-accent focus:ring-accent"
              />
              <span className="font-semibold text-ink">Allow loose sale</span>
              <span className="text-ink-2">
                {unitsPerPack <= 1
                  ? `Only whole ${packName.trim() || "packs"} can be sold when 1 pack = 1 unit`
                  : `Sell individual ${looseName.trim() || "units"} from an opened ${packName.trim() || "pack"}`}
              </span>
            </label>

            {/* Calculated Rates Summary */}
            <div className="mt-3 pt-2.5 border-t border-line flex items-center justify-between text-xs">
              <span className="text-ink-2">
                Pack Rate: <strong className="text-ink font-mono">{formatINR(effectivePrice)}</strong> /{packName || "pack"}
              </span>
              <span className="text-accent font-semibold">
                {unitsPerPack > 1 ? (
                  <>Derived Base Rate: <strong className="font-mono">₹{derivedLooseRate}</strong> /{looseName || "pc"}</>
                ) : (
                  <>Single Unit Item (1 {packName || "pc"} = 1 {looseName || "pc"})</>
                )}
              </span>
            </div>
          </div>

          {/* Persist to Master Checkbox */}
          <label className="flex items-start gap-2.5 p-3 rounded border border-line bg-canvas hover:bg-surface cursor-pointer transition-colors">
            <input
              type="checkbox"
              checked={persistMaster}
              onChange={(e) => setPersistMaster(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-line text-accent focus:ring-accent"
            />
            <div>
              <p className="font-semibold text-ink text-xs">Update Product Master permanently</p>
              <p className="text-xs text-ink-2 mt-0.5">
                Save this unit configuration (1 {packName || "pack"} = {unitsPerPack} {looseName || "pcs"}) to the product master for future bills and stock ledger.
              </p>
            </div>
          </label>

          {saveError && (
            <div className="rounded border border-danger-line bg-danger-bg px-3 py-2 text-xs text-danger">
              {saveError}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-5 py-3 border-t border-line bg-canvas flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="px-3.5 py-1.5 rounded border border-line text-xs font-semibold text-ink-2 hover:text-ink hover:bg-surface transition-colors cursor-pointer"
          >
            Cancel (Esc)
          </button>
          <button data-enter-primary
            type="button"
            onClick={handleSave}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded bg-accent text-xs font-semibold text-accent-ink shadow-xs hover:opacity-90 transition-opacity cursor-pointer"
          >
            <Check className="h-3.5 w-3.5" />
            Apply Unit & Conversion (Enter)
          </button>
        </div>
      </div>
    </div>
  );
};
