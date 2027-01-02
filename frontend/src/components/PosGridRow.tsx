import React from "react";
import { formatINR } from "./ui/format";
import { Trash2, X, Check, Pencil, ArrowLeftRight } from "lucide-react";
import { SmartQtyInput } from "./SmartQtyInput";
import { InlineCell } from "./InlineCell";
import { RowWarnings } from "./RowWarnings";
import { formatExpiryDisplay, calculateDerivedLooseRate } from "../lib/billing/unitConversion";
import { lineGst, PosCartLine } from "../lib/billing/posCartService";
import { GstSelect } from "./ui/GstSelect";
import { isLooseOnly } from "../lib/billing/quantityPrefix";
import { resolveBatchUnitsPerPack } from "../lib/masters/productsStore";
import type { ColumnSetting } from "../lib/settings/companySettingsService";
import type { RateBasis } from "../lib/tax-engine/taxEngine";
import { formatStock } from "../lib/units/formatStock";

export type PosRateBasis = "sel_rate" | "mrp" | "ptr" | "pts" | "ptss" | "loose_rate";

const TRADE_RATES = ["ptr", "pts", "ptss"] as const;
type TradeRateBasis = (typeof TRADE_RATES)[number];

const isTradeRateBasis = (basis: PosRateBasis): basis is TradeRateBasis =>
  (TRADE_RATES as readonly string[]).includes(basis);

export interface PosGridRowProps {
  idx: number;
  line: PosCartLine | null;
  isDraft?: boolean;
  /** One Qty column in place of Pack, Conv. and Loose: the store bills in loose units. */
  singleQty?: boolean;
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
  /** Bills this line at another GST rate. */
  onGstChange?: (rate: number) => void;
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
  singleQty = false,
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
  onGstChange,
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
  // A loose-only line shows one box counting loose units, whatever it holds as packs.
  const looseOnly = line ? isLooseOnly(line.product) : false;
  const lineUpp = line ? resolveBatchUnitsPerPack(line.product, line.selectedBatch) : 1;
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

  // A loose-only line quotes rate and MRP per loose unit. The line itself keeps the pack
  // price, so its total is worked out exactly as before.
  const perUnit = looseOnly && !isLoose ? lineUpp : 1;
  const shownRate = (line?.unit_price ?? 0) / perUnit;
  const shownMrp = applicableMrp / perUnit;
  const priceUnit = looseOnly ? line?.product?.sub_unit_name || "tabl" : unitLabel;

  // Everything worth warning about on this line, shown behind the icon after the name.
  const needsDoctor = Boolean(line && ["H", "H1", "X"].includes(line.product.schedule_type || "") && !doctorName.trim());
  const warnings: string[] = [];
  if (line) {
    if (needsDoctor) warnings.push(`Schedule ${line.product.schedule_type}: doctor details required by law.`);
    if (line.isNegativeStock) {
      warnings.push(
        (line.availableStockSnapshot ?? 0) <= 0
          ? "Stock 0 (Selling beyond available)"
          : `Short by ${line.shortageQty || Math.max(1, line.qty - (line.availableStockSnapshot ?? 0))}`
      );
    }
    if (isRateAboveMrp) {
      warnings.push(`Selling rate ₹${(line.unit_price / (looseOnly && !isLoose ? lineUpp : 1)).toFixed(2)} is higher than MRP ₹${(applicableMrp / (looseOnly && !isLoose ? lineUpp : 1)).toFixed(2)}.`);
    }
  }

