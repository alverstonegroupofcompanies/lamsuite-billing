import React, { useEffect, useRef, useState } from "react";
import { Link2, Package, Plus, Search, X } from "lucide-react";
import { productsStore, type ProductItem } from "../../lib/masters/productsStore";
import {
  mapDocumentLines,
  type InterStoreDocumentLine,
  type InterStoreIncomingDocument,
} from "../../lib/sales/interStoreInboxService";
import { ProductQuickAddModal } from "../purchases/ProductQuickAddModal";
import { useModalEscape } from "../../lib/ui/modalEscapeManager";

interface LineMappingModalProps {
  documentId: number;
  line: InterStoreDocumentLine;
  onClose: () => void;
  onMapped: (result: { document: InterStoreIncomingDocument; lines: InterStoreDocumentLine[] }) => void;
}

/**
 * The buyer's answer to one seller line: pick the product this store stocks
 * (or create it from the seller's snapshot), note any pack conversion, and let
 * the server file the mapping. The server refuses a product outside this
 * store's catalog with its own message.
 */
export const LineMappingModal: React.FC<LineMappingModalProps> = ({ documentId, line, onClose, onMapped }) => {
  useModalEscape(true, onClose);

  const searchRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ProductItem[]>([]);
  const [highlight, setHighlight] = useState(0);
  const [picked, setPicked] = useState<ProductItem | null>(
    line.buyer_product
      ? ({
          id: String(line.buyer_product.id),
          name: line.buyer_product.name,
          barcode: line.buyer_product.barcode,
          mrp: line.buyer_product.mrp,
          sel_rate: line.buyer_product.mrp,
          gst_percent: line.buyer_product.gst_percent,
          units_per_pack: line.buyer_product.units_per_pack,
          is_active: true,
        } as ProductItem)
      : null
  );
  const [note, setNote] = useState(line.conversion_note ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => searchRef.current?.focus(), 30);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const term = query.trim();
    if (!term) {
      setResults([]);
      setHighlight(0);
      return;
    }
    const timer = setTimeout(() => {
      productsStore
        .searchProducts(term)
        .then((rows) => {
          setResults(rows.slice(0, 10));
          setHighlight(0);
        })
        .catch(() => setResults([]));
    }, 120);
    return () => clearTimeout(timer);
  }, [query]);

  const pick = (product: ProductItem) => {
    setPicked(product);
    setQuery("");
    setResults([]);
    setError(null);
  };

  const handleSearchKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlight((prev) => Math.min(results.length - 1, prev + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((prev) => Math.max(0, prev - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const row = results[highlight];
      if (row) pick(row);
    }
  };

  const handleSave = async () => {
    if (!picked) {
      setError("Pick a product from this store's catalog first.");
      return;
    }
    try {
      setSaving(true);
      setError(null);
      const result = await mapDocumentLines(documentId, [
        {
          line_id: line.id,
          buyer_product_id: Number(picked.id),
          conversion_note: note.trim() || undefined,
        },
      ]);
      onMapped(result);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The store did not answer.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      aria-label="Map product"
      onKeyDown={(e) => {
        // Keyboard-only: Ctrl+Enter saves the pick from anywhere in the popup.
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && picked && !saving) {
          e.preventDefault();
          void handleSave();
        }
      }}
    >
      <div className="w-full max-w-xl rounded-xl bg-white shadow-2xl border border-slate-200 overflow-hidden text-xs">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 bg-slate-50">
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4 text-indigo-600" />
            <h3 className="text-sm font-bold text-slate-800">Map Product — {line.seller_product_name}</h3>
          </div>
          <button onClick={onClose} aria-label="Close mapping" className="text-slate-400 hover:text-slate-600">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 text-[11px] text-slate-600">
            Seller line: <span className="font-semibold text-slate-800">{line.seller_product_name}</span>
            {line.seller_barcode ? ` · ${line.seller_barcode}` : ""}
            {line.seller_hsn ? ` · HSN ${line.seller_hsn}` : ""}
            {` · ${line.qty} + ${line.free_qty} free ${line.unit_name || "pack"}s`}
            {line.loose_qty || line.free_loose_qty
              ? ` + ${line.loose_qty} + ${line.free_loose_qty} free ${line.sub_unit_name || "loose"}`
              : ""}
            {` · pack of ${line.units_per_pack}`}
          </div>

          {error && (
            <div role="alert" className="rounded-lg bg-red-50 p-2.5 text-red-700 border border-red-200">
              {error}
            </div>
          )}

          {picked ? (
            <div className="flex items-center justify-between rounded-lg border border-emerald-300 bg-emerald-50 p-2.5">
              <div className="flex items-center gap-2">
                <Package className="h-4 w-4 text-emerald-600" />
                <div>
                  <div className="font-bold text-emerald-900">{picked.name}</div>
                  <div className="text-[10px] text-emerald-700">
                    {picked.barcode ? `${picked.barcode} · ` : ""}pack of {picked.units_per_pack} · MRP ₹{Number(picked.mrp).toFixed(2)}
                  </div>
                </div>
              </div>
              <button
                onClick={() => setPicked(null)}
                className="text-[11px] font-semibold text-emerald-700 underline hover:text-emerald-900"
              >
                Change
              </button>
            </div>
          ) : (
            <div>
              <label htmlFor="inter-store-map-search" className="font-semibold text-slate-700 block mb-1">
                Search this store's products
              </label>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  id="inter-store-map-search"
                  ref={searchRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={handleSearchKey}
                  placeholder="Name or barcode…"
                  className="w-full rounded border border-slate-300 pl-8 pr-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>
              {results.length > 0 && (
                <ul className="mt-1 max-h-48 overflow-y-auto rounded border border-slate-200 divide-y divide-slate-100">
                  {results.map((row, idx) => (
                    <li key={row.id}>
                      <button
                        onClick={() => pick(row)}
                        onMouseEnter={() => setHighlight(idx)}
                        className={`w-full text-left px-3 py-2 ${idx === highlight ? "bg-indigo-50" : "bg-white hover:bg-slate-50"}`}
                      >
                        <span className="font-semibold text-slate-800">{row.name}</span>
                        <span className="ml-2 text-[10px] text-slate-500">
                          {row.barcode ? `${row.barcode} · ` : ""}pack of {row.units_per_pack} · GST {row.gst_percent}%
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {query.trim() && results.length === 0 && (
                <div className="mt-1 text-[11px] text-slate-500">No matching product in this store.</div>
              )}
            </div>
          )}

          <div>
            <label htmlFor="inter-store-map-note" className="font-semibold text-slate-700 block mb-1">
              Conversion note (optional)
            </label>
            <input
              id="inter-store-map-note"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. seller strip of 15 = our strip of 10 + 5 loose"
              className="w-full rounded border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between pt-3 border-t border-slate-200">
            <button
              onClick={() => setIsQuickAddOpen(true)}
              className="flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-2 font-semibold text-indigo-700 hover:bg-indigo-100"
            >
              <Plus className="h-3.5 w-3.5" />
              Create product
            </button>
            <div className="flex gap-2">
              <button
                onClick={onClose}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                onClick={handleSave}
                disabled={saving || !picked}
                className="rounded-lg bg-indigo-600 px-4 py-2 font-bold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50"
              >
                {saving ? "Saving…" : "Save mapping"}
              </button>
            </div>
          </div>
        </div>
      </div>

      <ProductQuickAddModal
        isOpen={isQuickAddOpen}
        onClose={() => setIsQuickAddOpen(false)}
        onProductCreated={(product) => {
          setPicked(product);
          setIsQuickAddOpen(false);
        }}
        initialName={line.seller_product_name}
        initialBarcode={line.seller_barcode ?? ""}
        initialHsn={line.seller_hsn ?? undefined}
        initialMrp={line.mrp}
        initialGstPercent={line.gst_percent}
        initialPackSize={line.units_per_pack}
        initialUnit={line.unit_name ?? undefined}
        initialSubUnit={line.sub_unit_name ?? undefined}
      />
    </div>
  );
};