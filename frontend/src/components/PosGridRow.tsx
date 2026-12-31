import React from "react";
import { formatINR } from "./ui/format";
import { Trash2, X, Check, Pencil, AlertTriangle } from "lucide-react";
import { SmartQtyInput } from "./SmartQtyInput";
import { InlineCell } from "./InlineCell";
import { formatExpiryDisplay, calculateDerivedLooseRate } from "../lib/billing/unitConversion";
import type { PosCartLine } from "../lib/billing/posCartService";
import type { ColumnSetting } from "../lib/settings/companySettingsService";
import type { RateBasis } from "../lib/tax-engine/taxEngine";

export type PosRateBasis = "sel_rate" | "mrp" | "ptr" | "pts" | "ptss" | "loose_rate";

const TRADE_RATES = ["ptr", "pts", "ptss"] as const;
type TradeRateBasis = (typeof TRADE_RATES)[number];

const isTradeRateBasis = (basis: PosRateBasis): basis is TradeRateBasis =>
  (TRADE_RATES as readonly string[]).includes(basis);

export interface PosGridRowProps {
  idx: number;
  line: PosCartLine | null;
  isDraft?: boolean;
  isJustAdded?: boolean;
  isSelected?: boolean;
  visibleCols: ColumnSetting[];
  doctorName?: string;

  // Search input props for draft row when no product is picked yet
  searchQuery?: string;
  onSearchChange?: (val: string) => void;
  onSearchFocus?: () => void;
  onSearchBlur?: (e: React.FocusEvent) => void;
  onSearchKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  isDropdownOpen?: boolean;

  // Callbacks
  onSelectRow?: () => void;
  onQtyChange?: (packs: number, loose: number) => void;
  onFreeQtyChange?: (freePacks: number, freeLoose: number) => void;
  onQtyEnter?: () => void;
  onRateChange?: (newPrice: number, basis: PosRateBasis) => void;
  onDiscountClick?: () => void;
  onEditProductBatch?: () => void;
  /** Values typed straight into the line. */
  onBatchNoCommit?: (text: string) => void;
  onExpiryCommit?: (text: string) => void;
  onConversionCommit?: (unitsPerPack: number) => void;
  onMrpCommit?: (mrp: number) => void;
  /** Opens the product picker for this line. Omitted where there is no line to change. */
  onChangeProduct?: () => void;
  /** Opens the batch picker for this line. Falls back to the Alt+E editor when unset. */
  onChangeBatch?: () => void;
  onEditConversion?: () => void;
  onClearDraft?: () => void;
  onCommitDraft?: () => void;
  onRemoveLine?: () => void;
}

