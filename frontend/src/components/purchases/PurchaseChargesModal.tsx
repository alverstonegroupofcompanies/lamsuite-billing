import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, CheckCircle, Plus, Trash2, X } from "lucide-react";
import { ModalLayer } from "../../lib/modal/CentralModalManager";
import { shortcutLabel } from "../../lib/keyboard/centralKeyMap";
import type { ChargeHeadMaster } from "../../lib/masters/chargeHeadsStore";
import type { TaxEngineDocumentTotals } from "../../lib/tax-engine/taxEngine";
import {
  GST_SLABS,
  ITC_LABELS,
  PurchaseChargesKeyboardEngine,
  SPREAD_LABELS,
  TREATMENT_LABELS,
  chargeCellText,
  chargeEditText,
  type ChargeColumn,
  type ChargeDraftRow,
} from "../../lib/purchases/chargesGrid";

/**
 * CR-C / PUR-007 — the Alt+F grid where a supplier bill's extra costs are keyed.
 *
 * Every cell is reached with the arrows and set with Space or Enter, and what leaves here is the
 * row as the operator keyed it: the grid prices no rupee and decides no treatment, it only refuses
 * a row this store's own heads could not post (rule R12). The parent re-prices the rows through
 * `resolveCharges` and the shared tax engine, and the totals underneath show that engine's answer
 * for the bill as it will be posted.
 */

export interface PurchaseChargesModalProps {
  isOpen: boolean;
  /** This store's charge heads — the grid offers these and no others. */
  heads: ChargeHeadMaster[];
  rows: ChargeDraftRow[];
  placeOfSupply?: string | null;
  /** The parent's engine totals for the bill with these charges, so the grid never re-prices. */
  totals?: TaxEngineDocumentTotals | null;
  onClose: () => void;
  onApply: (rows: ChargeDraftRow[]) => void;
}

const WIDTHS: Record<ChargeColumn, string> = {
  head_code: "min-w-[112px]",
  amount: "w-[104px]",
  gst_percent: "w-[78px]",
  treatment: "min-w-[104px]",
  spread_method: "min-w-[96px]",
  itc_eligibility: "min-w-[104px]",
  is_rcm: "w-[64px]",
  paid_separately: "w-[104px]",
  paid_to_label: "min-w-[130px]",
  note: "min-w-[170px]",
};

// The grid reads like the Particulars line-item table: money right, short enumerated cells
// centred, names left — the same alignment an item row uses.
const ALIGN: Record<ChargeColumn, string> = {
  head_code: "text-left",
  amount: "text-right",
  gst_percent: "text-center",
  treatment: "text-left",
  spread_method: "text-left",
  itc_eligibility: "text-left",
  is_rcm: "text-center",
  paid_separately: "text-center",
  paid_to_label: "text-left",
  note: "text-left",
};

const MONO_CELLS: ChargeColumn[] = ["amount", "gst_percent"];

const rupees = (value: number): string => `₹${(Number(value) || 0).toFixed(2)}`;

interface ChargeHeadPickerProps {
  /** This store's active heads, in master order (rule R12). */
  heads: ChargeHeadMaster[];
  searchHeads: (query: string) => ChargeHeadMaster[];
  initial: string;
  cellAttr: string;
  onPick: (code: string) => void;
}

/**
 * The Head cell is a searchable list of this store's own heads (rule R12): typing filters, ↑↓ walks
 * the matches, Enter takes the highlighted one, a click takes the one clicked, and Esc closes the
 * cell without changing it. Because only real heads can be picked, a bill can never be keyed
 * against a head this store does not hold. The list is portalled so the grid's scroller cannot clip
 * it, and Space still cycles the cell whenever the list is closed.
 */
