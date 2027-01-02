import React, { useEffect, useRef, useState } from "react";
import { formatINR } from "../ui/format";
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
      aria-label="Map product"
      onKeyDown={(e) => {
        // Keyboard-only: Ctrl+Enter saves the pick from anywhere in the popup.
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && picked && !saving) {
          e.preventDefault();
          void handleSave();
        }
      }}
    >
      <div className="w-full max-w-xl rounded-xl bg-surface shadow-2xl border border-line overflow-hidden text-xs">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5 bg-surface-subtle">
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4 text-accent" />
            <h3 className="text-sm font-semibold text-ink">Map Product — {line.seller_product_name}</h3>
          </div>
          <button onClick={onClose} aria-label="Close mapping" className="text-ink-3 hover:text-ink-2">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          <div className="rounded-lg bg-surface-subtle border border-line p-2.5 text-xs text-ink-2">
            Seller line: <span className="font-semibold text-ink">{line.seller_product_name}</span>
            {line.seller_barcode ? ` · ${line.seller_barcode}` : ""}
            {line.seller_hsn ? ` · HSN ${line.seller_hsn}` : ""}
            {` · ${line.qty} + ${line.free_qty} free ${line.unit_name || "pack"}s`}
            {line.loose_qty || line.free_loose_qty
              ? ` + ${line.loose_qty} + ${line.free_loose_qty} free ${line.sub_unit_name || "loose"}`
              : ""}
            {` · pack of ${line.units_per_pack}`}
          </div>

          {error && (
            <div role="alert" className="rounded-lg bg-danger-bg p-2.5 text-danger border border-danger-line">
              {error}
            </div>
          )}

          {picked ? (
            <div className="flex items-center justify-between rounded-lg border border-ok-line bg-ok-bg p-2.5">
              <div className="flex items-center gap-2">
                <Package className="h-4 w-4 text-ok" />
                <div>
                  <div className="font-semibold text-ok">{picked.name}</div>
                  <div className="text-xs text-ok">
                    {picked.barcode ? `${picked.barcode} · ` : ""}pack of {picked.units_per_pack} · MRP {formatINR(Number(picked.mrp))}
                  </div>
                </div>
              </div>
              <button
                onClick={() => setPicked(null)}
                className="text-xs font-semibold text-ok underline hover:text-ok"
              >
                Change
              </button>
            </div>
          ) : (
            <div>
              <label htmlFor="inter-store-map-search" className="font-semibold text-ink block mb-1">
                Search this store's products
              </label>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-ink-3" />
                <input
                  id="inter-store-map-search"
                  ref={searchRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={handleSearchKey}
                  placeholder="Name or barcode…"
                  className="w-full rounded border border-line pl-8 pr-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
              {results.length > 0 && (
                <ul className="mt-1 max-h-48 overflow-y-auto rounded border border-line divide-y divide-line-soft">
                  {results.map((row, idx) => (
                    <li key={row.id}>
                      <button
                        onClick={() => pick(row)}
                        onMouseEnter={() => setHighlight(idx)}
                        className={`w-full text-left px-3 py-2 ${idx === highlight ? "bg-accent-soft" : "bg-surface hover:bg-surface-subtle"}`}
                      >
                        <span className="font-semibold text-ink">{row.name}</span>
                        <span className="ml-2 text-xs text-ink-3">
                          {row.barcode ? `${row.barcode} · ` : ""}pack of {row.units_per_pack} · GST {row.gst_percent}%
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {query.trim() && results.length === 0 && (
                <div className="mt-1 text-xs text-ink-3">No matching product in this store.</div>
              )}
            </div>
          )}

          <div>
            <label htmlFor="inter-store-map-note" className="font-semibold text-ink block mb-1">
              Conversion note (optional)
            </label>
            <input
              id="inter-store-map-note"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. seller strip of 15 = our strip of 10 + 5 loose"
              className="w-full rounded border border-line px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between pt-3 border-t border-line">
            <button
              onClick={() => setIsQuickAddOpen(true)}
              className="flex items-center gap-1.5 rounded-lg border border-accent bg-accent-soft px-3 py-2 font-semibold text-accent hover:bg-accent-soft"
            >
              <Plus className="h-3.5 w-3.5" />
              Create product
            </button>
            <div className="flex gap-2">
              <button
                onClick={onClose}
                className="rounded-lg border border-line bg-surface px-4 py-2 font-semibold text-ink hover:bg-surface-subtle"
              >
                Cancel
              </button>
              <button data-enter-primary
                onClick={handleSave}
                disabled={saving || !picked}
                className="rounded-lg bg-accent px-4 py-2 font-semibold text-accent-ink shadow-xs hover:bg-accent-hover disabled:opacity-50"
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