export const PosGridRow: React.FC<PosGridRowProps> = ({
  idx,
  line,
  isDraft = false,
  isJustAdded = false,
  isSelected = false,
  visibleCols,
  doctorName = "",
  searchQuery = "",
  onSearchChange,
  onSearchFocus,
  onSearchBlur,
  onSearchKeyDown,
  searchInputRef,
  isDropdownOpen = false,
  onSelectRow,
  onQtyChange,
  onFreeQtyChange,
  onQtyEnter,
  onRateChange,
  onDiscountClick,
  onEditProductBatch,
  onBatchNoCommit,
  onExpiryCommit,
  onConversionCommit,
  onMrpCommit,
  onChangeProduct,
  onChangeBatch,
  onEditConversion,
  onClearDraft,
  onCommitDraft,
  onRemoveLine,
}) => {
  const isWarningRow = Boolean(line && (line.selectedBatch?.stock_qty || 0) <= 0);

  // Derived values for MRP & Rate
  const rawBatchMrp = Number(line?.selectedBatch?.mrp ?? line?.product?.mrp ?? 0);
  const unitsPerPack = line?.product?.units_per_pack || 1;
  const isLoose = line?.rate_basis === "loose_rate";
  const sellingRate = Number(line?.selectedBatch?.selling_rate || line?.product?.sel_rate || 0);
  const activeTradeBasis = line && isTradeRateBasis(line.rate_basis) ? line.rate_basis : null;
  const unitLabel = isLoose
    ? line?.product?.sub_unit_name || "pc"
    : line?.product?.unit_name || (unitsPerPack > 1 ? "Strip" : "pc");

  let applicableMrp = rawBatchMrp;
  if (line) {
    if (!isLoose && unitsPerPack > 1 && rawBatchMrp < line.unit_price && rawBatchMrp * unitsPerPack >= line.unit_price) {
      applicableMrp = rawBatchMrp * unitsPerPack;
    } else if (isLoose && unitsPerPack > 1 && rawBatchMrp > line.unit_price) {
      applicableMrp = Number((rawBatchMrp / unitsPerPack).toFixed(2));
    }
  }

  const isRateAboveMrp = Boolean(line && line.unit_price > applicableMrp + 0.01);

  // Row styling
  // Rows divide with a hairline; the selected row gets the accent tint and a 3px bar on its first cell.
  let rowClass = "cursor-pointer text-ink [&>td]:border-b [&>td]:border-line-soft transition-colors duration-100 ";
  if (isDraft) {
    rowClass += "bg-surface ";
    if (isSelected) {
      rowClass += "ring-2 ring-inset ring-accent ";
    }
  } else if (isSelected) {
    rowClass += "bg-accent-soft [&>td:first-child]:shadow-[inset_3px_0_0_var(--accent)] ";
  } else if (isWarningRow) {
    rowClass += "bg-warn-bg [&>td:first-child]:shadow-[inset_3px_0_0_var(--warn)] ";
  } else {
    rowClass += "hover:bg-surface-hover ";
  }

  return (
    <tr
      id={isDraft ? "pos-inline-entry-row" : line ? `cart-row-${line.id}` : undefined}
      role="row"
      aria-selected={isSelected}
      onClick={onSelectRow}
      className={rowClass}
    >
      {visibleCols.map((col) => {
        switch (col.id) {
          case "idx":
            return (
              <td key="idx" className="px-2 py-1.5 text-center text-ink-2 font-mono text-xs">
                {isDraft ? (
                  <span className="text-accent font-semibold text-xs select-none">+</span>
                ) : (
                  idx + 1
                )}
              </td>
            );

          case "product_name":
            return (
              <td key="product_name" className="px-2 py-1.5 font-semibold text-ink">
                {isDraft && !line ? (
                  <div className="relative w-full">
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={searchQuery}
                      onChange={(e) => onSearchChange?.(e.target.value)}
                      onFocus={onSearchFocus}
                      onBlur={onSearchBlur}
                      onKeyDown={onSearchKeyDown}
                      placeholder="Scan barcode or type product name (e.g. 3*paracetamol)"
                      className="w-full rounded border border-line bg-surface px-2.5 py-1.5 text-xs text-ink placeholder-ink-2 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent transition-colors font-normal"
                      aria-label="Scan barcode or type product name"
                      aria-haspopup="listbox"
                      aria-expanded={isDropdownOpen}
                    />
                  </div>
                ) : line ? (
                  <div className="flex flex-col">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {onChangeProduct ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onChangeProduct();
                          }}
                          className="font-semibold text-left hover:underline hover:text-accent cursor-pointer"
                          title="Click to change this line's product"
                        >
                          {line.product.name}
                        </button>
                      ) : (
                        <span className="font-semibold">{line.product.name}</span>
                      )}

                      {/* Alt+E Edit button */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditProductBatch?.();
                        }}
                        className="inline-flex items-center gap-1 rounded border border-line bg-canvas hover:bg-surface px-1.5 py-0.5 text-xs font-medium text-ink-2 hover:text-accent transition-colors cursor-pointer"
                        title="Click or press Alt+E to edit product, batch, expiry & rate"
                      >
                        <span>Edit Alt+E</span>
                        <Pencil aria-hidden="true" className="h-3 w-3 text-ink-3" />
                      </button>

                      {/* Clear / Cancel item button if in draft state or freshly added */}
                      {(isDraft || isJustAdded) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isDraft) {
                              onClearDraft?.();
                            } else {
                              onRemoveLine?.();
                            }
                          }}
                          className="inline-flex items-center gap-0.5 rounded border border-line bg-canvas hover:bg-danger-bg hover:border-danger-line hover:text-danger px-1 py-0.5 text-xs text-ink-2 transition-colors cursor-pointer"
                          title="Remove item (Esc)"
                        >
                          <X className="h-3 w-3" />
                          <span className="text-xs font-mono opacity-80">Esc</span>
                        </button>
                      )}

                      {/* Schedule prescription badges */}
                      {(line.product.schedule_type === "H" ||
                        line.product.schedule_type === "H1" ||
                        line.product.schedule_type === "X") && (
                        <span
                          className={`rounded px-1.5 py-0.2 text-xs font-semibold border ${
                            doctorName.trim()
                              ? "bg-accent-soft text-accent border-accent"
                              : "bg-danger-bg text-danger border-danger-line"
                          }`}
                          title={
                            doctorName.trim()
                              ? `Prescription drug (Schedule ${line.product.schedule_type}) - Doctor recorded`
                              : `Schedule ${line.product.schedule_type}: Doctor details required by law!`
                          }
                        >
                          Rx Sch-{line.product.schedule_type}{!doctorName.trim() ? " · doctor needed" : ""}
                        </span>
                      )}
                    </div>

                    {/* Generic name / composition: exact same rendering in both states */}
                    {(line.product.generic_name || line.product.strength) && (
                      <div
                        className="text-xs font-normal text-ink-2 truncate max-w-[280px]"
                        title={`${line.product.generic_name || ""} ${line.product.strength || ""}`.trim()}
                      >
                        {[line.product.generic_name, line.product.strength].filter(Boolean).join(" • ")}
                      </div>
                    )}

                    {line.isNegativeStock && (
                      <div className="mt-0.5 flex items-center gap-1 text-xs font-medium text-warn">
                        <span className="inline-block w-1.5 h-1.5 rounded-full bg-warn" />
                        {(line.availableStockSnapshot ?? 0) <= 0
                          ? "Stock 0 (Selling beyond available)"
                          : `Short by ${line.shortageQty || Math.max(1, line.qty - (line.availableStockSnapshot ?? 0))}`}
                      </div>
                    )}
                  </div>
                ) : (
                  <span className="opacity-40">-</span>
                )}
              </td>
            );

          case "batch_no":
            return (
              <td key="batch_no" className="px-2 py-1.5 font-mono text-xs text-ink-2">
                {line ? (
                  <div className="flex items-center gap-1">
                    {onBatchNoCommit ? (
                      <>
                        <InlineCell
                          label="Batch number"
                          className="w-24 uppercase"
                          value={line.selectedBatch.batch_no}
                          onFocus={onSelectRow}
                          onCommit={(text) => onBatchNoCommit?.(text)}
                        />
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={(e) => {
                            e.stopPropagation();
                            (onChangeBatch ?? onEditProductBatch)?.();
                          }}
                          className="ui-focus rounded p-0.5 text-ink-3 hover:text-accent cursor-pointer"
                          title="Pick from this product's batches"
                          aria-label="Pick from this product's batches"
                        >
                          <Pencil aria-hidden="true" className="h-3 w-3" />
                        </button>
                      </>
                    ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        (onChangeBatch ?? onEditProductBatch)?.();
                      }}
                      className="ui-focus font-semibold flex items-center gap-1.5 hover:underline hover:text-accent cursor-pointer"
                      title="Click to change this line's batch"
                    >
                      <span>{line.selectedBatch.batch_no}</span>
                      <Pencil aria-hidden="true" className="h-3 w-3 text-ink-3" />
                    </button>
                    )}
                  </div>
                ) : (
                  <span className="opacity-40">-</span>
                )}
              </td>
            );

          case "expiry_date":
            return (
              <td key="expiry_date" className="px-2 py-1.5 font-mono text-xs text-ink-2">
                {line ? (
                  <div className="flex items-center gap-1">
                    {onExpiryCommit ? (
                      <>
                        <InlineCell
                          label="Expiry (MM/YY)"
                          className="w-16"
                          value={formatExpiryDisplay(line.selectedBatch.expiry_date)}
                          onFocus={onSelectRow}
                          onCommit={(text) => onExpiryCommit?.(text)}
                        />
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={(e) => {
                            e.stopPropagation();
                            (onChangeBatch ?? onEditProductBatch)?.();
                          }}
                          className="ui-focus rounded p-0.5 text-ink-3 hover:text-accent cursor-pointer"
                          title="Pick from this product's batches"
                          aria-label="Pick from this product's batches"
                        >
                          <Pencil aria-hidden="true" className="h-3 w-3" />
                        </button>
                      </>
                    ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        (onChangeBatch ?? onEditProductBatch)?.();
                      }}
                      className="ui-focus font-semibold flex items-center gap-1.5 hover:underline hover:text-accent cursor-pointer"
                      title="Click to change this line's batch"
                    >
                      <span>{formatExpiryDisplay(line.selectedBatch.expiry_date)}</span>
                      <Pencil aria-hidden="true" className="h-3 w-3 text-ink-3" />
                    </button>
                    )}
                  </div>
                ) : (
                  <span className="opacity-40">-</span>
                )}
              </td>
            );

          case "qty":
            // Three columns: Pack | Conv. (pieces per pack) | Loose.
            return line ? (
              <SmartQtyInput
                key="qty"
                asCells
                conversionCell={
                  onConversionCommit ? (
                  <InlineCell
                    label="Pieces per pack"
                    className="w-12 text-center"
                    inputMode="numeric"
                    value={String(unitsPerPack)}
                    onFocus={onSelectRow}
                    onCommit={(text) => {
                      const next = Number(text);
                      if (Number.isInteger(next) && next >= 1) onConversionCommit?.(next);
                    }}
                  />
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditConversion?.();
                      }}
                      className="ui-focus rounded px-2 py-0.5 font-medium tabular text-ink-2 hover:text-accent"
                      aria-label={`Conversion: ${unitsPerPack} per pack`}
                    >
                      {unitsPerPack}
                    </button>
                  )
                }
                inputId={isDraft ? "qty-input-draft" : `qty-input-${line.id}`}
                packs={line.qty}
                loose={line.loose_qty || 0}
                unitsPerPack={line.product.units_per_pack || 1}
                packName={line.product.unit_name || (line.product.units_per_pack > 1 ? "strip" : "pc")}
                looseName={line.product.sub_unit_name || (line.product.units_per_pack > 1 ? "tabl" : "pc")}
                allowLoose={line.product.allow_loose_sale ?? ((line.product.units_per_pack || 1) > 1)}
                autoFocusPackOnMount={isDraft}
                onFocusInput={onSelectRow}
                onEnter={isDraft ? onCommitDraft : onQtyEnter}
                onChange={(newPacks, newLoose) => onQtyChange?.(newPacks, newLoose)}
              />
            ) : (
              <React.Fragment key="qty">
                {["pack", "conv", "loose"].map((part) => (
                  <td key={part} className="px-1 py-1.5 text-center">
                    <span className="opacity-40">-</span>
                  </td>
                ))}
              </React.Fragment>
            );

          case "mrp":
            return (
              <td key="mrp" className="px-2 py-1.5 text-right font-mono text-ink-2">
                {line ? (
                  <div className="flex flex-col items-end">
                    <span className="inline-flex items-center">
                      {onMrpCommit ? (
                      <InlineCell
                        label="MRP"
                        className="w-20 text-right"
                        inputMode="decimal"
                        value={applicableMrp.toFixed(2)}
                        onFocus={onSelectRow}
                        onCommit={(text) => {
                          const next = Number(text);
                          if (!Number.isFinite(next) || next < 0) return;
                          // The batch keeps MRP per pack, also on a line billed loose.
                          onMrpCommit?.(isLoose && unitsPerPack > 1 ? Number((next * unitsPerPack).toFixed(2)) : next);
                        }}
                      />
                      ) : (
                        formatINR(applicableMrp)
                      )}
                      <span className="text-xs text-ink-2 ml-0.5 font-normal">/{unitLabel}</span>
                    </span>
                    {isRateAboveMrp && (
                      <span className="inline-block mt-0.5 rounded px-1 py-0.2 text-xs font-semibold bg-danger-bg text-danger border border-danger-line">
                        Below Rate
                      </span>
                    )}
                  </div>
                ) : (
                  <span className="opacity-40">-</span>
                )}
              </td>
            );

          case "rate":
            return (
              <td key="rate" className="px-2 py-1.5 text-right" onClick={(e) => e.stopPropagation()}>
                {line ? (
                  <div className="flex flex-col items-end">
                    <span className="inline-flex items-center">
                      <InlineCell
                        label="Selling rate"
                        className="w-20 text-right"
                        inputMode="decimal"
                        stepper
                        value={line.unit_price.toFixed(2)}
                        onFocus={onSelectRow}
                        onEnter={isDraft ? onCommitDraft : undefined}
                        onCommit={(text) => {
                          const next = Number(text);
                          if (Number.isFinite(next) && next >= 0) onRateChange?.(next, line.rate_basis);
                        }}
                      />
                      <span className="text-xs text-ink-2 ml-0.5 font-normal">/{unitLabel}</span>
                    </span>

                    {isRateAboveMrp && (
                      <span
                        className="inline-flex items-center gap-0.5 mt-0.5 rounded px-1 py-0.2 text-xs font-semibold bg-warn-bg text-warn border border-warn-line"
                        title={`Warning: Selling rate ₹${line.unit_price.toFixed(2)} is higher than MRP ₹${applicableMrp.toFixed(2)}`}
                      >
                        <AlertTriangle aria-hidden="true" className="h-3 w-3" /> Rate &gt; MRP
                      </span>
                    )}

                    {activeTradeBasis && (
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => onRateChange?.(sellingRate, "sel_rate")}
                        className="text-xs text-accent hover:underline mt-0.5 cursor-pointer font-medium"
                        title={`This line is billed at ${activeTradeBasis.toUpperCase()}, which excludes GST`}
                      >
                        billed on {activeTradeBasis.toUpperCase()} · revert
                      </button>
                    )}

                    {unitsPerPack > 1 && (
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => {
                          const nextBasis: PosRateBasis = line.rate_basis === "loose_rate" ? "sel_rate" : "loose_rate";
                          const newPrice = nextBasis === "loose_rate"
                            ? calculateDerivedLooseRate(line.product.sel_rate, unitsPerPack, line.product.loose_selling_rate)
                            : (line.selectedBatch.selling_rate || line.product.sel_rate);
                          onRateChange?.(newPrice, nextBasis);
                        }}
                        className="text-xs text-accent hover:underline mt-0.5 cursor-pointer font-medium"
                      >
                        {line.rate_basis === "loose_rate" ? "switch to pack rate" : "switch to unit rate"}
                      </button>
                    )}
                  </div>
                ) : (
                  <span className="opacity-40">-</span>
                )}
              </td>
            );

          case "ptr":
          case "pts":
          case "ptss": {
            const basis = col.id as TradeRateBasis;
            const tradeRate = Number(line?.product?.[basis] ?? 0);
            const isBilledOn = line?.rate_basis === basis;
            return (
              <td key={col.id} className="px-2 py-1.5 text-right font-mono" onClick={(e) => e.stopPropagation()}>
                {line && tradeRate > 0 ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() =>
                      onRateChange?.(
                        isBilledOn ? sellingRate : tradeRate,
                        isBilledOn ? "sel_rate" : basis
                      )
                    }
                    className={`rounded px-1.5 py-0.5 cursor-pointer transition-colors hover:bg-surface-hover ${
                      isBilledOn ? "text-accent font-semibold" : "text-ink-2"
                    }`}
                    title={
                      isBilledOn
                        ? `Billed on ${basis.toUpperCase()} — click to bill at the selling rate`
                        : `Bill this line at ${basis.toUpperCase()} ₹${tradeRate.toFixed(2)} (excludes GST)`
                    }
                  >
                    {formatINR(tradeRate)}
                  </button>
                ) : (
                  <span className="opacity-40">-</span>
                )}
              </td>
            );
          }

          case "discount":
            return (
              <td
                key="discount"
                className="px-2 py-1.5 text-center"
                onClick={(e) => {
                  if (line) {
                    e.stopPropagation();
                    onDiscountClick?.();
                  }
                }}
              >
                {line ? (
                  <button
                    type="button"
                    id={`disc-input-${line.id}`}
                    className={`group inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-mono font-semibold cursor-pointer transition-colors focus:outline-none focus:ring-2 focus:ring-warn ${
                      line.discount_percent > 0 || line.discount_amount > 0
                        ? "bg-warn-bg text-warn hover:opacity-90 border border-warn-line"
                        : "text-ink-2 hover:bg-canvas hover:text-ink"
                    }`}
                    title="Click or press Alt+I to edit item discount"
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onDiscountClick?.();
                      }
                    }}
                  >
                    <span>
                      {line.discount_percent > 0
                        ? `${line.discount_percent}%`
                        : line.discount_amount > 0
                        ? `₹${line.discount_amount.toFixed(2)}`
                        : "-"}
                    </span>
                  </button>
                ) : (
                  <span className="opacity-40">-</span>
                )}
              </td>
            );

          case "gst":
            return (
              <td key="gst" className="px-2 py-1.5 text-center font-mono text-ink-2">
                {line ? `${line.product.gst_percent}%` : <span className="opacity-40">-</span>}
              </td>
            );

          case "hsn":
            return (
              <td key="hsn" className="px-2 py-1.5 text-center font-mono text-xs text-ink-2">
                {line?.product?.hsn_sac_code || <span className="opacity-40">-</span>}
              </td>
            );

          case "free_qty":
            return (
              <td key="free_qty" className="px-2 py-1.5 text-center" onClick={(e) => e.stopPropagation()}>
                {line ? (
                  <SmartQtyInput
                    inputId={isDraft ? "free-qty-input-draft" : `free-qty-input-${line.id}`}
                    packs={line.free_qty || 0}
                    loose={line.free_loose_qty || 0}
                    unitsPerPack={line.product.units_per_pack || 1}
                    packName={line.product.unit_name || (line.product.units_per_pack > 1 ? "strip" : "pc")}
                    looseName={line.product.sub_unit_name || (line.product.units_per_pack > 1 ? "tabl" : "pc")}
                    allowLoose={line.product.allow_loose_sale ?? ((line.product.units_per_pack || 1) > 1)}
                    onFocusInput={onSelectRow}
                    onEnter={() => (document.activeElement as HTMLElement | null)?.blur()}
                    onChange={(newPacks, newLoose) => onFreeQtyChange?.(newPacks, newLoose)}
                  />
                ) : (
                  <span className="opacity-40">-</span>
                )}
              </td>
            );

          case "rack_shelf":
            return (
              <td key="rack_shelf" className="px-2 py-1.5 text-center text-ink-2">
                {line?.selectedBatch?.rack_location || line?.product?.rack_location || <span className="opacity-40">-</span>}
              </td>
            );

          case "current_stock":
            return (
              <td key="current_stock" className="px-2 py-1.5 text-right font-mono font-semibold text-ink">
                {line ? line.selectedBatch.stock_qty ?? line.product.current_stock ?? 0 : <span className="opacity-40">-</span>}
              </td>
            );

          case "total":
            return (
              <td key="total" className="px-2 py-1.5 text-right font-semibold font-mono text-ink">
                {line ? `₹ ${line.calculated.total_amount.toFixed(2)}` : <span className="opacity-40">-</span>}
              </td>
            );

          case "actions":
            return (
              <td key="actions" className="px-2 py-1.5 text-center">
                {isDraft ? (
                  line ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onCommitDraft?.();
                      }}
                      className="rounded p-1 text-ok hover:bg-ok-bg hover:text-ok cursor-pointer transition-colors"
                      title="Add to bill (Enter)"
                    >
                      <Check className="h-4 w-4" />
                    </button>
                  ) : null
                ) : (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveLine?.();
                    }}
                    className="rounded p-1 text-ink-2 hover:bg-danger-bg hover:text-danger cursor-pointer transition-colors"
                    title="Delete line (Delete)"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </td>
            );

          default:
            return null;
        }
      })}
    </tr>
  );
};