const ChargeHeadPicker: React.FC<ChargeHeadPickerProps> = ({
  heads,
  searchHeads,
  initial,
  cellAttr,
  onPick,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [highlight, setHighlight] = useState(() => {
    const at = heads.findIndex((head) => head.code === initial);
    return at < 0 ? 0 : at;
  });
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number } | null>(null);

  const matches = query === null ? heads : searchHeads(query);
  const active = matches.length ? Math.min(highlight, matches.length - 1) : -1;

  useLayoutEffect(() => {
    const box = inputRef.current?.getBoundingClientRect();
    if (box) setAnchor({ left: box.left, top: box.bottom + 2, width: Math.max(box.width, 260) });
  }, []);

  return (
    <>
      <input
        ref={inputRef}
        data-cell-edit={cellAttr}
        type="text"
        autoComplete="off"
        spellCheck={false}
        defaultValue={initial}
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlight(0);
        }}
        onFocus={(event) => event.currentTarget.select()}
        onClick={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            if (!matches.length) return;
            const step = event.key === "ArrowDown" ? 1 : matches.length - 1;
            setHighlight((current) => (Math.min(current, matches.length - 1) + step) % matches.length);
            return;
          }
          if (event.key === "Enter" && matches.length) {
            // Enter takes the highlighted head; on an empty list it falls through to the grid,
            // which commits the cell the way it always did.
            event.preventDefault();
            event.stopPropagation();
            onPick(matches[active].code);
          }
        }}
        className="w-full rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-1 text-xs text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
      />
      {anchor &&
        createPortal(
          <div
            role="listbox"
            aria-label="Charge heads"
            data-charge-head-list="true"
            style={{
              position: "fixed",
              left: anchor!.left,
              top: anchor!.top,
              width: anchor!.width,
              zIndex: 1300,
            }}
            className="max-h-60 overflow-auto rounded border border-border-main bg-surface py-0.5 shadow-modal"
          >
            {matches.length === 0 ? (
              <p className="px-2 py-1.5 text-[11px] text-text-muted">
                No head in this store matches. Add one under Masters → Charge Heads.
              </p>
            ) : (
              matches.map((head, index) => (
                <button
                  key={head.id}
                  type="button"
                  role="option"
                  aria-selected={index === active}
                  data-head-option={head.code}
                  // The press must not blur the input, or the cell would commit before the pick.
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setHighlight(index)}
                  onClick={() => onPick(head.code)}
                  className={`flex w-full items-baseline gap-2 px-2 py-1 text-left text-xs ${
                    index === active ? "bg-accent-soft text-text-main" : "text-text-main hover:bg-canvas"
                  }`}
                >
                  <span className="font-mono text-[11px] font-semibold">{head.code}</span>
                  <span className="truncate text-text-muted">{head.name}</span>
                  <span className="ml-auto font-mono text-[10px] text-text-muted">{head.gst_percent}%</span>
                </button>
              ))
            )}
          </div>,
          document.body
        )}
    </>
  );
};

