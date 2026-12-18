import React from "react";
import { X, Check, RotateCcw, Columns } from "lucide-react";
import type { ReportColumn } from "../types";
import { useModalEscape } from "../../lib/ui/modalEscapeManager";

interface ReportColumnManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  columns: ReportColumn[];
  visibleColumnIds: string[];
  onChangeVisibleColumns: (ids: string[]) => void;
  onResetDefaults: () => void;
}

export const ReportColumnManagerModal: React.FC<ReportColumnManagerModalProps> = ({
  isOpen,
  onClose,
  columns,
  visibleColumnIds,
  onChangeVisibleColumns,
  onResetDefaults,
}) => {
  useModalEscape(isOpen, onClose);

  if (!isOpen) return null;

  const toggleColumn = (id: string, canHide: boolean = true) => {
    if (!canHide) return; // mandatory column
    if (visibleColumnIds.includes(id)) {
      onChangeVisibleColumns(visibleColumnIds.filter((c) => c !== id));
    } else {
      onChangeVisibleColumns([...visibleColumnIds, id]);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
      <div className="bg-surface rounded-xl shadow-2xl max-w-md w-full border border-line overflow-hidden flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-line flex items-center justify-between bg-surface-subtle">
          <div className="flex items-center gap-2">
            <Columns className="w-5 h-5 text-accent" />
            <h3 className="font-semibold text-ink text-sm">Customize Report Columns</h3>
          </div>
          <button
            onClick={onClose}
            className="text-ink-3 hover:text-ink-2 p-1 rounded-md hover:bg-surface-hover transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Column List */}
        <div className="p-4 overflow-y-auto space-y-2 flex-1">
          <p className="text-xs text-ink-3 mb-3">
            Select the columns you want to display on screen, print, and export:
          </p>
          <div className="space-y-1.5">
            {columns.map((col) => {
              const isChecked = visibleColumnIds.includes(col.id);
              const isMandatory = col.canHide === false;

              return (
                <label
                  key={col.id}
                  className={`flex items-center justify-between p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                    isChecked
                      ? "bg-accent-soft border-accent text-ink"
                      : "bg-surface-subtle border-line text-ink-3 hover:bg-canvas"
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      disabled={isMandatory}
                      onChange={() => toggleColumn(col.id, !isMandatory)}
                      className="w-4 h-4 rounded text-accent focus:ring-accent border-line cursor-pointer disabled:opacity-50"
                    />
                    <span className="font-medium">{col.header}</span>
                  </div>
                  {isMandatory && (
                    <span className="text-xs bg-surface-hover text-ink-2 px-1.5 py-0.5 rounded font-medium">
                      Required
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-line bg-surface-subtle flex items-center justify-between">
          <button
            type="button"
            onClick={onResetDefaults}
            className="flex items-center gap-1.5 text-xs text-ink-2 hover:text-ink font-medium px-2 py-1 rounded hover:bg-surface-hover transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Defaults
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-accent hover:bg-accent-hover text-accent-ink text-xs font-semibold rounded-md shadow-xs transition-colors flex items-center gap-1.5"
          >
            <Check className="w-3.5 h-3.5" />
            Apply Changes
          </button>
        </div>
      </div>
    </div>
  );
};