  // Row styling
  // Rows divide with a hairline; the selected row gets the accent tint and a 3px bar on its first cell.
  let rowClass = "cursor-pointer text-ink transition-colors duration-100 ";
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
              <td key="idx" className="px-2 py-0.5 text-center text-ink-2 font-mono text-xs">
                {isDraft ? (
                  <span className="text-accent font-semibold text-xs select-none">+</span>
                ) : (
                  idx + 1
                )}
              </td>
            );

          case "product_name":
            return (
              <td key="product_name" className="px-2 py-0.5 font-semibold text-ink">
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
                      placeholder="Scan or type product (3*name)"
                      className="w-full rounded border border-line bg-surface px-2.5 py-0.5 text-xs text-ink placeholder-ink-2 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent transition-colors font-normal"
                      aria-label="Scan barcode or type product name"
                      aria-haspopup="listbox"
                      aria-expanded={isDropdownOpen}
                    />
                  </div>
                ) : line ? (
                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                      {onChangeProduct ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onChangeProduct();
                          }}
                          className="max-w-[260px] truncate font-semibold text-left hover:underline hover:text-accent cursor-pointer"
                          title={`${line.product.name} — click to change this line's product`}
                        >
                          {line.product.name}
                        </button>
                      ) : (
                        <span className="max-w-[260px] truncate font-semibold" title={line.product.name}>{line.product.name}</span>
                      )}

                      <RowWarnings messages={warnings} severe={needsDoctor || isRateAboveMrp} />

                      {/* Alt+E Edit button */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditProductBatch?.();
                        }}
                        className="ui-focus rounded p-0.5 text-ink-3 hover:text-accent cursor-pointer"
                        title="Click or press Alt+E to edit product, batch, expiry & rate"
                        aria-label="Edit Alt+E"
                      >
                        <Pencil aria-hidden="true" className="h-3 w-3" />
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
                          aria-label="Remove item (Esc)"
                        >
                          <X aria-hidden="true" className="h-3 w-3" />
                        </button>
                      )}

                  </div>
                ) : (
                  <span className="opacity-40">-</span>
                )}
              </td>
            );

          case "batch_no":
            return (
              <td key="batch_no" className="px-2 py-0.5 font-mono text-xs text-ink-2">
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
                      data-enter-cell=""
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
              <td key="expiry_date" className="px-2 py-0.5 font-mono text-xs text-ink-2">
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
                      data-enter-cell=""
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
            // Three columns: Pack | Conv. (pieces per pack) | Loose. A store billing in
            // loose units has the one Qty column instead.
            if (!line) {
              return (
                <React.Fragment key="qty">
                  {(singleQty ? ["qty"] : ["pack", "conv", "loose"]).map((part) => (
                    <td key={part} className="px-1 py-0.5 text-center">
                      <span className="opacity-40">-</span>
                    </td>
                  ))}
                </React.Fragment>
              );
            }
            {
              const control = (
              <SmartQtyInput
                key="qty"
                asCells={!singleQty}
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
                      data-enter-cell=""
                      aria-label={`Conversion: ${unitsPerPack} per pack`}
                    >
                      {unitsPerPack}
                    </button>
                  )
                }
                inputId={isDraft ? "qty-input-draft" : `qty-input-${line.id}`}
                looseOnly={looseOnly}
                packs={looseOnly ? line.qty * lineUpp + (line.loose_qty || 0) : line.qty}
                loose={looseOnly ? 0 : line.loose_qty || 0}
                unitsPerPack={looseOnly ? 1 : line.product.units_per_pack || 1}
                packName={
                  looseOnly
                    ? line.product.sub_unit_name || "tabl"
                    : line.product.unit_name || (line.product.units_per_pack > 1 ? "strip" : "pc")
                }
                looseName={line.product.sub_unit_name || (line.product.units_per_pack > 1 ? "tabl" : "pc")}
                allowLoose={!looseOnly && (line.product.allow_loose_sale ?? ((line.product.units_per_pack || 1) > 1))}
                autoFocusPackOnMount={isDraft}
                onFocusInput={onSelectRow}
                onEnter={isDraft ? onCommitDraft : onQtyEnter}
                onChange={(newPacks, newLoose) =>
                  looseOnly ? onQtyChange?.(0, newPacks) : onQtyChange?.(newPacks, newLoose)
                }
              />
              );
              if (!singleQty) return control;
              return (
                <td key="qty" className="px-1 py-0 text-center" onClick={(e) => e.stopPropagation()}>
                  {control}
                </td>
              );
            }

          case "mrp":
            return (
              <td key="mrp" className="px-2 py-0.5 text-right font-mono text-ink-2">
                {line ? (
                  <div className="flex items-center justify-end">
                    <span className="inline-flex items-center">
                      {onMrpCommit ? (
                      <InlineCell
                        label="MRP"
                        className="w-20 text-right"
                        inputMode="decimal"
                        value={shownMrp.toFixed(2)}
                        onFocus={onSelectRow}
                        onCommit={(text) => {
                          const next = Number(text);
                          if (!Number.isFinite(next) || next < 0) return;
                          // The batch keeps MRP per pack, also on a line billed loose.
                          const packs = isLoose && unitsPerPack > 1 ? unitsPerPack : perUnit;
                          onMrpCommit?.(packs > 1 ? Number((next * packs).toFixed(2)) : next);
                        }}
                      />
                      ) : (
                        formatINR(shownMrp)
                      )}
                      <span className="text-xs text-ink-2 ml-0.5 font-normal">/{priceUnit}</span>
                    </span>
                  </div>
                ) : (
                  <span className="opacity-40">-</span>
                )}
              </td>
            );

          case "rate":
            return (
              <td key="rate" className="px-2 py-0.5 text-right" onClick={(e) => e.stopPropagation()}>
                {line ? (
                  <div className="flex items-center justify-end gap-2 whitespace-nowrap">
                    <span className="inline-flex items-center">
                      <InlineCell
                        label="Selling rate"
                        className="w-20 text-right"
                        inputMode="decimal"
                        stepper
                        value={shownRate.toFixed(2)}
                        onFocus={onSelectRow}
                        onEnter={isDraft ? onCommitDraft : undefined}
                        onCommit={(text) => {
                          const next = Number(text);
                          if (!Number.isFinite(next) || next < 0) return;
                          onRateChange?.(perUnit > 1 ? Number((next * perUnit).toFixed(2)) : next, line.rate_basis);
                        }}
                      />
                      {unitsPerPack > 1 && !looseOnly ? (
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
                        className="ui-focus ml-0.5 inline-flex items-center gap-0.5 rounded text-xs text-accent hover:underline cursor-pointer"
                        title={line.rate_basis === "loose_rate" ? "switch to pack rate" : "switch to unit rate"}
                        aria-label={line.rate_basis === "loose_rate" ? "switch to pack rate" : "switch to unit rate"}
                      >
                        /{unitLabel}
                        <ArrowLeftRight aria-hidden="true" className="h-3 w-3" />
                      </button>
                      ) : (
                        <span className="text-xs text-ink-2 ml-0.5 font-normal">/{priceUnit}</span>
                      )}
                    </span>

                    {activeTradeBasis && (
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => onRateChange?.(sellingRate, "sel_rate")}
                        className="text-xs text-accent hover:underline cursor-pointer font-medium"
                        title={`This line is billed at ${activeTradeBasis.toUpperCase()}, which excludes GST`}
                      >
                        billed on {activeTradeBasis.toUpperCase()} · revert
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
              <td key={col.id} className="px-2 py-0.5 text-right font-mono" onClick={(e) => e.stopPropagation()}>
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
                className="px-2 py-0.5 text-center"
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
                    data-enter-cell=""
                    className={`group inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-mono font-semibold cursor-pointer transition-colors focus:outline-none focus:ring-2 focus:ring-warn ${
                      line.discount_percent > 0 || line.discount_amount > 0
                        ? "bg-warn-bg text-warn hover:opacity-90 border border-warn-line"
                        : "text-ink-2 hover:bg-canvas hover:text-ink"
                    }`}
                    title="Click, Space or Alt+I to edit item discount"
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
              <td key="gst" className="px-2 py-0.5 text-center font-mono text-ink-2">
                {line && onGstChange ? (
                  <GstSelect
                    data-enter-cell=""
                    aria-label={`GST % for ${line.product.name}`}
                    value={lineGst(line)}
                    onChange={onGstChange}
                    onClick={(e) => e.stopPropagation()}
                    className="rounded border border-line bg-surface px-1 py-0.5 font-mono text-xs text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent"
                  />
                ) : line ? (
                  `${lineGst(line)}%`
                ) : (
                  <span className="opacity-40">-</span>
                )}
              </td>
            );

          case "hsn":
            return (
              <td key="hsn" className="px-2 py-0.5 text-center font-mono text-xs text-ink-2">
                {line?.product?.hsn_sac_code || <span className="opacity-40">-</span>}
              </td>
            );

          case "free_qty":
            return (
              <td key="free_qty" className="px-2 py-0.5 text-center" onClick={(e) => e.stopPropagation()}>
                {line ? (
                  <SmartQtyInput
                    inputId={isDraft ? "free-qty-input-draft" : `free-qty-input-${line.id}`}
                    looseOnly={looseOnly}
                    packs={looseOnly ? (line.free_qty || 0) * lineUpp + (line.free_loose_qty || 0) : line.free_qty || 0}
                    loose={looseOnly ? 0 : line.free_loose_qty || 0}
                    unitsPerPack={looseOnly ? 1 : line.product.units_per_pack || 1}
                    packName={
                      looseOnly
                        ? line.product.sub_unit_name || "tabl"
                        : line.product.unit_name || (line.product.units_per_pack > 1 ? "strip" : "pc")
                    }
                    looseName={line.product.sub_unit_name || (line.product.units_per_pack > 1 ? "tabl" : "pc")}
                    allowLoose={!looseOnly && (line.product.allow_loose_sale ?? ((line.product.units_per_pack || 1) > 1))}
                    onFocusInput={onSelectRow}
                    onEnter={() => (document.activeElement as HTMLElement | null)?.blur()}
                    onChange={(newPacks, newLoose) =>
                      looseOnly ? onFreeQtyChange?.(0, newPacks) : onFreeQtyChange?.(newPacks, newLoose)
                    }
                  />
                ) : (
                  <span className="opacity-40">-</span>
                )}
              </td>
            );

          case "rack_shelf":
            return (
              <td key="rack_shelf" className="px-2 py-0.5 text-center text-ink-2">
                {line?.selectedBatch?.rack_location || line?.product?.rack_location || <span className="opacity-40">-</span>}
              </td>
            );

          case "current_stock":
            return (
              <td key="current_stock" className="px-2 py-0.5 text-right font-mono font-semibold text-ink">
                {line ? formatStock(
                  line.selectedBatch.stock_qty ?? line.product.current_stock,
                  looseOnly ? 1 : line.selectedBatch.units_per_pack || line.product.units_per_pack
                ) : <span className="opacity-40">-</span>}
              </td>
            );

          case "total":
            return (
              <td key="total" className="px-2 py-0.5 text-right font-semibold font-mono text-ink whitespace-nowrap">
                {line ? `₹ ${line.calculated.total_amount.toFixed(2)}` : <span className="opacity-40">-</span>}
              </td>
            );

          case "actions":
            return (
              <td key="actions" className="px-2 py-0.5 text-center">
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
