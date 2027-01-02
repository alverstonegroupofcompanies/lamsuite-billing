import React, { useState, useRef, useEffect } from "react";
import { formatINR } from "../ui/format";
import { Trash2, AlertTriangle, AlertCircle, ArrowUpRight, Check } from "lucide-react";
import { companySettingsService, type ColumnSetting } from "../../lib/settings/companySettingsService";
import type { PurchaseLineItemInput } from "../../lib/purchases/purchaseService";
import { parseExpiryInput, calculateLineMargin, isValidHsn, suggestGstForHsn } from "../../lib/purchases/purchaseEntryUtils";
import { purchaseService } from "../../lib/purchases/purchaseService";
import { BatchCombobox } from "../BatchCombobox";
import { SmartQtyInput } from "../SmartQtyInput";
import type { ProductBatch } from "../../lib/masters/productsStore";
import { GstSelect } from "../ui/GstSelect";
import { DEFAULT_GST } from "../../lib/gstSlabs";

export interface PurchaseGridRowProps {
  idx: number;
  line: PurchaseLineItemInput | null;
  isDraft?: boolean;
  isJustAdded?: boolean;
  isSelected?: boolean;
  selectedCellCol?: string;
  isEditingCell?: boolean;
  visibleCols: ColumnSetting[];
  isInterstate?: boolean;
  batchRequired?: boolean;
  lastPurchaseDetails?: { rate: number; purchase_number?: string } | null;

  // Draft product search input
  searchQuery?: string;
  onSearchChange?: (val: string) => void;
  onSearchFocus?: () => void;
  onSearchBlur?: (e: React.FocusEvent) => void;
  onSearchKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  isDropdownOpen?: boolean;

  // Navigation and Field edits
  onFieldChange?: (field: keyof PurchaseLineItemInput, value: any) => void;
  onSelectRow?: () => void;
  onCellClick?: (colId: string) => void;
  onCellDoubleClick?: (colId: string) => void;
  onCellEditSave?: (step?: 1 | -1) => void;
  /** Enter is passing through: a picker must not open and pick for itself. */
  walkedIntoCell?: boolean;
  onCellEditCancel?: () => void;
  onCommitDraft?: () => void;
  onClearDraft?: () => void;
  onRemoveLine?: () => void;
  onEditConversion?: () => void;
  onEditBatch?: () => void;
  onOpenBatchModal?: (batchNo?: string) => void;
}

function entryFieldsOf(row: Element | null): HTMLElement[] {
  if (!row) return [];
  return Array.from(
    row.querySelectorAll<HTMLElement>('input, select, textarea, [role="combobox"]')
  ).filter(
    (el) =>
      el.getAttribute("tabindex") !== "-1" &&
      !(el as HTMLInputElement).disabled &&
      (el as HTMLInputElement).type !== "hidden" &&
      !el.closest('[data-entry-skip="true"]')
  );
}

function focusEntryField(el: HTMLElement) {
  el.focus();
  if (el instanceof HTMLInputElement && el.type !== "checkbox") el.select();
}

/**
 * After a popup closes, carry on along the entry row from the field it belongs to, in column
 * order. With that column switched off, start at the row's first field.
 */
export function focusEntryFieldAfter(anchorId: string) {
  const anchor = document.getElementById(anchorId);
  const row = anchor?.closest("tr") ?? document.querySelector("tfoot tr");
  const fields = entryFieldsOf(row);
  const next = fields[anchor ? fields.indexOf(anchor) + 1 : 0] ?? anchor;
  if (next) focusEntryField(next);
}

