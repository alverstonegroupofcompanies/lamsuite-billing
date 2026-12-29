import React, { useState, useEffect, useRef, useId, useCallback, useMemo } from "react";
import { formatINR } from "./ui/format";
import ReactDOM from "react-dom";
import { Search, ChevronDown, X, Check, Package } from "lucide-react";
import {
  productsStore,
  formatExpiryDisplay,
  isBatchNearExpiry,
  type ProductBatch,
  type ProductItem,
} from "../lib/masters/productsStore";
import { useRenderWindow } from "./ui/useRenderWindow";
import { companySettingsService } from "../lib/settings/companySettingsService";

export interface BatchComboboxOption {
  batch: ProductBatch;
  product?: ProductItem;
  productName: string;
  batchNo: string;
  stockQty: number;
  formattedExpiry: string;
  mrp?: number;
  sellingRate?: number;
  searchString: string;
}

export interface BatchComboboxProps {
  value: string; // selected batch id
  onChange: (batchId: string, batch?: ProductBatch, product?: ProductItem) => void;
  batches?: ProductBatch[];
  products?: ProductItem[] | Record<string, ProductItem>;
  /** Restrict options to one product (purchase inward rows). */
  productId?: string;
  /** Allow committing a batch number that does not exist yet. */
  allowCustomValue?: boolean;
  /** Current free-text batch number when the batch is not in the master. */
  customValue?: string;
  onCustomValueChange?: (text: string) => void;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  filterInStockOnly?: boolean;
  autoFocus?: boolean;
  /** Open the list on mount, for a grid cell the operator has already clicked into. */
  autoOpen?: boolean;
  id?: string;
  /** Enter on the closed trigger, or after a selection, advances to the next field. */
  onEnter?: () => void;
}

