import React, { useState, useEffect, useRef, useCallback } from "react";
import { Search, X } from "lucide-react";
import { productsStore, type ProductItem } from "../../lib/masters/productsStore";
import { useRenderWindow } from "../ui/useRenderWindow";
import { ProductSearchDropdown } from "./ProductSearchDropdown";
import { useModalEscape } from "../../lib/ui/modalEscapeManager";

interface ProductPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (product: ProductItem) => void;
  /** Names what the picked product is for, so the popup cannot read as a fresh scan. */
  heading?: string;
}

/**
 * A searchable catalog chooser for one decision: which product this is about.
 *
 * The billing grid's product cell opens it, and the row it was opened from is named in
 * the header — picking here replaces that line rather than adding another one, which is
 * what the entry-row search dropdown does.
 *
 * Keyboard model matches the batch picker: typing filters, ↑/↓ walk the matches and
 * wrap, Enter takes the highlighted row, a click takes the clicked one, Esc closes.
 * Escape itself belongs to the shared modal stack, so this never handles it directly.
 */
export const ProductPickerModal: React.FC<ProductPickerModalProps> = ({
  isOpen,
  onClose,
  onSelect,
  heading = "Select product",
}) => {
  const [query, setQuery] = useState("");
  const [allProducts, setAllProducts] = useState<ProductItem[]>([]);
  const [results, setResults] = useState<ProductItem[]>([]);
  const [highlight, setHighlight] = useState(0);
  const [isSearching, setIsSearching] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useModalEscape(isOpen, onClose);

  useEffect(() => {
    if (!isOpen) return;
    setQuery("");
    setHighlight(0);
    productsStore
      .getAllProducts()
      .then(setAllProducts)
      .catch(() => setAllProducts([]));
    setTimeout(() => inputRef.current?.focus(), 50);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setResults(allProducts);
      setHighlight(0);
      return;
    }
    let cancelled = false;
    setIsSearching(true);
    const timer = setTimeout(() => {
      productsStore
        .searchProducts(trimmed)
        .then((rows) => {
          if (cancelled) return;
          setResults(rows);
          setHighlight(0);
        })
        .catch(() => {
          if (!cancelled) setResults([]);
        })
        .finally(() => {
          if (!cancelled) setIsSearching(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, query, allProducts]);

  const pick = useCallback(
    (product: ProductItem) => onSelect(product),
    [onSelect]
  );

  const drawn = useRenderWindow(results.length, results, highlight);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Tab") return;
      if (results.length === 0) return;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setHighlight((prev) => (prev + step + results.length) % results.length);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        const product = results[Math.min(highlight, results.length - 1)];
        if (product) pick(product);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isOpen, results, highlight, pick]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const node = list.querySelector<HTMLElement>(`[data-index="${highlight}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="product-picker-title"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-4 select-none font-sans duration-100"
    >
      <div className="w-full max-w-2xl max-h-[85vh] rounded bg-surface shadow-dialog border border-line overflow-hidden flex flex-col">
        <div className="px-4 py-3 border-b border-line bg-canvas flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 id="product-picker-title" className="text-sm font-semibold text-ink truncate">
              {heading}
            </h3>
            <p className="text-xs text-ink-2">
              Type to search the catalog · ↑↓ to walk · Enter to pick
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1 text-ink-2 hover:text-ink rounded hover:bg-surface transition-colors cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-4 py-3 border-b border-line">
          <div className="relative">
            <Search className="h-4 w-4 text-ink-2 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name, generic, barcode or HSN"
              aria-label="Search catalog"
              className="w-full pl-9 pr-3 py-2.5 bg-canvas border border-line rounded text-sm text-ink focus:border-accent focus:outline-none"
            />
          </div>
        </div>

        <div
          ref={listRef}
          role="listbox"
          tabIndex={0}
          id="product-picker-listbox"
          aria-activedescendant={
            results.length > 0 ? `product-picker-option-${highlight}` : undefined
          }
          className="min-h-0 flex-1 overflow-y-auto"
          onScroll={drawn.onScroll}
        >
          {results.length > 0 ? (
            <ProductSearchDropdown
              results={results.slice(0, drawn.count)}
              query=""
              selectedIndex={highlight}
              canQuickAdd={false}
              onSelect={pick}
              onHighlight={setHighlight}
              onQuickAdd={() => {}}
              optionIdPrefix="product-picker-option-"
            />
          ) : (
            <div className="px-4 py-6 text-center text-xs text-ink-2">
              {isSearching
                ? "Searching the catalog…"
                : query.trim()
                  ? `No catalog product matches “${query.trim()}”.`
                  : "The catalog is empty for this store."}
            </div>
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-line bg-canvas flex items-center justify-between text-xs text-ink-2">
          <span>{results.length} product{results.length === 1 ? "" : "s"}</span>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded border border-line font-semibold hover:bg-surface hover:text-ink transition-colors cursor-pointer"
          >
            Cancel (Esc)
          </button>
        </div>
      </div>
    </div>
  );
};