export const PurchaseChargesModal: React.FC<PurchaseChargesModalProps> = ({
  isOpen,
  heads,
  rows,
  placeOfSupply,
  totals,
  onClose,
  onApply,
}) => {
  const engineRef = useRef(
    new PurchaseChargesKeyboardEngine({ heads, rows, placeOfSupply })
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const [, setTick] = useState(0);
  const bump = () => setTick((t) => t + 1);
  const engine = engineRef.current;

  // Opening rebuilds the grid from the bill's own rows, so a cancelled session can't leak into the
  // next. Heads, rows and place of supply are read once per opening on purpose: re-building the grid
  // mid-keystroke would move the caret out from under the operator.
  useEffect(() => {
    if (!isOpen) return;
    const next = new PurchaseChargesKeyboardEngine({ heads, rows, placeOfSupply });
    if (!next.rows.length) next.addRow();
    engineRef.current = next;
    bump();
  }, [isOpen]);

  // Keep DOM focus on the engine's active cell, including edit mode.
  useEffect(() => {
    if (!isOpen) return;
    const active = engineRef.current;
    const selector =
      active.editing && active.activeRowIndex !== null
        ? `[data-cell-edit="${active.activeRowIndex}-${active.activeColumn}"]`
        : active.activeRowIndex !== null
        ? `[data-cell="${active.activeRowIndex}-${active.activeColumn}"]`
        : `[data-cell-entry="true"]`;
    containerRef.current?.querySelector<HTMLElement>(selector)?.focus();
  });

  const problems = engine.errors();

  const apply = () => {
    if (engine.errors().length) {
      bump();
      return;
    }
    onApply(engine.rows);
  };

  const selectCell = (rowIndex: number, column: ChargeColumn) => {
    engine.activeRowIndex = rowIndex;
    engine.activeColumn = column;
    engine.commitEdit();
    bump();
  };

  /**
   * A click lands the caret, and on a typed cell it also opens the editor — the operator with a
   * mouse gets the same one-step edit the keyboard already had. Cycle cells ignore the edit and
   * only take the caret.
   */
  const cellClick = (rowIndex: number, column: ChargeColumn) => {
    selectCell(rowIndex, column);
    engine.startEdit();
    bump();
  };

  const pickHead = (code: string) => {
    engine.setCellValue(code);
    engine.commitEdit();
    bump();
  };

  const toggleFlag = (column: "is_rcm" | "paid_separately", checked: boolean) => {
    const row = engine.activeRow;
    if (!row) return;
    engine.activeColumn = column;
    if (row[column] === checked) return;
    // cycle() flips the flag exactly as Space does, and ticking Paid separately lands the caret
    // on the payee — the one question the row now has to answer (PUR-013).
    engine.cycle(1);
    bump();
  };

  const editor = (row: ChargeDraftRow, rowIndex: number, column: ChargeColumn) => {
    if (column === "head_code") {
      return (
        <ChargeHeadPicker
          heads={engine.usableHeads}
          searchHeads={(query) => engine.searchHeads(query)}
          initial={row.head_code}
          cellAttr={`${rowIndex}-${column}`}
          onPick={pickHead}
        />
      );
    }

    const common =
      "w-full rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-1 text-xs text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none";

    // A choice cell opens the list it cycles, so a mouse operator never types a word the row
    // would have to refuse: the value is always one this store can post.
    if (column === "gst_percent") {
      const rate = Number(row.gst_percent);
      const slabs = GST_SLABS.includes(rate) ? GST_SLABS : [...GST_SLABS, rate];
      return (
        <select
          data-cell-edit={`${rowIndex}-${column}`}
          value={String(rate)}
          onChange={(event) => {
            engine.setCellValue(event.target.value);
            bump();
          }}
          onBlur={() => {
            engine.commitEdit();
            bump();
          }}
          className={`${common} text-center font-mono tabular-nums`}
        >
          {slabs.map((slab) => (
            <option key={slab} value={String(slab)}>
              {slab}%
            </option>
          ))}
        </select>
      );
    }

    if (column === "treatment" || column === "spread_method" || column === "itc_eligibility") {
      const labels =
        column === "treatment" ? TREATMENT_LABELS : column === "spread_method" ? SPREAD_LABELS : ITC_LABELS;
      return (
        <select
          data-cell-edit={`${rowIndex}-${column}`}
          value={String(row[column])}
          onChange={(event) => {
            engine.setCellValue(event.target.value);
            bump();
          }}
          onBlur={() => {
            engine.commitEdit();
            bump();
          }}
          className={common}
        >
          {Object.entries(labels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      );
    }

    // Flags are tick boxes: Space still flips the cell when it is closed, and Enter opens it.
    if (column === "is_rcm" || column === "paid_separately") {
      return (
        <span className="flex items-center justify-center py-1">
          <input
            type="checkbox"
            data-cell-edit={`${rowIndex}-${column}`}
            checked={row[column]}
            aria-label={column === "is_rcm" ? "Reverse charge" : "Paid separately"}
            onChange={(event) => toggleFlag(column, event.target.checked)}
            onBlur={() => {
              engine.commitEdit();
              bump();
            }}
            className="h-3.5 w-3.5 accent-[var(--color-accent)]"
          />
        </span>
      );
    }

    // The payee only exists once the row is paid separately, so the box stays readable but not
    // typeable until then — ticking the flag is what turns it on.
    const locked = column === "paid_to_label" && !row.paid_separately;

    return (
      // Uncontrolled on purpose: a word is only valid once its last letter is keyed ("PACKNG"...
      // "PACKING"), so driving the box from the row would rub out every keystroke until then.
      <input
        data-cell-edit={`${rowIndex}-${column}`}
        type={engine.columnDef(column).kind === "number" ? "number" : "text"}
        step={column === "amount" ? "0.01" : "any"}
        defaultValue={chargeEditText(row, column)}
        onChange={(event) => {
          engine.setCellValue(event.target.value);
          bump();
        }}
        onFocus={(event) => event.currentTarget.select()}
        // The click that opens the box places its caret after focus ran, which would leave the
        // first keystroke appending instead of replacing; selecting here runs after that caret.
        onClick={(event) => event.currentTarget.select()}
        onBlur={() => {
          engine.commitEdit();
          bump();
        }}
        readOnly={locked}
        aria-disabled={locked}
        title={locked ? "Tick Paid separately first" : undefined}
        className={`${common} ${column === "amount" ? "text-right font-mono tabular-nums" : ""} ${
          locked ? "cursor-not-allowed bg-[var(--color-surface-subtle)] text-[var(--color-text-muted)]" : ""
        }`}
      />
    );
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const result = engine.handleKeyDown(event.key, {
      ctrlOrCmd: event.ctrlKey || event.metaKey,
      shift: event.shiftKey,
    });
    if (!result.handled) return;
    event.preventDefault();
    event.stopPropagation();

    if (result.action === "apply") {
      apply();
      return;
    }
    if (result.action === "close") {
      onClose();
      return;
    }
    bump();
  };

  const posting = engine.filledRows.length;

  // CR-C-11 / PUR-016: money handed to a courier can be both a separate payment and part of what
  // the supplier is owed, so the footer names the two facts apart instead of letting one imply the
  // other. `separate_charge_total` is the money the policy left outside the bill; this is the money
  // it pulled in, which still reads as paid separately.
  const separateInPayable = (totals?.charges || [])
    .filter((charge) => charge.paid_separately && charge.in_payable)
    .reduce((sum, charge) => sum + (Number(charge.total_amount) || 0), 0);

  return (
    <ModalLayer isOpen={isOpen} onClose={onClose} ariaLabel="Supplier bill charges">
      <div
        ref={containerRef}
        onKeyDown={handleKeyDown}
        className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-card border border-border-main bg-surface shadow-modal"
      >
        <div className="flex items-start justify-between border-b border-border-main bg-canvas px-5 py-3.5">
          <div>
            <h3 className="text-sm font-bold text-text-main">Supplier Bill Charges</h3>
            <p className="text-[11px] text-text-muted">
              Freight, loading, insurance — anything the supplier billed besides the goods.{" "}
              <kbd className="rounded border border-border-main bg-surface px-1 font-mono text-[10px]">
                {shortcutLabel("chargeCycleCell", "modal")}
              </kbd>{" "}
              cycles a cell,{" "}
              <kbd className="rounded border border-border-main bg-surface px-1 font-mono text-[10px]">
                {shortcutLabel("chargeEditCell", "modal")}
              </kbd>{" "}
              types it,{" "}
              <kbd className="rounded border border-border-main bg-surface px-1 font-mono text-[10px]">
                ↑↓←→
              </kbd>{" "}
              moves.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-text-muted hover:text-text-main">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto">
          <table role="grid" aria-label="Supplier bill charges" className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-muted)]">
              <tr>
                <th className="w-10 px-2.5 py-2 text-center text-[11px] font-bold uppercase tracking-wider">#</th>
                {engine.columns.map((column) => (
                  <th
                    key={column.key}
                    className={`px-2.5 py-2 text-[11px] font-bold uppercase tracking-wider ${WIDTHS[column.key]} ${ALIGN[column.key]}`}
                    title={column.hint}
                  >
                    {column.label}
                  </th>
                ))}
                <th className="w-16 px-2.5 py-2 text-center text-[11px] font-bold uppercase tracking-wider">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border-subtle)]">
              {engine.rows.length === 0 ? (
                <tr>
                  <td colSpan={engine.columns.length + 2} className="py-12 text-center text-[var(--color-text-muted)]">
                    <span className="mx-auto mb-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
                      <Plus className="h-4 w-4" />
                    </span>
                    <p className="font-semibold text-xs text-[var(--color-text)]">No charges on this bill yet</p>
                    <p className="mt-0.5 text-[11px]">
                      Press{" "}
                      <kbd className="rounded border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-1 font-mono">
                        {shortcutLabel("chargeAddRow", "modal")}
                      </kbd>{" "}
                      to add the first charge.
                    </p>
                  </td>
                </tr>
              ) : (
                engine.rows.map((row, rowIndex) => (
                  <tr
                    key={row.external_id || rowIndex}
                    className={
                      rowIndex === engine.activeRowIndex
                        ? "bg-[var(--color-accent-soft)]/20 ring-1 ring-inset ring-[var(--color-accent)]/50"
                        : "hover:bg-[var(--color-surface-hover)]"
                    }
                  >
                    <td className="px-2.5 py-2 text-center font-mono text-[11px] text-[var(--color-text-muted)] select-none">
                      {rowIndex + 1}
                    </td>
                    {engine.columns.map((column) => {
                      const isActive = engine.activeRowIndex === rowIndex && engine.activeColumn === column.key;
                      const isEditing = isActive && engine.editing;
                      const head = column.key === "head_code" ? engine.findHead(row.head_code) : null;
                      const text = chargeCellText(row, column.key);
                      return (
                        <td key={column.key} className="px-2 py-1">
                          {isEditing ? (
                            editor(row, rowIndex, column.key)
                          ) : (
                            <div
                              data-cell={`${rowIndex}-${column.key}`}
                              tabIndex={0}
                              onClick={() => cellClick(rowIndex, column.key)}
                              title={head ? `${head.name} · SAC ${head.sac_code || "—"}` : column.hint}
                              className={`truncate rounded-[3px] px-1.5 py-1 ${ALIGN[column.key]} ${
                                MONO_CELLS.includes(column.key) ? "font-mono tabular-nums" : ""
                              } ${
                                isActive
                                  ? "ring-2 ring-inset ring-[var(--color-accent)] bg-[var(--color-accent-soft)]/40 font-bold shadow-2xs"
                                  : ""
                              } ${text ? "text-[var(--color-text)]" : "text-[var(--color-text-muted)] opacity-50"}`}
                            >
                              {text || "—"}
                            </div>
                          )}
                        </td>
                      );
                    })}
                    <td className="px-2 py-1 text-center">
                      <button
                        type="button"
                        onClick={() => {
                          engine.activeRowIndex = rowIndex;
                          engine.deleteActiveRow();
                          bump();
                        }}
                        className="rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-danger-bg)] hover:text-[var(--color-danger-text)] cursor-pointer transition-colors"
                        title={shortcutLabel("chargeDeleteRow", "modal")}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          {/* The permanent add row, painted like the Particulars draft row: an accent '+' line
              pinned under the grid rather than a detached button. */}
          <button
            type="button"
            data-cell-entry="true"
            onClick={() => {
              engine.addRow();
              bump();
            }}
            className="sticky bottom-0 flex w-full items-center gap-2 border-t-2 border-[var(--color-accent)]/40 bg-[var(--color-surface)] px-3.5 py-2 text-left text-xs font-semibold text-[var(--color-accent)] shadow-[0_-2px_8px_rgba(0,0,0,0.06)] hover:bg-[var(--color-surface-hover)]"
          >
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--color-accent-soft)] font-bold text-[var(--color-accent)]">
              <Plus className="h-3 w-3" />
            </span>
            <span>Add charge</span>
            <kbd className="rounded border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-1 text-[10px] font-bold text-[var(--color-text-muted)]">
              {shortcutLabel("chargeAddRow", "modal")}
            </kbd>
          </button>
        </div>

        {problems.length > 0 && (
          <div className="border-t border-status-danger/20 bg-status-danger/5 px-5 py-2 text-[11px] text-status-danger">
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertCircle className="h-3.5 w-3.5" />
              <span>Fix these before applying</span>
            </div>
            <ul className="mt-1 list-inside list-disc space-y-0.5">
              {problems.slice(0, 6).map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          </div>
        )}

        <div
          data-charge-summary="true"
          className="flex flex-wrap items-center justify-between gap-3 border-t border-border-main bg-canvas px-5 py-3 text-[11px] text-text-muted"
        >
          <div className="flex flex-wrap items-center gap-4">
            <span>
              Charges <strong className="font-mono text-text-main tabular-nums">{rupees(totals?.charge_total || 0)}</strong>
              {separateInPayable > 0.004 ? (
                <span
                  className="ml-1"
                  title="This store bills separately-paid charges into the supplier payable"
                >
                  incl. {rupees(separateInPayable)} paid separately
                </span>
              ) : null}
              {totals && totals.separate_charge_total > 0.004 ? (
                <span className="ml-1" title="Paid to someone other than the supplier, so not in the payable">
                  + {rupees(totals.separate_charge_total)} paid separately outside the bill
                </span>
              ) : null}
            </span>
            <span title="What the supplier is owed after these charges">
              Payable{" "}
              <strong className="font-mono text-text-main tabular-nums">{rupees(totals?.grand_total || 0)}</strong>
            </span>
            <span>
              In stock cost <strong className="font-mono text-text-main tabular-nums">{rupees(totals?.landed_cost_addition || 0)}</strong>
            </span>
            <span>
              To expense <strong className="font-mono text-text-main tabular-nums">{rupees(totals?.expense_charge_total || 0)}</strong>
            </span>
            <span>
              Creditable ITC{" "}
              <strong className="font-mono text-text-main tabular-nums">{rupees(totals?.creditable_input_tax_total || 0)}</strong>
            </span>
            <span className="hidden xl:inline">
              {posting} of {engine.rows.length} rows will post ·{" "}
              <kbd className="rounded border border-border-main bg-surface px-1 font-mono">
                {shortcutLabel("chargeApply", "modal")}
              </kbd>
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-btn border border-border-main bg-surface px-3.5 py-2 text-xs font-medium text-text-main hover:bg-canvas"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={apply}
              disabled={problems.length > 0}
              className="flex items-center gap-1.5 rounded-btn bg-accent px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-accent/90 disabled:opacity-50"
            >
              <CheckCircle className="h-3.5 w-3.5" />
              <span>Apply charges</span>
              <kbd className="rounded border border-white/30 px-1 text-[10px] font-bold">
                {shortcutLabel("chargeApply", "modal")}
              </kbd>
            </button>
          </div>
        </div>
      </div>
    </ModalLayer>
  );
};