/** Helper component to highlight matching substrings */
function HighlightMatch({ text, query }: { text: string; query: string }) {
  if (!query || !text) return <>{text}</>;
  const trimmed = query.trim();
  if (!trimmed) return <>{text}</>;

  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(${escaped})`, "gi");
  const parts = text.split(regex);

  return (
    <>
      {parts.map((part, i) =>
        regex.test(part) ? (
          <mark
            key={i}
            className="rounded-xs bg-warn-bg px-0.5 font-semibold text-warn"
          >
            {part}
          </mark>
        ) : (
          part
        )
      )}
    </>
  );
}

export const BatchCombobox: React.FC<BatchComboboxProps> = ({
  value,
  onChange,
  batches: externalBatches,
  products: externalProducts,
  productId,
  allowCustomValue = false,
  customValue = "",
  onCustomValueChange,
  placeholder = "Search product name or batch...",
  disabled = false,
  required = false,
  className = "",
  filterInStockOnly = false,
  autoFocus = false,
  autoOpen = false,
  id,
  onEnter,
}) => {
  const componentId = useId();
  const inputId = id || componentId;
  const listboxId = `${inputId}-listbox`;

  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  // True from the first key typed on the closed trigger until the dropdown closes again.
  const typingOpenRef = useRef(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  // Fallback internal data if props are not provided
  const [internalBatches, setInternalBatches] = useState<ProductBatch[]>([]);
  const [internalProducts, setInternalProducts] = useState<Record<string, ProductItem>>({});

  const triggerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // Load batches if not provided externally
  useEffect(() => {
    if (externalBatches) return;
    let isMounted = true;
    productsStore
      .getAllBatches()
      .then((b) => {
        if (isMounted) setInternalBatches(b);
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, [externalBatches]);

  // Load products if not provided externally
  useEffect(() => {
    if (externalProducts) return;
    let isMounted = true;
    productsStore
      .getAllProducts()
      .then((prods) => {
        if (!isMounted) return;
        const pMap: Record<string, ProductItem> = {};
        for (const p of prods) {
          pMap[p.id] = p;
        }
        setInternalProducts(pMap);
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, [externalProducts]);

  // Resolved product map
  const productMap = useMemo<Record<string, ProductItem>>(() => {
    if (externalProducts) {
      if (Array.isArray(externalProducts)) {
        const map: Record<string, ProductItem> = {};
        for (const p of externalProducts) {
          map[p.id] = p;
        }
        return map;
      }
      return externalProducts;
    }
    return internalProducts;
  }, [externalProducts, internalProducts]);

  // Active batches
  const batches = externalBatches || internalBatches;

  // Build mapped options
  const allOptions = useMemo<BatchComboboxOption[]>(() => {
    let sourceBatches = batches;
    if (productId) {
      sourceBatches = sourceBatches.filter((b) => b.product_id === productId);
    }
    if (filterInStockOnly) {
      sourceBatches = sourceBatches.filter((b) => (b.stock_qty || 0) > 0);
    }

    return sourceBatches.map((b) => {
      const prod = productMap[b.product_id];
      const prodName = prod?.name || "Unknown Product";
      const batchNo = b.batch_no || "";
      const secBarcodes = prod?.secondary_barcodes
        ? prod.secondary_barcodes.map((x: any) => (typeof x === "string" ? x : x?.code || "")).join(" ")
        : "";
      const searchString = `${prodName} ${batchNo} ${b.barcode || ""} ${prod?.barcode || ""} ${secBarcodes} ${prod?.generic_name || ""} ${prod?.hsn_sac_code || ""}`.toLowerCase();

      return {
        batch: b,
        product: prod,
        productName: prodName,
        batchNo,
        stockQty: b.stock_qty ?? 0,
        formattedExpiry: formatExpiryDisplay(b.expiry_date),
        mrp: b.mrp,
        sellingRate: b.selling_rate,
        searchString,
      };
    });
  }, [batches, productMap, filterInStockOnly, productId]);

  // Find currently selected option
  const selectedOption = useMemo(() => {
    return allOptions.find((opt) => opt.batch.id === value);
  }, [allOptions, value]);

  // Filtered and ranked options based on searchQuery
  const filteredOptions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      // Sort alphabetically by product name, then FEFO by expiry
      return [...allOptions].sort((a, b) => {
        const nameCmp = a.productName.localeCompare(b.productName);
        if (nameCmp !== 0) return nameCmp;
        return (a.batch.expiry_date || "").localeCompare(b.batch.expiry_date || "");
      });
    }

    const matches = allOptions.filter((opt) => opt.searchString.includes(q));

    // Rank results: product name matches first, then batch number matches
    return matches.sort((a, b) => {
      const aProdStarts = a.productName.toLowerCase().startsWith(q);
      const bProdStarts = b.productName.toLowerCase().startsWith(q);
      if (aProdStarts && !bProdStarts) return -1;
      if (!aProdStarts && bProdStarts) return 1;

      const aProdHas = a.productName.toLowerCase().includes(q);
      const bProdHas = b.productName.toLowerCase().includes(q);
      if (aProdHas && !bProdHas) return -1;
      if (!aProdHas && bProdHas) return 1;

      const aBatchStarts = a.batchNo.toLowerCase().startsWith(q);
      const bBatchStarts = b.batchNo.toLowerCase().startsWith(q);
      if (aBatchStarts && !bBatchStarts) return -1;
      if (!aBatchStarts && bBatchStarts) return 1;

      return a.productName.localeCompare(b.productName);
    });
  }, [allOptions, searchQuery]);

  const customText = searchQuery.trim();
  const showCustomOption =
    allowCustomValue &&
    customText.length > 0 &&
    !filteredOptions.some((opt) => opt.batchNo.toLowerCase() === customText.toLowerCase());
  const totalOptions = filteredOptions.length + (showCustomOption ? 1 : 0);

  // Portal positioning
  const [dropdownCoords, setDropdownCoords] = useState<{
    top: number;
    left: number;
    width: number;
    placement: "top" | "bottom";
  } | null>(null);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const minWidth = Math.max(rect.width, 380);
    let left = rect.left;

    if (left + minWidth > window.innerWidth - 16) {
      left = Math.max(16, window.innerWidth - minWidth - 16);
    }

    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const dropdownHeight = 300;

    const openUpwards = spaceBelow < dropdownHeight && spaceAbove > spaceBelow;

    setDropdownCoords({
      top: openUpwards ? Math.max(8, rect.top - dropdownHeight - 4) : rect.bottom + 4,
      left,
      width: minWidth,
      placement: openUpwards ? "top" : "bottom",
    });
  }, []);

  // Recalculate position on resize / scroll
  useEffect(() => {
    if (!isOpen) return;
    updatePosition();

    const handleScrollOrResize = () => updatePosition();
    window.addEventListener("resize", handleScrollOrResize, { passive: true });
    window.addEventListener("scroll", handleScrollOrResize, { capture: true, passive: true });

    return () => {
      window.removeEventListener("resize", handleScrollOrResize);
      window.removeEventListener("scroll", handleScrollOrResize, { capture: true });
    };
  }, [isOpen, updatePosition]);

  // Reset highlight on search change
  useEffect(() => {
    setHighlightedIndex(0);
  }, [searchQuery]);

  // Focus trigger on mount when requested (purchase entry row)
  useEffect(() => {
    if (!autoFocus) return;
    const timer = setTimeout(() => {
      triggerRef.current?.focus();
      if (autoOpen) setIsOpen(true);
    }, 40);
    return () => clearTimeout(timer);
  }, [autoFocus, autoOpen]);

  // Focus search input when dropdown opens
  useEffect(() => {
    if (!isOpen) typingOpenRef.current = false;
    if (isOpen) {
      updatePosition();
      setTimeout(() => {
        const input = searchInputRef.current;
        if (!input) return;
        input.focus();
        // Caret at the end, nothing selected: the next key must append to what was typed.
        const end = input.value.length;
        input.setSelectionRange(end, end);
      }, 20);
    }
  }, [isOpen, updatePosition]);

  // Click outside to close
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        listRef.current &&
        !listRef.current.contains(target)
      ) {
        setIsOpen(false);
        setSearchQuery("");
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isOpen]);

  // Auto-scroll highlighted option into view
  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const activeEl = listRef.current.querySelector(
      `[data-index="${highlightedIndex}"]`
    ) as HTMLElement | null;
    if (activeEl) {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [highlightedIndex, isOpen]);

  // Every batch is searched; only the rows drawn grow with the scroll. The index
  // after the last row is the "new batch" entry, which needs no extra rows.
  const drawn = useRenderWindow(
    filteredOptions.length,
    filteredOptions,
    Math.min(highlightedIndex, filteredOptions.length - 1),
  );

  const selectOption = (opt: BatchComboboxOption) => {
    onChange(opt.batch.id, opt.batch, opt.product);
    setIsOpen(false);
    setSearchQuery("");
    triggerRef.current?.focus();
    onEnter?.();
  };

  const selectCustomValue = () => {
    if (!customText) return;
    onCustomValueChange?.(customText);
    onChange("", undefined, undefined);
    setIsOpen(false);
    setSearchQuery("");
    triggerRef.current?.focus();
    onEnter?.();
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChange("", undefined, undefined);
    setSearchQuery("");
  };

  // Keyboard navigation on trigger button
  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;

    if (e.key === "Enter" && !isOpen) {
      if (onEnter) {
        e.preventDefault();
        onEnter();
        return;
      }
    }

    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setIsOpen(true);
      return;
    }

    // Direct alphanumeric typing opens dropdown and sets initial search character
    // Keys that land here before focus reaches the search box (fast typing, a scanner) append
    // to what is already typed instead of replacing it.
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const append = isOpen || typingOpenRef.current;
      typingOpenRef.current = true;
      setSearchQuery((prev) => (append ? prev + e.key : e.key));
      setIsOpen(true);
    }
  };

  // Keyboard navigation inside search input
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setHighlightedIndex((prev) => (prev + 1 >= totalOptions ? 0 : prev + 1));
        break;

      case "ArrowUp":
        e.preventDefault();
        setHighlightedIndex((prev) => (prev - 1 < 0 ? Math.max(0, totalOptions - 1) : prev - 1));
        break;

      case "Enter":
        e.preventDefault();
        if (highlightedIndex < filteredOptions.length) {
          if (filteredOptions[highlightedIndex]) {
            selectOption(filteredOptions[highlightedIndex]);
          }
        } else if (showCustomOption) {
          selectCustomValue();
        }
        break;

      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(false);
        setSearchQuery("");
        triggerRef.current?.focus();
        break;

      case "Tab":
        setIsOpen(false);
        setSearchQuery("");
        break;
    }
  };

  return (
    <div className={`relative ${className}`}>
      {/* Combobox Trigger */}
      <div
        ref={triggerRef}
        id={inputId}
        tabIndex={disabled ? -1 : 0}
        role="combobox"
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-required={required}
        aria-controls={listboxId}
        onKeyDown={handleTriggerKeyDown}
        onClick={() => {
          if (!disabled) setIsOpen((prev) => !prev);
        }}
        className={`flex items-center justify-between w-full rounded border bg-surface px-2.5 py-2 text-xs transition-colors cursor-pointer select-none ${
          disabled
            ? "opacity-50 cursor-not-allowed border-line"
            : isOpen
            ? "border-accent ring-1 ring-accent"
            : "border-line hover:border-accent focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1 pr-1">
          {selectedOption ? (
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <Package className="h-4 w-4 text-accent shrink-0" />
              <span className="font-semibold text-ink truncate">
                {selectedOption.productName}
              </span>
              <span className="shrink-0 font-mono text-xs bg-canvas border border-line px-1.5 py-0.5 rounded text-ink-2 font-medium">
                Batch: {selectedOption.batchNo}
              </span>
              <span
                className={`shrink-0 font-mono text-xs ${
                  selectedOption.stockQty <= 0
                    ? "text-danger font-semibold"
                    : "text-ink-2"
                }`}
              >
                ({selectedOption.stockQty} on hand)
              </span>
            </div>
          ) : allowCustomValue && customValue ? (
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <Package className="h-4 w-4 text-accent shrink-0" />
              <span className="shrink-0 font-mono text-xs bg-canvas border border-line px-1.5 py-0.5 rounded text-ink font-semibold uppercase">
                Batch: {customValue}
              </span>
              <span className="truncate text-xs font-medium text-accent">New batch</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-ink-2">
              <Search className="h-3.5 w-3.5 shrink-0 text-ink-3" />
              <span className="truncate">{placeholder}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0 text-ink-2">
          {selectedOption && !disabled && (
            <button
              type="button"
              onClick={handleClear}
              title="Clear selection"
              className="p-0.5 rounded hover:bg-canvas hover:text-ink transition-colors mr-0.5"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <ChevronDown
            className={`h-4 w-4 transition-transform duration-150 ${
              isOpen ? "rotate-180 text-accent" : "text-ink-2"
            }`}
          />
        </div>
      </div>

      {/* Floating Dropdown Portal */}
      {isOpen &&
        dropdownCoords &&
        ReactDOM.createPortal(
          <div
            ref={listRef}
            id={listboxId}
            role="listbox"
            style={{
              position: "fixed",
              top: `${dropdownCoords.top}px`,
              left: `${dropdownCoords.left}px`,
              width: `${dropdownCoords.width}px`,
              zIndex: 9999,
            }}
            className="flex flex-col max-h-72 rounded border border-line bg-surface shadow-dialog overflow-hidden text-xs duration-100"
          >
            {/* Search Input Header */}
            <div className="p-2 border-b border-line bg-canvas shrink-0">
              <div className="relative flex items-center">
                <Search className="absolute left-2.5 h-3.5 w-3.5 text-ink-2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  placeholder="Search product name or batch number..."
                  className="w-full rounded border border-line bg-surface pl-8 pr-7 py-1.5 text-xs text-ink focus:border-accent focus:outline-none placeholder:text-ink-2"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-2 text-ink-2 hover:text-ink p-0.5"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Results List */}
            <div className="overflow-y-auto divide-y divide-line/50 flex-1" onScroll={drawn.onScroll}>
              {filteredOptions.length === 0 ? (
                <div className="p-6 text-center text-xs text-ink-2">
                  <Search className="mx-auto h-5 w-5 opacity-40 mb-1.5" />
                  <p className="font-medium text-ink">No batches found</p>
                  <p className="text-xs text-ink-2 mt-0.5">
                    No matching product name or batch for &ldquo;{searchQuery}&rdquo;
                  </p>
                </div>
              ) : (
                filteredOptions.slice(0, drawn.count).map((opt, idx) => {
                  const isHighlighted = highlightedIndex === idx;
                  const isCurrent = opt.batch.id === value;

                  return (
                    <div
                      key={opt.batch.id}
                      data-index={idx}
                      role="option"
                      aria-selected={isCurrent}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      onClick={() => selectOption(opt)}
                      className={`flex items-center justify-between px-3 py-2 cursor-pointer transition-colors ${
                        isHighlighted
                          ? "bg-accent-soft text-ink border-l-3 border-l-accent pl-2.5"
                          : isCurrent
                          ? "bg-surface-hover/70"
                          : "hover:bg-surface-hover"
                      }`}
                    >
                      <div className="min-w-0 flex-1 pr-2">
                        {/* Primary: Product Name */}
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-xs text-ink truncate">
                            <HighlightMatch text={opt.productName} query={searchQuery} />
                          </span>
                        </div>

                        {/* Secondary: Batch, Stock, Expiry, Rate */}
                        <div className="flex items-center gap-2 text-xs text-ink-2 mt-0.5 font-mono">
                          <span className="bg-canvas border border-line px-1.5 py-0.2 rounded text-xs text-ink font-semibold">
                            Batch: <HighlightMatch text={opt.batchNo} query={searchQuery} />
                          </span>
                          <span>•</span>
                          <span
                            className={
                              opt.stockQty <= 0
                                ? "text-danger font-semibold"
                                : "text-ink"
                            }
                          >
                            Stock: {opt.stockQty}
                          </span>
                          <span>•</span>
                          <span>Exp: {opt.formattedExpiry}</span>
                          {opt.batch.status && opt.batch.status !== "active" && (
                            <span className="rounded bg-danger-bg px-1.5 py-0.2 text-xs font-semibold uppercase text-danger border border-danger-line">
                              {opt.batch.status}
                            </span>
                          )}
                          {isBatchNearExpiry(
                            opt.batch,
                            companySettingsService.getSettings().near_expiry_warning_days ?? 90
                          ) && (
                            <span className="rounded bg-warn-bg px-1.5 py-0.2 text-xs font-semibold uppercase text-warn border border-warn-line">
                              Expiring Soon
                            </span>
                          )}
                          {(opt.sellingRate || opt.mrp) && (
                            <>
                              <span>•</span>
                              <span>{formatINR(Number(opt.sellingRate || opt.mrp || 0))}</span>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Right Checkmark */}
                      {isCurrent && (
                        <div className="shrink-0 text-accent">
                          <Check className="h-4 w-4" />
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {showCustomOption && (
                <div
                  data-index={filteredOptions.length}
                  role="option"
                  aria-selected={highlightedIndex === filteredOptions.length}
                  onMouseEnter={() => setHighlightedIndex(filteredOptions.length)}
                  onClick={selectCustomValue}
                  className={`flex items-center gap-2 px-3 py-2.5 cursor-pointer text-xs font-semibold text-accent border-t border-line ${
                    highlightedIndex === filteredOptions.length
                      ? "bg-accent-soft"
                      : "hover:bg-surface-hover"
                  }`}
                >
                  <Package className="h-4 w-4" />
                  <span className="truncate">Use new batch &quot;{customText}&quot;</span>
                  <span className="ml-auto font-mono text-xs font-normal text-ink-2">Enter</span>
                </div>
              )}
            </div>

            {/* Footer with total count */}
            <div className="px-3 py-1.5 bg-canvas border-t border-line text-xs text-ink-2 flex justify-between items-center shrink-0">
              <span>
                {filteredOptions.length} batch{filteredOptions.length === 1 ? "" : "es"} available
              </span>
              <span className="font-mono text-xs text-ink-3">
                ↑↓ Navigate • ↵ Select • Esc Close
              </span>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
