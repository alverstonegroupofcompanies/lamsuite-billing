import React, { useState, useRef, useEffect } from "react";
import { Trash2, AlertTriangle, AlertCircle, ArrowUpRight, Search, Barcode, Check } from "lucide-react";
import { companySettingsService, type ColumnSetting } from "../../lib/settings/companySettingsService";
import type { PurchaseLineItemInput } from "../../lib/purchases/purchaseService";
import { parseExpiryInput, calculateLineMargin, isValidHsn, suggestGstForHsn } from "../../lib/purchases/purchaseEntryUtils";
import { purchaseService } from "../../lib/purchases/purchaseService";
import { BatchCombobox } from "../BatchCombobox";
import { SmartQtyInput } from "../SmartQtyInput";
import type { ProductBatch } from "../../lib/masters/productsStore";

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
  onCellEditSave?: () => void;
  onCellEditCancel?: () => void;
  onCommitDraft?: () => void;
  onClearDraft?: () => void;
  onRemoveLine?: () => void;
  onEditConversion?: () => void;
  onEditBatch?: () => void;
  onOpenBatchModal?: (batchNo?: string) => void;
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
  const gstInputRef = useRef<HTMLInputElement>(null);
  const hsnInputRef = useRef<HTMLInputElement>(null);
  const sellRateInputRef = useRef<HTMLInputElement>(null);

  const hasColumn = (id: string) => visibleCols.some((c) => c.id === id);

  // The entry row's keyboard loop walks whatever fields the operator has switched on, in the order
  // the columns are laid out. A hidden column is simply not in the row, so Enter never stops on it,
  // and Enter on the last field adds the line to the bill.
  const rowRef = useRef<HTMLTableRowElement>(null);
  const entryFields = (): HTMLElement[] => {
    const row = rowRef.current;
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
  };
  const focusEntryField = (el: HTMLElement) => {
    el.focus();
    if (el instanceof HTMLInputElement && el.type !== "checkbox") el.select();
  };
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
    if (batch.units_per_pack && batch.units_per_pack >= 1) {
      onFieldChange?.("units_per_pack", batch.units_per_pack);
    }
  };

  // Row styling
  let rowClass = "transition-all text-[var(--color-text)] ";
  if (isDraft) {
    rowClass += "bg-[var(--color-surface)] border-t border-dashed border-[var(--color-border)] hover:bg-[var(--color-surface)] ";
    if (isSelected) {
      rowClass += "ring-2 ring-inset ring-[var(--color-accent)] ";
    }
  } else if (isSelected) {
    rowClass += "bg-[var(--color-accent-soft)]/20 ring-1 ring-inset ring-[var(--color-accent)]/50 shadow-2xs ";
  } else if (marginInfo.isNegative || expiryStatus?.isExpired) {
    rowClass += "bg-[var(--color-danger-bg)]/30 hover:bg-[var(--color-danger-bg)]/50 ";
  } else if (isSurge || expiryStatus?.isNearExpiry) {
    rowClass += "bg-[var(--color-warning-bg)]/30 hover:bg-[var(--color-warning-bg)]/50 ";
  } else {
    rowClass += "hover:bg-[var(--color-surface-hover)] ";
  }

  const getCellHighlight = (colId: string, baseClass = "") => {
    const isCellActive = !isDraft && isSelected && selectedCellCol === colId;
    let cls = baseClass;
    if (isCellActive) {
      cls += " ring-2 ring-inset ring-[var(--color-accent)] bg-[var(--color-accent-soft)]/40 font-bold rounded-[3px] shadow-2xs";
    }
    return cls;
  };

  const handleCellKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      onCellEditSave?.();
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
            className="px-2.5 py-2 text-center font-mono text-[11px] text-[var(--color-text-muted)] select-none"
            onClick={() => {
              onSelectRow?.();
              onCellClick?.("product_name");
            }}
          >
            {isDraft ? (
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--color-accent-soft)] font-bold text-[var(--color-accent)]">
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
              <div className="relative flex items-center">
                <Search className="absolute left-2.5 h-3.5 w-3.5 text-[var(--color-text-faint)] pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => onSearchChange?.(e.target.value)}
                  onFocus={onSearchFocus}
                  onBlur={onSearchBlur}
                  onKeyDown={onSearchKeyDown}
                  placeholder="Scan barcode or type product name [F1]..."
                  className="w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] pl-8 pr-16 py-1 text-xs font-semibold text-[var(--color-text)] placeholder-[var(--color-text-muted)] focus:border-[var(--color-accent)] focus:outline-none shadow-2xs"
                />
                <div className="absolute right-2 flex items-center gap-1 text-[10px] text-[var(--color-text-muted)] pointer-events-none">
                  <Barcode className="h-3 w-3 opacity-60" />
                  <span>Scan</span>
                </div>
              </div>
            ) : line ? (
              <div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-bold text-xs text-[var(--color-text)]">{line.product_name}</span>
                  {(line.units_per_pack || 1) > 1 && (
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditConversion?.();
                      }}
                      className="rounded-[4px] bg-[var(--color-accent-soft)] px-1.5 py-0.2 text-[10px] font-semibold text-[var(--color-accent)] hover:underline cursor-pointer"
                      title="Click or press F4 to edit pack size"
                    >
                      Pack of {line.units_per_pack}
                    </button>
                  )}
                  {isSurge && (
                    <span
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 text-[10px] font-bold bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)]"
                      title={`Warning: Rate ₹${line.purchase_rate} is +${surgePercent}% above last purchase ₹${lastRate}`}
                    >
                      <ArrowUpRight className="h-3 w-3" />
                      +{surgePercent}% vs last
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-[10px] text-[var(--color-text-muted)] font-mono mt-0.5">
                  {lastRate ? (
                    <span className="text-[var(--color-accent)] font-medium">Last: ₹{lastRate.toFixed(2)}</span>
                  ) : null}
                  {line.hsn_code ? <span>HSN: {line.hsn_code}</span> : null}
                </div>
              </div>
            ) : (
              <span className="text-[var(--color-text-muted)] opacity-50">—</span>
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
                    type="text"
                    value={line.unit_name || ""}
                    onChange={(e) => onFieldChange?.("unit_name", e.target.value.toUpperCase())}
                    placeholder="STRIP"
                    className="w-14 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-1 text-[11px] font-semibold uppercase text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
                    title="Pack unit (e.g. STRIP, BOX, PC)"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={(e) => {
                      e.stopPropagation();
                      onEditConversion?.();
                    }}
                    className="rounded bg-[var(--color-accent-soft)] px-1 py-0.5 text-[10px] font-mono font-semibold text-[var(--color-accent)] hover:underline"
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
                  className="inline-flex items-center gap-1 text-left text-[11px] font-semibold text-[var(--color-text)] hover:text-[var(--color-accent)]"
                  title="Click or press F4 to edit batch pack size"
                >
                  <span>{line.unit_name || "STRIP"}</span>
                  <span className="rounded bg-[var(--color-accent-soft)] px-1 py-0.2 text-[10px] font-mono text-[var(--color-accent)]">
                    1×{line.units_per_pack || 1}
                  </span>
                </button>
              )
            ) : (
              <span className="text-[var(--color-text-muted)] opacity-50">—</span>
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
                  className="w-28 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-1 text-[11px] text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
                  title="Manufacturer / Brand"
                />
              ) : (
                <div className="text-[11px] leading-tight truncate max-w-[125px]" title={[line.manufacturer_name, line.brand_name].filter(Boolean).join(" / ")}>
                  <div className="font-medium text-[var(--color-text)] truncate">
                    {line.manufacturer_name || line.brand_name || "—"}
                  </div>
                  {line.manufacturer_name && line.brand_name && (
                    <div className="text-[10px] text-[var(--color-text-muted)] truncate">
                      {line.brand_name}
                    </div>
                  )}
                </div>
              )
            ) : (
              <span className="text-[var(--color-text-muted)] opacity-50">—</span>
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
                autoFocus={!line.batch_no}
                required={batchRequired}
                placeholder={batchRequired ? "Batch..." : "Batch (optional)"}
                className="min-w-[130px]"
              />
            ) : isCellEditing && line ? (
              <BatchCombobox
                id={`purchase-batch-edit-${idx}`}
                value={selectedBatchId}
                productId={line.product_id}
                allowCustomValue
                customValue={line.batch_no || ""}
                onCustomValueChange={(text) => onFieldChange?.("batch_no", text.toUpperCase())}
                onChange={applyBatchSelection}
                onEnter={onCellEditSave}
                autoFocus
                required={batchRequired}
                placeholder={batchRequired ? "Batch..." : "Batch (optional)"}
                className="min-w-[130px]"
              />
            ) : line ? (
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenBatchModal?.(line.batch_no);
                }}
                className="font-mono text-xs font-semibold text-[var(--color-text)] hover:text-[var(--color-accent)] hover:underline"
                title="Click or press Alt+N to edit batch details"
              >
                {line.batch_no || "—"}
              </button>
            ) : (
              <span className="text-[var(--color-text-muted)] opacity-50">—</span>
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
                className="w-full font-mono text-xs rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1 py-1 text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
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
                className="w-full font-mono text-xs rounded border border-[var(--color-accent)] bg-[var(--color-surface)] px-1 py-0.5 text-[var(--color-text)] focus:outline-none shadow-2xs"
              />
            ) : (
              <span className="font-mono text-xs text-[var(--color-text-muted)]">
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
                  className={`w-full min-w-[96px] font-mono text-xs rounded-[6px] border bg-[var(--color-surface)] px-2 py-1 text-[var(--color-text)] focus:outline-none ${
                    expiryStatus?.isExpired
                      ? "border-[var(--color-danger-border)] text-[var(--color-danger-text)] ring-1 ring-[var(--color-danger-border)]"
                      : "border-[var(--color-border)] focus:border-[var(--color-accent)]"
                  }`}
                />
                {expiryStatus?.isExpired && (
                  <span className="absolute -bottom-3.5 left-0 text-[9px] font-bold text-[var(--color-danger-text)]">
                    Expired!
                  </span>
                )}
                {expiryStatus?.isNearExpiry && (
                  <span className="absolute -bottom-3.5 left-0 text-[9px] font-bold text-[var(--color-warning-text)]">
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
                className="w-full font-mono text-xs rounded border border-[var(--color-accent)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-text)] focus:outline-none shadow-2xs"
              />
            ) : line ? (
              <div className="font-mono text-xs">
                <span>{expiryStatus?.display || line.expiry_date || "—"}</span>
                {expiryStatus?.isExpired && (
                  <span className="ml-1 rounded px-1 py-0.2 text-[9px] font-bold bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)]">
                    Expired
                  </span>
                )}
              </div>
            ) : (
              <span className="text-[var(--color-text-muted)] opacity-50">—</span>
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
                allowLoose={(line.units_per_pack || 1) > 1}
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
                className="w-16 font-mono font-bold text-xs rounded border border-[var(--color-accent)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-text)] text-center focus:outline-none shadow-2xs"
              />
            ) : line ? (
              <span className="font-mono font-semibold text-xs text-[var(--color-text)]">
                {line.pack_qty ?? line.qty ?? 0}
                {line.loose_qty ? ` + ${line.loose_qty}u` : ""}
              </span>
            ) : (
              <span className="text-[var(--color-text-muted)] opacity-50">—</span>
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
                allowLoose={(line.units_per_pack || 1) > 1}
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
                  className="w-12 font-mono text-xs rounded border border-[var(--color-accent)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-text)] text-center focus:outline-none shadow-2xs"
                />
                {(line.units_per_pack || 1) > 1 && (
                  <input
                    type="number"
                    min="0"
                    value={line.free_loose_qty || ""}
                    onChange={(e) => onFieldChange?.("free_loose_qty", Math.max(0, parseInt(e.target.value, 10) || 0))}
                    onKeyDown={handleCellKeyDown}
                    placeholder="Loose"
                    title="Free loose units"
                    className="w-12 font-mono text-xs rounded border border-[var(--color-accent)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-text-muted)] text-center focus:outline-none shadow-2xs"
                  />
                )}
              </div>
            ) : line ? (
              <span className="font-mono text-xs text-[var(--color-text-muted)]">
                {line.free_qty || line.free_loose_qty
                  ? `+${line.free_qty || 0}p${line.free_loose_qty ? ` +${line.free_loose_qty}u` : ""}`
                  : "0"}
              </span>
            ) : (
              <span className="text-[var(--color-text-muted)] opacity-50">—</span>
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
                className="w-16 text-right font-mono text-xs rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1 py-1 text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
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
                className="w-18 font-mono text-xs rounded border border-[var(--color-accent)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-text)] text-right focus:outline-none shadow-2xs"
              />
            ) : line ? (
              <span className="font-mono text-xs text-[var(--color-text-muted)]">
                ₹ {Number(line.mrp || 0).toFixed(2)}
              </span>
            ) : (
              <span className="text-[var(--color-text-muted)] opacity-50">—</span>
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
                className="w-18 text-right font-mono text-xs rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1 py-1 text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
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
                className="w-20 font-mono text-xs rounded border border-[var(--color-accent)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-text)] text-right focus:outline-none shadow-2xs"
                title="PTR / purchase rate per pack"
              />
            ) : (
              <span className="font-mono text-xs text-[var(--color-text-muted)]">
                ₹ {Number(line?.ptr ?? line?.purchase_rate ?? 0).toFixed(2)}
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
                className="w-18 text-right font-mono text-xs rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1 py-1 text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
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
                className="w-20 font-mono text-xs rounded border border-[var(--color-accent)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-text)] text-right focus:outline-none shadow-2xs"
              />
            ) : (
              <span className="font-mono text-xs text-[var(--color-text-muted)]">
                ₹ {Number(stored ?? derived).toFixed(2)}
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
                className="w-18 text-right font-mono font-bold text-xs rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-1 text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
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
                className="w-20 font-mono font-bold text-xs rounded border border-[var(--color-accent)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-text)] text-right focus:outline-none shadow-2xs"
              />
            ) : line ? (
              <span className="font-mono font-bold text-xs text-[var(--color-text)]">
                ₹ {Number(line.purchase_rate || 0).toFixed(2)}
              </span>
            ) : (
              <span className="text-[var(--color-text-muted)] opacity-50">—</span>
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
                  className="w-12 text-center font-mono text-xs rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1 py-1 text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
                  aria-label={line.discount_type === "amount" ? "Line discount amount" : "Line discount percent"}
                />
                <span className="text-[9px] font-bold text-[var(--color-text-muted)]">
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
                  className="w-14 font-mono text-xs rounded border border-[var(--color-accent)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-text)] text-center focus:outline-none shadow-2xs"
                />
                <span className="text-[9px] font-bold text-[var(--color-text-muted)]">
                  {line.discount_type === "amount" ? "₹" : "%"}
                </span>
              </div>
            ) : line ? (
              <span className="font-mono text-xs text-[var(--color-text-muted)]">
                {line.discount_type === "amount"
                  ? line.discount_amount
                    ? `₹${line.discount_amount}`
                    : "—"
                  : line.discount_percent
                  ? `${line.discount_percent}%`
                  : "—"}
              </span>
            ) : (
              <span className="text-[var(--color-text-muted)] opacity-50">—</span>
            )}
          </td>
        );

      case "discount_amount":
        return (
          <td key="discount_amount" className={getCellHighlight("discount_amount", "px-2 py-1 text-right font-mono text-xs text-[var(--color-text-muted)]")}>
            ₹ {calc?.discount_amount ? calc.discount_amount.toFixed(2) : "0.00"}
          </td>
        );

      case "scheme":
        return (
          <td key="scheme" className={getCellHighlight("scheme", "px-2 py-1 text-center font-mono text-xs text-[var(--color-text-muted)]")}>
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
              <input
                ref={gstInputRef}
                type="number"
                value={line.gst_percent ?? 12}
                onChange={(e) => onFieldChange?.("gst_percent", parseFloat(e.target.value) || 0)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    focusNextEntryField(e.currentTarget);
                  }
                }}
                className="w-12 text-center font-mono text-xs rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1 py-1 text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
              />
            ) : isCellEditing && line ? (
              <input
                type="number"
                step="1"
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                value={line.gst_percent ?? 0}
                onChange={(e) => onFieldChange?.("gst_percent", parseFloat(e.target.value) || 0)}
                onKeyDown={handleCellKeyDown}
                className="w-14 font-mono text-xs rounded border border-[var(--color-accent)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-text)] text-center focus:outline-none shadow-2xs"
              />
            ) : line ? (
              <span className="font-mono text-xs text-[var(--color-text-muted)]">
                {line.gst_percent}%
              </span>
            ) : (
              <span className="text-[var(--color-text-muted)] opacity-50">—</span>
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
                aria-invalid={Boolean(line.hsn_code && !isValidHsn(line.hsn_code))}
                className={`w-20 text-center font-mono text-xs rounded-[6px] border bg-[var(--color-surface)] px-1 py-1 text-[var(--color-text)] focus:outline-none ${
                  line.hsn_code && !isValidHsn(line.hsn_code)
                    ? "border-[var(--color-danger-border)] ring-1 ring-[var(--color-danger-border)]"
                    : "border-[var(--color-border)] focus:border-[var(--color-accent)]"
                }`}
                title="HSN/SAC must be 4, 6 or 8 digits"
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
                className="w-20 font-mono text-xs rounded border border-[var(--color-accent)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-text)] text-center focus:outline-none shadow-2xs"
              />
            ) : (
              <span className="font-mono text-xs text-[var(--color-text-muted)]">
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
                className="w-16 text-right font-mono text-xs rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1 py-1 text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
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
                className="w-18 font-mono text-xs rounded border border-[var(--color-accent)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-text)] text-right focus:outline-none shadow-2xs"
              />
            ) : line ? (
              <span className="font-mono text-xs text-[var(--color-text)]">
                ₹ {Number(line.selling_rate || 0).toFixed(2)}
              </span>
            ) : (
              <span className="text-[var(--color-text-muted)] opacity-50">—</span>
            )}
          </td>
        );

      case "margin":
        return (
          <td key="margin" className={getCellHighlight("margin", "px-2 py-1 text-center")}>
            {line ? (
              <span
                className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 text-[10px] font-mono font-bold ${
                  marginInfo.isNegative
                    ? "bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)]"
                    : marginInfo.marginPercent >= 20
                    ? "bg-[var(--color-success-bg)] text-[var(--color-success-text)]"
                    : "bg-[var(--color-surface-subtle)] text-[var(--color-text-muted)]"
                }`}
                title={marginInfo.isNegative ? "Negative Margin: Selling below purchase cost!" : undefined}
              >
                {marginInfo.isNegative ? <AlertCircle className="h-2.5 w-2.5" /> : null}
                {marginInfo.marginPercent.toFixed(1)}%
              </span>
            ) : (
              <span className="text-[var(--color-text-muted)] opacity-50">—</span>
            )}
          </td>
        );

      case "taxable_value":
        return (
          <td key="taxable_value" className={getCellHighlight("taxable_value", "px-2.5 py-1 text-right font-mono text-xs text-[var(--color-text-muted)]")}>
            ₹ {calc ? calc.taxable_amount.toFixed(2) : "0.00"}
          </td>
        );

      case "tax":
        return (
          <td key="tax" className={getCellHighlight("tax", "px-2.5 py-1 text-right font-mono text-xs text-[var(--color-text-muted)]")}>
            ₹ {calc ? calc.total_tax.toFixed(2) : "0.00"}
          </td>
        );

      case "total":
        return (
          <td key="total" className={getCellHighlight("total", "px-3 py-1.5 text-right font-mono font-bold text-xs text-[var(--color-text)]")}>
            ₹ {calc ? calc.total_amount.toFixed(2) : "0.00"}
          </td>
        );

      case "actions":
        return (
          <td key="actions" className="sticky right-0 bg-[var(--color-surface)] px-2 py-1 text-center whitespace-nowrap">
            {isDraft ? (
              line?.product_name ? (
                <>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={onCommitDraft}
                  className="mr-1 rounded bg-[var(--color-accent)] px-2 py-1 text-[11px] font-bold text-white cursor-pointer"
                  title="Add this line to the bill"
                >
                  Add
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={onClearDraft}
                  className="rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-danger-bg)] hover:text-[var(--color-danger-text)] cursor-pointer transition-colors"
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
                className="rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-danger-bg)] hover:text-[var(--color-danger-text)] cursor-pointer transition-colors"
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
