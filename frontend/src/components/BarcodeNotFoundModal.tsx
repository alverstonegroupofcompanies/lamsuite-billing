import React, { useEffect, useRef, useState } from "react";
import { Barcode, Link2, Plus, Search, X } from "lucide-react";
import { productsStore, type ProductItem } from "../lib/masters/productsStore";
import { attachProductBarcode } from "../lib/data/serverMasters";
import { useModalEscape } from "../lib/ui/modalEscapeManager";

interface BarcodeNotFoundModalProps {
  isOpen: boolean;
  scannedBarcode: string;
  onClose: () => void;
  onAttachedToProduct: (product: ProductItem, unitName?: string) => void;
  onCreateNewProduct: (barcode: string) => void;
}

export const BarcodeNotFoundModal: React.FC<BarcodeNotFoundModalProps> = ({
  isOpen,
  scannedBarcode,
  onClose,
  onAttachedToProduct,
  onCreateNewProduct,
}) => {
  useModalEscape(isOpen, onClose);

  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<ProductItem[]>([]);
  const [unitName, setUnitName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setQuery("");
    setMatches([]);
    setUnitName("");
    setError(null);
    setIsSaving(false);
    const timer = setTimeout(() => searchRef.current?.focus(), 30);
    return () => clearTimeout(timer);
  }, [isOpen, scannedBarcode]);

  useEffect(() => {
    if (!isOpen) return;
    const q = query.trim();
    if (!q) {
      setMatches([]);
      return;
    }
    let active = true;
    productsStore
      .searchProducts(q)
      .then((res) => {
        if (active) setMatches(res.slice(0, 10));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [query, isOpen]);

  if (!isOpen) return null;

  const handleAttach = async (product: ProductItem) => {
    setError(null);
    setIsSaving(true);
    try {
      const updated = await attachProductBarcode(
        product.id,
        scannedBarcode,
        unitName.trim() || undefined
      );
      const nextSec = Array.isArray(updated.secondary_barcodes)
        ? (updated.secondary_barcodes as unknown[]).map(String)
        : [...(product.secondary_barcodes ?? []), scannedBarcode];
      const merged: ProductItem = { ...product, secondary_barcodes: nextSec };
      await productsStore.upsertProduct(merged);
      onAttachedToProduct(merged, unitName.trim() || undefined);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not attach barcode.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
      <div className="w-full max-w-md rounded-xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 bg-slate-50">
          <div className="flex items-center gap-2">
            <Barcode className="h-5 w-5 text-indigo-600" />
            <div>
              <h3 className="text-sm font-bold text-slate-800">Barcode Not Found</h3>
              <p className="text-[11px] font-mono text-slate-500">{scannedBarcode}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 text-xs">
          {error && (
            <div className="rounded-lg bg-red-50 border border-red-200 p-2.5 text-red-700">
              {error}
            </div>
          )}

          <div>
            <label className="font-semibold text-slate-700 block mb-1">
              Attach to Existing Product
            </label>
            <div className="relative">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search existing product by name..."
                className="w-full rounded border border-slate-300 pl-8 pr-3 py-1.5 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="font-semibold text-slate-700 block mb-1">
              Optional Unit for This Barcode
            </label>
            <input
              type="text"
              value={unitName}
              onChange={(e) => setUnitName(e.target.value.toUpperCase())}
              placeholder="e.g. STRIP, BOX, LOOSE"
              className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs uppercase text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          {matches.length > 0 && (
            <div className="max-h-44 overflow-y-auto rounded border border-slate-200 divide-y divide-slate-100">
              {matches.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  disabled={isSaving}
                  onClick={() => handleAttach(p)}
                  className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-indigo-50 transition-colors"
                >
                  <div>
                    <div className="font-semibold text-slate-800">{p.name}</div>
                    <div className="text-[10px] text-slate-500 font-mono">
                      MRP ₹{p.mrp} · {p.unit_name || "STRIP"}
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                    <Link2 className="h-3 w-3" /> Attach
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel (Esc)
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onCreateNewProduct(scannedBarcode);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 font-bold text-white hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              Create New Product
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