export const PurchaseGridRow: React.FC<PurchaseGridRowProps> = ({
  idx,
  line,
  isDraft = false,
  isJustAdded = false,
  isSelected = false,
  selectedCellCol = "qty",
  isEditingCell = false,
  visibleCols,
  isInterstate = false,
  batchRequired = true,
  lastPurchaseDetails,
  searchQuery = "",
  onSearchChange,
  onSearchFocus,
  onSearchBlur,
  onSearchKeyDown,
  searchInputRef,
  isDropdownOpen = false,
  onFieldChange,
  onSelectRow,
  onCellClick,
  onCellDoubleClick,
  onCellEditSave,
  walkedIntoCell,
  onCellEditCancel,
  onCommitDraft,
  onClearDraft,
  onRemoveLine,
  onEditConversion,
  onEditBatch,
  onOpenBatchModal,
}) => {
  // Input refs for keyboard loop across the entry row
  const expiryInputRef = useRef<HTMLInputElement>(null);
  const mfgInputRef = useRef<HTMLInputElement>(null);
  const mrpInputRef = useRef<HTMLInputElement>(null);
  const rateInputRef = useRef<HTMLInputElement>(null);
  const discInputRef = useRef<HTMLInputElement>(null);
  const gstInputRef = useRef<HTMLSelectElement>(null);
  const hsnInputRef = useRef<HTMLInputElement>(null);
  const sellRateInputRef = useRef<HTMLInputElement>(null);

  const hasColumn = (id: string) => visibleCols.some((c) => c.id === id);

  // The entry row's keyboard loop walks whatever fields the operator has switched on, in the order
  // the columns are laid out. A hidden column is simply not in the row, so Enter never stops on it,
  // and Enter on the last field adds the line to the bill.
  const rowRef = useRef<HTMLTableRowElement>(null);
  const entryFields = (): HTMLElement[] => entryFieldsOf(rowRef.current);
  const focusNextEntryField = (from: Element | null = document.activeElement) => {
    const fields = entryFields();
    const at = from ? fields.findIndex((f) => f === from || f.contains(from)) : -1;
    if (at < 0) {
      // Not from a field of this row (a popup's own input): never add the line on a stray Enter.
      if (fields[0]) focusEntryField(fields[0]);
      return;
    }
    const next = fields[at + 1];
    if (next) {
      focusEntryField(next);
    } else {
      onCommitDraft?.();
    }
  };

  // A product picked into the entry row starts the loop at its first switched-on field.
  useEffect(() => {
    if (!isDraft || !line?.product_id) return;
    const timer = setTimeout(() => {
      const row = rowRef.current;
      if (!row || row.contains(document.activeElement)) return;
      const first = entryFields()[0];
      if (first) focusEntryField(first);
    }, 60);
    return () => clearTimeout(timer);
  }, [isDraft, line?.product_id]);

  // Compute live calculations
  const calc = line ? purchaseService.calculateLineTotals(line, isInterstate) : null;
  const marginInfo = line
    ? calculateLineMargin(
        line.purchase_rate,
        line.selling_rate || 0,
        (line.gst_percent || 0) + (line.cess_percent || 0),
        companySettingsService.getSettings().tax_mode !== "exclusive"
      )
    : { marginPercent: 0, isNegative: false };

  // Last purchase rate surge alert
  const lastRate = lastPurchaseDetails?.rate;
  const isSurge = Boolean(
    line &&
    lastRate &&
    lastRate > 0 &&
    line.purchase_rate > lastRate * 1.15
  );
  const surgePercent = lastRate && line ? Math.round(((line.purchase_rate - lastRate) / lastRate) * 100) : 0;

  // Expiry validation status
  const expiryStatus = line?.expiry_date ? parseExpiryInput(line.expiry_date) : null;

  // Track the picked master batch so the combobox can show its identity.
  const [selectedBatchId, setSelectedBatchId] = useState("");

  useEffect(() => {
    setSelectedBatchId("");
  }, [line?.product_id]);

  const applyBatchSelection = (batchId: string, batch?: ProductBatch) => {
    if (!batch) return;
    setSelectedBatchId(batch.id || batchId);
    onFieldChange?.("batch_no", batch.batch_no || "");
    if (batch.expiry_date) {
      onFieldChange?.("expiry_date", String(batch.expiry_date).slice(0, 10));
    }
    if (batch.mfg_date) {
      onFieldChange?.("mfg_date", String(batch.mfg_date).slice(0, 10));
    }
    if (batch.mrp) onFieldChange?.("mrp", batch.mrp);
    if (batch.purchase_rate) onFieldChange?.("purchase_rate", batch.purchase_rate);
    if (batch.selling_rate) onFieldChange?.("selling_rate", batch.selling_rate);
    // A batch saying 1 is one that never had a pack size of its own, or had it lost: it must not
    // turn ten strips into ten tablets. A real different pack is set from the unit cell.
    if (batch.units_per_pack && batch.units_per_pack > 1) {
      onFieldChange?.("units_per_pack", batch.units_per_pack);
    }
  };

  // Row styling
  // Same row states as the POS grid: hairline rows, accent tint + 3px bar when selected.
  let rowClass = "text-ink [&>td]:border-b [&>td]:border-line-soft transition-colors duration-100 ";
  if (isDraft) {
    rowClass += "bg-surface ";
    if (isSelected) {
      rowClass += "ring-2 ring-inset ring-accent ";
    }
  } else if (isSelected) {
    rowClass += "bg-accent-soft [&>td:first-child]:shadow-[inset_3px_0_0_var(--accent)] ";
  } else if (marginInfo.isNegative || expiryStatus?.isExpired) {
    rowClass += "bg-danger-bg [&>td:first-child]:shadow-[inset_3px_0_0_var(--danger)] ";
  } else if (isSurge || expiryStatus?.isNearExpiry) {
    rowClass += "bg-warn-bg [&>td:first-child]:shadow-[inset_3px_0_0_var(--warn)] ";
  } else {
    rowClass += "hover:bg-surface-hover ";
  }

  const getCellHighlight = (colId: string, baseClass = "") => {
    const isCellActive = !isDraft && isSelected && selectedCellCol === colId;
    let cls = baseClass;
    if (isCellActive) {
      cls += " ring-2 ring-inset ring-accent bg-accent-soft font-semibold rounded shadow-2xs";
    }
    return cls;
  };

  const handleCellKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      onCellEditSave?.(e.shiftKey ? -1 : 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCellEditCancel?.();
    }
  };

  const renderCellContent = (colId: string) => {
    const isCellActive = !isDraft && isSelected && selectedCellCol === colId;
    const isCellEditing = isCellActive && isEditingCell;

    switch (colId) {
      case "idx":
        return (
          <td
            key="idx"
            className="px-2.5 py-2 text-center font-mono text-xs text-ink-2 select-none"
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("product_name");
            }}
          >
            {isDraft ? (
              <span className="text-sm font-semibold text-accent">
                +
              </span>
            ) : (
              idx + 1
            )}
          </td>
        );

      case "product_name":
        return (
          <td
            key="product_name"
            className={getCellHighlight("product_name", "px-3 py-1.5")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("product_name");
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.("product_name");
            }}
          >
            {isDraft && (!line || !line.product_name) ? (
              <div className="min-w-[19rem]">
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => onSearchChange?.(e.target.value)}
                  onFocus={onSearchFocus}
                  onBlur={onSearchBlur}
                  onKeyDown={onSearchKeyDown}
                  aria-haspopup="listbox"
                  placeholder="Scan barcode or type product name [F1]"
                  className="w-full text-sm text-ink placeholder-ink-3 focus:outline-none"
                />
              </div>
            ) : line ? (
              <div className="min-w-[15rem]">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-semibold text-xs text-ink">{line.product_name}</span>
                  {(line.units_per_pack || 1) > 1 && (
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditConversion?.();
                      }}
                      className="rounded bg-accent-soft px-1.5 py-0.2 text-xs font-semibold text-accent hover:underline cursor-pointer"
                      title="Click or press F4 to edit pack size"
                    >
                      Pack of {line.units_per_pack}
                    </button>
                  )}
                  {isSurge && (
                    <span
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 text-xs font-semibold bg-warn-bg text-warn border border-warn-line"
                      title={`Warning: Rate ₹${line.purchase_rate} is +${surgePercent}% above last purchase ₹${lastRate}`}
                    >
                      <ArrowUpRight className="h-3 w-3" />
                      +{surgePercent}% vs last
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-xs text-ink-2 font-mono mt-0.5">
                  {lastRate ? (
                    <span className="text-accent font-medium">Last: {formatINR(lastRate)}</span>
                  ) : null}
                  {line.hsn_code ? <span>HSN: {line.hsn_code}</span> : null}
                </div>
              </div>
            ) : (
              <span className="text-ink-2 opacity-50">—</span>
            )}
          </td>
        );

      case "unit":
        return (
          <td
            key="unit"
            className={getCellHighlight("unit", "px-2 py-1")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("unit");
            }}
          >
            {line ? (
              isDraft ? (
                <div className="flex items-center gap-1">
                  <input
                    id={`purchase-unit-${idx}`}
                    type="text"
                    value={line.unit_name || ""}
                    onChange={(e) => onFieldChange?.("unit_name", e.target.value.toUpperCase())}
                    placeholder="STRIP"
                    className="w-14 rounded border border-line bg-surface px-1.5 py-1 text-xs font-semibold uppercase text-ink focus:border-accent focus:outline-none"
                    title="Pack unit (e.g. STRIP, BOX, PC)"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={(e) => {
                      e.stopPropagation();
                      onEditConversion?.();
                    }}
                    className="rounded bg-accent-soft px-1 py-0.5 text-xs font-mono font-semibold text-accent hover:underline"
                    title="Edit batch pack size (F4)"
                  >
                    1×{line.units_per_pack || 1}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={(e) => {
                    e.stopPropagation();
                    onEditConversion?.();
                  }}
                  className="inline-flex items-center gap-1 text-left text-xs font-semibold text-ink hover:text-accent"
                  title="Click or press F4 to edit batch pack size"
                >
                  <span>{line.unit_name || "STRIP"}</span>
                  <span className="rounded bg-accent-soft px-1 py-0.2 text-xs font-mono text-accent">
                    1×{line.units_per_pack || 1}
                  </span>
                </button>
              )
            ) : (
              <span className="text-ink-2 opacity-50">—</span>
            )}
          </td>
        );

      case "brand_mfr":
        return (
          <td
            key="brand_mfr"
            className={getCellHighlight("brand_mfr", "px-2 py-1")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("brand_mfr");
            }}
          >
            {line ? (
              isDraft ? (
                <input
                  type="text"
                  value={line.manufacturer_name || line.brand_name || ""}
                  onChange={(e) => onFieldChange?.("manufacturer_name", e.target.value)}
                  placeholder="Mfr / Brand"
                  className="w-28 rounded border border-line bg-surface px-1.5 py-1 text-xs text-ink focus:border-accent focus:outline-none"
                  title="Manufacturer / Brand"
                />
              ) : (
                <div className="text-xs leading-tight truncate max-w-[125px]" title={[line.manufacturer_name, line.brand_name].filter(Boolean).join(" / ")}>
                  <div className="font-medium text-ink truncate">
                    {line.manufacturer_name || line.brand_name || "—"}
                  </div>
                  {line.manufacturer_name && line.brand_name && (
                    <div className="text-xs text-ink-2 truncate">
                      {line.brand_name}
                    </div>
                  )}
                </div>
              )
            ) : (
              <span className="text-ink-2 opacity-50">—</span>
            )}
          </td>
        );

      case "batch_no":
        return (
          <td
            key="batch_no"
            className={getCellHighlight("batch_no", "px-2 py-1")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("batch_no");
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.("batch_no");
            }}
          >
            {isDraft && line ? (
              <BatchCombobox
                id={`purchase-batch-${idx}`}
                value={selectedBatchId}
                productId={line.product_id}
                allowCustomValue
                customValue={line.batch_no || ""}
                onCustomValueChange={(text) => {
                  setSelectedBatchId("");
                  onFieldChange?.("batch_no", text.toUpperCase());
                }}
                onChange={applyBatchSelection}
                onEnter={() => {
                  if (line.batch_no?.trim() && !selectedBatchId && onOpenBatchModal) {
                    onOpenBatchModal(line.batch_no.trim().toUpperCase());
                    return;
                  }
                  // The picker's search box sits in a popup outside the row, so step on from the cell.
                  focusNextEntryField(document.getElementById(`purchase-batch-${idx}`));
                }}
                required={batchRequired}
                placeholder={batchRequired ? "Batch..." : "Batch (optional)"}
                className="min-w-[130px]"
              />
            ) : isCellEditing && line ? (
              <div
                onKeyDownCapture={(ev) => {
                  if (ev.key !== "Enter" || !ev.shiftKey) return;
                  ev.preventDefault();
                  ev.stopPropagation();
                  onCellEditSave?.(-1);
                }}
              >
                <BatchCombobox
                  id={`purchase-batch-edit-${idx}`}
                  value={selectedBatchId}
                  productId={line.product_id}
                  allowCustomValue
                  customValue={line.batch_no || ""}
                  onCustomValueChange={(text) => onFieldChange?.("batch_no", text.toUpperCase())}
                  onChange={applyBatchSelection}
                  onEnter={() => onCellEditSave?.()}
                  autoFocus
                  autoOpen={!walkedIntoCell}
                  required={batchRequired}
                  placeholder={batchRequired ? "Batch..." : "Batch (optional)"}
                  className="min-w-[130px]"
                />
              </div>
            ) : line ? (
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenBatchModal?.(line.batch_no);
                }}
                className="font-mono text-xs font-semibold text-ink hover:text-accent hover:underline"
                title="Click or press Alt+N to edit batch details"
              >
                {line.batch_no || "—"}
              </button>
            ) : (
              <span className="text-ink-2 opacity-50">—</span>
            )}
          </td>
        );

      case "mfg_date":
        return (
          <td
            key="mfg_date"
            className={getCellHighlight("mfg_date", "px-2 py-1")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("mfg_date");
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.("mfg_date");
            }}
          >
            {isDraft && line ? (
              <input
                ref={mfgInputRef}
                type="date"
                value={line.mfg_date || ""}
                onChange={(e) => onFieldChange?.("mfg_date", e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    focusNextEntryField(e.currentTarget);
                  }
                }}
                max={line.expiry_date || undefined}
                className="w-full font-mono text-xs rounded border border-line bg-surface px-1 py-1 text-ink focus:border-accent focus:outline-none"
                title="Manufacturing date (must be before expiry)"
              />
            ) : isCellEditing && line ? (
              <input
                type="date"
                autoFocus
                value={line.mfg_date || ""}
                onChange={(e) => onFieldChange?.("mfg_date", e.target.value)}
                onKeyDown={handleCellKeyDown}
                max={line.expiry_date || undefined}
                className="w-full font-mono text-xs rounded border border-accent bg-surface px-1 py-0.5 text-ink focus:outline-none shadow-2xs"
              />
            ) : (
              <span className="font-mono text-xs text-ink-2">
                {line?.mfg_date || "—"}
              </span>
            )}
          </td>
        );

      case "expiry_date":
        return (
          <td
            key="expiry_date"
            className={getCellHighlight("expiry_date", "px-2 py-1")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("expiry_date");
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.("expiry_date");
            }}
          >
            {isDraft && line ? (
              <div className="relative">
                <input
                  ref={expiryInputRef}
                  type="text"
                  value={line.expiry_date}
                  onChange={(e) => onFieldChange?.("expiry_date", e.target.value)}
                  onBlur={() => {
                    if (line.expiry_date) {
                      const res = parseExpiryInput(line.expiry_date);
                      if (res.isValid) {
                        onFieldChange?.("expiry_date", res.isoDate);
                      }
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      const res = parseExpiryInput(line.expiry_date);
                      if (res.isValid) {
                        onFieldChange?.("expiry_date", res.isoDate);
                      }
                      focusNextEntryField(e.currentTarget);
                    }
                  }}
                  placeholder="MM/YY"
                  className={`w-full min-w-[96px] font-mono text-xs rounded border bg-surface px-2 py-1 text-ink focus:outline-none ${
                    expiryStatus?.isExpired
                      ? "border-danger-line text-danger ring-1 ring-danger-line"
                      : "border-line focus:border-accent"
                  }`}
                />
                {expiryStatus?.isExpired && (
                  <span className="absolute -bottom-3.5 left-0 text-xs font-semibold text-danger">
                    Expired!
                  </span>
                )}
                {expiryStatus?.isNearExpiry && (
                  <span className="absolute -bottom-3.5 left-0 text-xs font-semibold text-warn">
                    Near Exp
                  </span>
                )}
              </div>
            ) : isCellEditing && line ? (
              <input
                type="text"
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                value={line.expiry_date || ""}
                onChange={(e) => onFieldChange?.("expiry_date", e.target.value)}
                onBlur={() => {
                  if (line.expiry_date) {
                    const res = parseExpiryInput(line.expiry_date);
                    if (res.isValid) onFieldChange?.("expiry_date", res.isoDate);
                  }
                }}
                onKeyDown={handleCellKeyDown}
                placeholder="MM/YY"
                className="w-full font-mono text-xs rounded border border-accent bg-surface px-1.5 py-0.5 text-ink focus:outline-none shadow-2xs"
              />
            ) : line ? (
              <div className="font-mono text-xs">
                <span>{expiryStatus?.display || line.expiry_date || "—"}</span>
                {expiryStatus?.isExpired && (
                  <span className="ml-1 rounded px-1 py-0.2 text-xs font-semibold bg-danger-bg text-danger border border-danger-line">
                    Expired
                  </span>
                )}
              </div>
            ) : (
              <span className="text-ink-2 opacity-50">—</span>
            )}
          </td>
        );

      case "qty":
        return (
          <td
            key="qty"
            className={getCellHighlight("qty", "px-2 py-1 text-center")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("qty");
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.("qty");
            }}
          >
            {isDraft && line ? (
              <SmartQtyInput
                inputId={`purchase-qty-${idx}`}
                packs={line.pack_qty ?? line.qty ?? 1}
                loose={line.loose_qty || 0}
                unitsPerPack={line.units_per_pack || 1}
                packName={(line.units_per_pack || 1) > 1 ? "strip" : "pc"}
                looseName={(line.units_per_pack || 1) > 1 ? "tabl" : "pc"}
                allowLoose={false}
                onFocusInput={onSelectRow}
                onChange={(packs, loose) => {
                  onFieldChange?.("pack_qty", packs);
                  onFieldChange?.("loose_qty", loose);
                }}
                onEnter={() => focusNextEntryField()}
              />
            ) : isCellEditing && line ? (
              <input
                type="number"
                step="1"
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                value={line.pack_qty ?? line.qty ?? 0}
                onChange={(e) => onFieldChange?.("pack_qty", Math.max(0, parseFloat(e.target.value) || 0))}
                onKeyDown={handleCellKeyDown}
                className="w-16 font-mono font-semibold text-xs rounded border border-accent bg-surface px-1.5 py-0.5 text-ink text-center focus:outline-none shadow-2xs"
              />
            ) : line ? (
              <span className="font-mono font-semibold text-xs text-ink">
                {line.pack_qty ?? line.qty ?? 0}
                {line.loose_qty ? ` + ${line.loose_qty}u` : ""}
              </span>
            ) : (
              <span className="text-ink-2 opacity-50">—</span>
            )}
          </td>
        );

      case "free_qty":
        return (
          <td
            key="free_qty"
            className={getCellHighlight("free_qty", "px-2 py-1 text-center")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("free_qty");
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.("free_qty");
            }}
          >
            {isDraft && line ? (
              <SmartQtyInput
                inputId={`purchase-free-qty-${idx}`}
                packs={line.free_qty || 0}
                loose={line.free_loose_qty || 0}
                unitsPerPack={line.units_per_pack || 1}
                packName={(line.units_per_pack || 1) > 1 ? "strip" : "pc"}
                allowLoose={false}
                minPacks={0}
                onChange={(packs, loose) => {
                  onFieldChange?.("free_qty", packs);
                  onFieldChange?.("free_loose_qty", loose);
                }}
                onEnter={() => focusNextEntryField()}
              />
            ) : isCellEditing && line ? (
              <div className="flex items-center gap-1 justify-center">
                <input
                  type="number"
                  autoFocus
                  min="0"
                  onFocus={(e) => e.currentTarget.select()}
                  value={line.free_qty || ""}
                  onChange={(e) => onFieldChange?.("free_qty", Math.max(0, parseFloat(e.target.value) || 0))}
                  onKeyDown={handleCellKeyDown}
                  placeholder="Pk"
                  title="Free packs"
                  className="w-12 font-mono text-xs rounded border border-accent bg-surface px-1.5 py-0.5 text-ink text-center focus:outline-none shadow-2xs"
                />
                {Boolean(line.free_loose_qty) && (
                  <input
                    type="number"
                    min="0"
                    value={line.free_loose_qty || ""}
                    onChange={(e) => onFieldChange?.("free_loose_qty", Math.max(0, parseInt(e.target.value, 10) || 0))}
                    onKeyDown={handleCellKeyDown}
                    placeholder="Loose"
                    title="Free loose units"
                    className="w-12 font-mono text-xs rounded border border-accent bg-surface px-1.5 py-0.5 text-ink-2 text-center focus:outline-none shadow-2xs"
                  />
                )}
              </div>
            ) : line ? (
              <span className="font-mono text-xs text-ink-2">
                {line.free_qty || line.free_loose_qty
                  ? `+${line.free_qty || 0}p${line.free_loose_qty ? ` +${line.free_loose_qty}u` : ""}`
                  : "0"}
              </span>
            ) : (
              <span className="text-ink-2 opacity-50">—</span>
            )}
          </td>
        );

      case "mrp":
        return (
          <td
            key="mrp"
            className={getCellHighlight("mrp", "px-2 py-1 text-right")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("mrp");
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.("mrp");
            }}
          >
            {isDraft && line ? (
              <input
                ref={mrpInputRef}
                type="number"
                step="0.01"
                value={line.mrp ?? ""}
                onChange={(e) => onFieldChange?.("mrp", parseFloat(e.target.value) || 0)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    focusNextEntryField(e.currentTarget);
                  }
                }}
                placeholder="MRP"
                className="w-16 text-right font-mono text-xs rounded border border-line bg-surface px-1 py-1 text-ink focus:border-accent focus:outline-none"
              />
            ) : isCellEditing && line ? (
              <input
                type="number"
                step="0.01"
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                value={line.mrp ?? ""}
                onChange={(e) => onFieldChange?.("mrp", parseFloat(e.target.value) || 0)}
                onKeyDown={handleCellKeyDown}
                className="w-18 font-mono text-xs rounded border border-accent bg-surface px-1.5 py-0.5 text-ink text-right focus:outline-none shadow-2xs"
              />
            ) : line ? (
              <span className="font-mono text-xs text-ink-2">
                {formatINR(Number(line.mrp || 0))}
              </span>
            ) : (
              <span className="text-ink-2 opacity-50">—</span>
            )}
          </td>
        );

      case "ptr":
        return (
          <td
            key="ptr"
            className={getCellHighlight("ptr", "px-2 py-1 text-right")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("ptr");
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.("ptr");
            }}
          >
            {isDraft && line ? (
              <input
                type="number"
                step="0.01"
                value={line.purchase_rate ?? ""}
                onChange={(e) => onFieldChange?.("purchase_rate", parseFloat(e.target.value) || 0)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    focusNextEntryField(e.currentTarget);
                  }
                }}
                placeholder="PTR"
                className="w-18 text-right font-mono text-xs rounded border border-line bg-surface px-1 py-1 text-ink focus:border-accent focus:outline-none"
                title="PTR / purchase rate per pack"
              />
            ) : isCellEditing && line ? (
              <input
                type="number"
                step="0.01"
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                value={line.purchase_rate ?? ""}
                onChange={(e) => onFieldChange?.("purchase_rate", parseFloat(e.target.value) || 0)}
                onKeyDown={handleCellKeyDown}
                className="w-20 font-mono text-xs rounded border border-accent bg-surface px-1.5 py-0.5 text-ink text-right focus:outline-none shadow-2xs"
                title="PTR / purchase rate per pack"
              />
            ) : (
              <span className="font-mono text-xs text-ink-2">
                {formatINR(Number(line?.ptr ?? line?.purchase_rate ?? 0))}
              </span>
            )}
          </td>
        );

      case "pts":
      case "ptss": {
        const isPtss = colId === "ptss";
        const stored = isPtss ? line?.ptss : line?.pts;
        const derived = Number(line?.purchase_rate || 0) * (isPtss ? 1.08 : 1.05);
        const label = isPtss ? "PTSS" : "PTS";
        const field = isPtss ? "ptss" : "pts";
        return (
          <td
            key={colId}
            className={getCellHighlight(colId, "px-2 py-1 text-right")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.(colId);
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.(colId);
            }}
          >
            {isDraft && line ? (
              <input
                type="number"
                step="0.01"
                value={stored ?? ""}
                placeholder={derived.toFixed(2)}
                onChange={(e) =>
                  onFieldChange?.(field, e.target.value === "" ? undefined : parseFloat(e.target.value) || 0)
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    focusNextEntryField(e.currentTarget);
                  }
                }}
                className="w-18 text-right font-mono text-xs rounded border border-line bg-surface px-1 py-1 text-ink focus:border-accent focus:outline-none"
                title={`${label} (editable)`}
              />
            ) : isCellEditing && line ? (
              <input
                type="number"
                step="0.01"
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                value={stored ?? ""}
                placeholder={derived.toFixed(2)}
                onChange={(e) =>
                  onFieldChange?.(field, e.target.value === "" ? undefined : parseFloat(e.target.value) || 0)
                }
                onKeyDown={handleCellKeyDown}
                className="w-20 font-mono text-xs rounded border border-accent bg-surface px-1.5 py-0.5 text-ink text-right focus:outline-none shadow-2xs"
              />
            ) : (
              <span className="font-mono text-xs text-ink-2">
                {formatINR(Number(stored ?? derived))}
              </span>
            )}
          </td>
        );
      }

      case "purchase_rate":
        return (
          <td
            key="purchase_rate"
            className={getCellHighlight("purchase_rate", "px-2 py-1 text-right")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("purchase_rate");
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.("purchase_rate");
            }}
          >
            {isDraft && line ? (
              <input
                ref={rateInputRef}
                type="number"
                step="0.01"
                value={line.purchase_rate ?? ""}
                onChange={(e) => onFieldChange?.("purchase_rate", parseFloat(e.target.value) || 0)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    focusNextEntryField(e.currentTarget);
                  }
                }}
                placeholder="Rate"
                className="w-18 text-right font-mono font-semibold text-xs rounded border border-line bg-surface px-1.5 py-1 text-ink focus:border-accent focus:outline-none"
              />
            ) : isCellEditing && line ? (
              <input
                type="number"
                step="0.01"
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                value={line.purchase_rate ?? ""}
                onChange={(e) => onFieldChange?.("purchase_rate", parseFloat(e.target.value) || 0)}
                onKeyDown={handleCellKeyDown}
                className="w-20 font-mono font-semibold text-xs rounded border border-accent bg-surface px-1.5 py-0.5 text-ink text-right focus:outline-none shadow-2xs"
              />
            ) : line ? (
              <span className="font-mono font-semibold text-xs text-ink">
                {formatINR(Number(line.purchase_rate || 0))}
              </span>
            ) : (
              <span className="text-ink-2 opacity-50">—</span>
            )}
          </td>
        );

      case "discount":
        return (
          <td
            key="discount"
            className={getCellHighlight("discount", "px-2 py-1 text-center")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("discount");
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.("discount");
            }}
          >
            {isDraft && line ? (
              <div
                className="flex items-center justify-center gap-0.5"
                title="Alt+Y toggles percentage / flat amount"
              >
                <input
                  ref={discInputRef}
                  type="number"
                  step="0.1"
                  min="0"
                  value={
                    line.discount_type === "amount"
                      ? line.discount_amount || 0
                      : line.discount_percent || 0
                  }
                  onChange={(e) => {
                    const value = Math.max(0, parseFloat(e.target.value) || 0);
                    if (line.discount_type === "amount") {
                      onFieldChange?.("discount_amount", value);
                    } else {
                      onFieldChange?.("discount_percent", value);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      focusNextEntryField(e.currentTarget);
                    }
                  }}
                  className="w-12 text-center font-mono text-xs rounded border border-line bg-surface px-1 py-1 text-ink focus:border-accent focus:outline-none"
                  aria-label={line.discount_type === "amount" ? "Line discount amount" : "Line discount percent"}
                />
                <span className="text-xs font-semibold text-ink-2">
                  {line.discount_type === "amount" ? "₹" : "%"}
                </span>
              </div>
            ) : isCellEditing && line ? (
              <div className="flex items-center justify-center gap-0.5">
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  autoFocus
                  onFocus={(e) => e.currentTarget.select()}
                  value={
                    line.discount_type === "amount"
                      ? line.discount_amount || 0
                      : line.discount_percent || 0
                  }
                  onChange={(e) => {
                    const value = Math.max(0, parseFloat(e.target.value) || 0);
                    if (line.discount_type === "amount") {
                      onFieldChange?.("discount_amount", value);
                    } else {
                      onFieldChange?.("discount_percent", value);
                    }
                  }}
                  onKeyDown={handleCellKeyDown}
                  className="w-14 font-mono text-xs rounded border border-accent bg-surface px-1.5 py-0.5 text-ink text-center focus:outline-none shadow-2xs"
                />
                <span className="text-xs font-semibold text-ink-2">
                  {line.discount_type === "amount" ? "₹" : "%"}
                </span>
              </div>
            ) : line ? (
              <span className="font-mono text-xs text-ink-2">
                {line.discount_type === "amount"
                  ? line.discount_amount
                    ? `₹${line.discount_amount}`
                    : "—"
                  : line.discount_percent
                  ? `${line.discount_percent}%`
                  : "—"}
              </span>
            ) : (
              <span className="text-ink-2 opacity-50">—</span>
            )}
          </td>
        );

      case "discount_amount":
        return (
          <td key="discount_amount" className={getCellHighlight("discount_amount", "px-2 py-1 text-right font-mono text-xs text-ink-2")}>
            ₹ {calc?.discount_amount ? calc.discount_amount.toFixed(2) : "0.00"}
          </td>
        );

      case "scheme":
        return (
          <td key="scheme" className={getCellHighlight("scheme", "px-2 py-1 text-center font-mono text-xs text-ink-2")}>
            {line?.discount_amount ? `₹${line.discount_amount}` : "—"}
          </td>
        );

      case "gst":
        return (
          <td
            key="gst"
            className={getCellHighlight("gst", "px-2 py-1 text-center")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("gst");
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.("gst");
            }}
          >
            {isDraft && line ? (
              <GstSelect
                ref={gstInputRef}
                aria-label="GST %"
                value={line.gst_percent ?? DEFAULT_GST}
                onChange={(rate) => onFieldChange?.("gst_percent", rate)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    focusNextEntryField(e.currentTarget);
                  }
                }}
                className="w-16 text-center font-mono text-xs rounded border border-line bg-surface px-1 py-1 text-ink focus:border-accent focus:outline-none"
              />
            ) : isCellEditing && line ? (
              <GstSelect
                autoFocus
                aria-label="GST %"
                value={line.gst_percent ?? 0}
                onChange={(rate) => onFieldChange?.("gst_percent", rate)}
                onKeyDown={handleCellKeyDown}
                className="w-16 font-mono text-xs rounded border border-accent bg-surface px-1.5 py-0.5 text-ink text-center focus:outline-none shadow-2xs"
              />
            ) : line ? (
              <span className="font-mono text-xs text-ink-2">
                {line.gst_percent}%
              </span>
            ) : (
              <span className="text-ink-2 opacity-50">—</span>
            )}
          </td>
        );

      case "hsn":
        return (
          <td
            key="hsn"
            className={getCellHighlight("hsn", "px-2 py-1 text-center")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("hsn");
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.("hsn");
            }}
          >
            {isDraft && line ? (
              <input
                ref={hsnInputRef}
                type="text"
                inputMode="numeric"
                value={line.hsn_code || ""}
                onChange={(e) =>
                  onFieldChange?.("hsn_code", e.target.value.replace(/\D/g, "").slice(0, 8))
                }
                onBlur={() => {
                  const code = (line.hsn_code || "").trim();
                  if (code && isValidHsn(code) && !line.gst_percent) {
                    const suggested = suggestGstForHsn(code);
                    if (suggested !== null) onFieldChange?.("gst_percent", suggested);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    focusNextEntryField(e.currentTarget);
                  }
                }}
                placeholder="HSN 4/6/8"
                className="w-20 text-center font-mono text-xs rounded border border-line bg-surface px-1 py-1 text-ink focus:border-accent focus:outline-none"
                title="HSN/SAC code"
              />
            ) : isCellEditing && line ? (
              <input
                type="text"
                inputMode="numeric"
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                value={line.hsn_code || ""}
                onChange={(e) =>
                  onFieldChange?.("hsn_code", e.target.value.replace(/\D/g, "").slice(0, 8))
                }
                onBlur={() => {
                  const code = (line.hsn_code || "").trim();
                  if (code && isValidHsn(code) && !line.gst_percent) {
                    const suggested = suggestGstForHsn(code);
                    if (suggested !== null) onFieldChange?.("gst_percent", suggested);
                  }
                }}
                onKeyDown={handleCellKeyDown}
                className="w-20 font-mono text-xs rounded border border-accent bg-surface px-1.5 py-0.5 text-ink text-center focus:outline-none shadow-2xs"
              />
            ) : (
              <span className="font-mono text-xs text-ink-2">
                {line?.hsn_code || "—"}
              </span>
            )}
          </td>
        );

      case "selling_rate":
        return (
          <td
            key="selling_rate"
            className={getCellHighlight("selling_rate", "px-2 py-1 text-right")}
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("selling_rate");
            }}
            onDoubleClick={() => {
              onSelectRow?.();
              onCellDoubleClick?.("selling_rate");
            }}
          >
            {isDraft && line ? (
              <input
                ref={sellRateInputRef}
                type="number"
                step="0.01"
                value={line.selling_rate ?? ""}
                onChange={(e) => onFieldChange?.("selling_rate", parseFloat(e.target.value) || 0)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    focusNextEntryField(e.currentTarget);
                  }
                }}
                placeholder="Sell"
                className="w-16 text-right font-mono text-xs rounded border border-line bg-surface px-1 py-1 text-ink focus:border-accent focus:outline-none"
              />
            ) : isCellEditing && line ? (
              <input
                type="number"
                step="0.01"
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                value={line.selling_rate ?? ""}
                onChange={(e) => onFieldChange?.("selling_rate", parseFloat(e.target.value) || 0)}
                onKeyDown={handleCellKeyDown}
                className="w-18 font-mono text-xs rounded border border-accent bg-surface px-1.5 py-0.5 text-ink text-right focus:outline-none shadow-2xs"
              />
            ) : line ? (
              <span className="font-mono text-xs text-ink">
                {formatINR(Number(line.selling_rate || 0))}
              </span>
            ) : (
              <span className="text-ink-2 opacity-50">—</span>
            )}
          </td>
        );

      case "margin":
        return (
          <td key="margin" className={getCellHighlight("margin", "px-2 py-1 text-center")}>
            {line ? (
              <span
                className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 text-xs font-mono font-semibold ${
                  marginInfo.isNegative
                    ? "bg-danger-bg text-danger border border-danger-line"
                    : marginInfo.marginPercent >= 20
                    ? "bg-ok-bg text-ok"
                    : "bg-surface-subtle text-ink-2"
                }`}
                title={marginInfo.isNegative ? "Negative Margin: Selling below purchase cost!" : undefined}
              >
                {marginInfo.isNegative ? <AlertCircle className="h-2.5 w-2.5" /> : null}
                {marginInfo.marginPercent.toFixed(1)}%
              </span>
            ) : (
              <span className="text-ink-2 opacity-50">—</span>
            )}
          </td>
        );

      case "taxable_value":
        return (
          <td key="taxable_value" className={getCellHighlight("taxable_value", "px-2.5 py-1 text-right font-mono text-xs text-ink-2")}>
            ₹ {calc ? calc.taxable_amount.toFixed(2) : "0.00"}
          </td>
        );

      case "tax":
        return (
          <td key="tax" className={getCellHighlight("tax", "px-2.5 py-1 text-right font-mono text-xs text-ink-2")}>
            ₹ {calc ? calc.total_tax.toFixed(2) : "0.00"}
          </td>
        );

      case "total":
        return (
          <td key="total" className={getCellHighlight("total", "px-3 py-1.5 text-right font-mono font-semibold text-xs text-ink")}>
            ₹ {calc ? calc.total_amount.toFixed(2) : "0.00"}
          </td>
        );

      case "actions":
        return (
          <td key="actions" className="sticky right-0 bg-surface px-2 py-1 text-center whitespace-nowrap">
            {isDraft ? (
              line?.product_name ? (
                <>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={onCommitDraft}
                  className="mr-1 rounded bg-accent px-2 py-1 text-xs font-semibold text-accent-ink cursor-pointer"
                  title="Add this line to the bill"
                >
                  Add
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={onClearDraft}
                  className="rounded p-1 text-ink-2 hover:bg-danger-bg hover:text-danger cursor-pointer transition-colors"
                  title="Clear draft line (Esc)"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
                </>
              ) : null
            ) : (
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  onRemoveLine?.();
                }}
                className="rounded p-1 text-ink-2 hover:bg-danger-bg hover:text-danger cursor-pointer transition-colors"
                title="Delete line (Delete / Ctrl+D)"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </td>
        );

      default:
        return <td key={colId} className="px-2 py-1">—</td>;
    }
  };

  return (
    <tr
      ref={rowRef}
      className={rowClass}
      role="row"
      aria-selected={isSelected}
      onKeyDownCapture={
        isDraft && line
          ? (e) => {
              // Shift+Enter steps back along the entry row, before a field's own Enter runs.
              if (e.key !== "Enter" || !e.shiftKey) return;
              const fields = entryFields();
              const at = fields.findIndex((f) => f === e.target || f.contains(e.target as Node));
              if (at <= 0) return;
              e.preventDefault();
              e.stopPropagation();
              focusEntryField(fields[at - 1]);
            }
          : undefined
      }
      onKeyDown={
        isDraft && line
          ? (e) => {
              // A field with no Enter of its own (unit, scheme…) still moves the loop on.
              if (e.key !== "Enter" || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
              const target = e.target as HTMLElement;
              if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
              e.preventDefault();
              focusNextEntryField(target);
            }
          : undefined
      }
    >
      {visibleCols.map((col) => renderCellContent(col.id))}
    </tr>
  );
};
