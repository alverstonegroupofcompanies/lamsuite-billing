import React from "react";
import { formatINR } from "../ui/format";
import { PackagePlus, SearchX } from "lucide-react";
import type { ProductItem } from "../../lib/masters/productsStore";
import { formatExpiryDisplay } from "../../lib/billing/unitConversion";
import { formatStock } from "../../lib/units/formatStock";

interface ProductSearchDropdownProps {
  results: ProductItem[];
  query: string;
  selectedIndex: number;
  /** PRD-02: only a counter allowed to reach Masters may create a product. */
  canQuickAdd: boolean;
  onSelect: (product: ProductItem) => void;
  onHighlight: (index: number) => void;
  onQuickAdd: (name: string) => void;
  /**
   * Set when this panel is the listbox of a dialog rather than a dropdown bolted to an
   * input: each row then carries the id the host's aria-activedescendant points at.
   */
  optionIdPrefix?: string;
}

/**
 * The POS product search panel. It renders matches, and — instead of a blank
 * silence — names the not-found state and offers to quick-add the product the
 * cashier just typed when the counter is allowed to manage masters.
 */
export const ProductSearchDropdown: React.FC<ProductSearchDropdownProps> = ({
  results,
  query,
  selectedIndex,
  canQuickAdd,
  onSelect,
  onHighlight,
  onQuickAdd,
  optionIdPrefix,
}) => {
  const trimmed = query.trim();

  return (
    <>
      {results.map((prod, index) => {
        const isSelected = index === selectedIndex;
        const isOutOfStock = (prod.current_stock || 0) <= 0;
        return (
          <div
            key={prod.id}
            role="option"
            aria-selected={isSelected}
            data-index={index}
            id={optionIdPrefix ? `${optionIdPrefix}${index}` : undefined}
            onMouseEnter={() => onHighlight(index)}
            onClick={() => onSelect(prod)}
            className={`flex cursor-pointer items-center justify-between px-4 py-2.5 text-xs transition-colors ${
              isSelected
                ? "bg-accent-soft text-ink border-l-4 border-l-accent pl-3"
                : "hover:bg-surface-hover text-ink"
            }`}
          >
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <p className={`font-semibold ${isSelected ? "text-accent font-semibold" : "text-ink"}`}>
                  {prod.name}
                </p>
                {prod.generic_name && (
                  <span className="rounded bg-surface-subtle px-1.5 py-0.5 text-xs text-ink-2 font-normal border border-line">
                    {prod.generic_name}
                  </span>
                )}
                {prod.units_per_pack > 1 && (
                  <span className="rounded bg-accent-soft px-1.5 py-0.5 text-xs text-accent font-medium">
                    Pack of {prod.units_per_pack} {prod.sub_unit_name || "pcs"}
                  </span>
                )}
                {isOutOfStock && (
                  <span className="rounded bg-danger-bg text-danger text-xs font-semibold px-1.5 py-0.2">
                    Out of Stock
                  </span>
                )}
              </div>
              <p className="text-xs text-ink-2 mt-0.5 font-mono">
                Barcode: <span>{prod.barcode || "—"}</span>{" "}
                {prod.hsn_sac_code ? `| HSN: ${prod.hsn_sac_code}` : ""} | GST: {prod.gst_percent}%
              </p>
            </div>
            <div className="text-right shrink-0 ml-4 font-mono">
              <p className="font-semibold text-ink text-sm tabular-nums">
                {formatINR((prod.sel_rate || prod.mrp))}
                <span className="text-xs text-ink-2 font-normal ml-0.5">
                  /{prod.units_per_pack > 1 ? (prod.unit_name || "Strip") : (prod.unit_name || "pc")}
                </span>
              </p>
              <p className="text-xs text-ink-2">
                MRP: {formatINR(prod.mrp)}
                {(prod as any).nearest_expiry ? ` • Exp: ${formatExpiryDisplay((prod as any).nearest_expiry)}` : ""}
              </p>
              <p
                className={`text-xs font-medium ${
                  !isOutOfStock ? "text-ok" : "text-danger font-semibold"
                }`}
              >
                Stock: {formatStock(prod.current_stock, prod.units_per_pack)}
              </p>
            </div>
          </div>
        );
      })}

      {trimmed !== "" && results.length === 0 && canQuickAdd && (
        <button
          type="button"
          data-testid="product-search-quick-add"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onQuickAdd(trimmed)}
          className="flex w-full items-center gap-3 px-4 py-3 text-left text-xs hover:bg-surface-hover text-ink transition-colors"
        >
          <PackagePlus className="h-4 w-4 shrink-0 text-accent" />
          <span className="min-w-0">
            <span className="block font-semibold truncate">Add “{trimmed}” as a new product</span>
            <span className="block text-xs text-ink-2">
              Quick add it now — it can be billed before stock arrives.
            </span>
          </span>
        </button>
      )}

      {trimmed !== "" && results.length === 0 && !canQuickAdd && (
        <div
          data-testid="product-search-empty"
          className="flex items-center gap-3 px-4 py-3 text-xs text-ink-2"
        >
          <SearchX className="h-4 w-4 shrink-0" />
          <span>No products match “{trimmed}”. Ask the owner for Masters access to add it.</span>
        </div>
      )}
    </>
  );
};
