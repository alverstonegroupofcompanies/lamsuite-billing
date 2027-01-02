import React, { useState } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Copy, Filter, Edit3, X } from "lucide-react";
import type { ImportPreviewRow, RowAction, EntityDefinition } from "../registry/types";

interface EditablePreviewGridProps {
  rows: ImportPreviewRow[];
  entityDef: EntityDefinition;
  onUpdateRowData: (rowNumber: number, field: string, newValue: any) => void;
  onUpdateRowAction: (rowNumber: number, action: RowAction) => void;
}

export const EditablePreviewGrid: React.FC<EditablePreviewGridProps> = ({
  rows,
  entityDef,
  onUpdateRowData,
  onUpdateRowAction,
}) => {
  const [filterMode, setFilterMode] = useState<"all" | "errors" | "duplicates">("all");
  const [editingCell, setEditingCell] = useState<{ rowNum: number; field: string } | null>(null);
  const [editValue, setEditValue] = useState("");

  const fields = Object.values(entityDef.fields);

  const filteredRows = rows.filter((r) => {
    if (filterMode === "errors") {
      return r.errors.some((e) => e.severity === "error");
    }
    if (filterMode === "duplicates") {
      return Boolean(r.duplicateMatch);
    }
    return true;
  });

  const handleStartEdit = (rowNum: number, field: string, currentVal: any) => {
    setEditingCell({ rowNum, field });
    setEditValue(currentVal !== undefined && currentVal !== null ? String(currentVal) : "");
  };

  const handleCommitEdit = () => {
    if (editingCell) {
      onUpdateRowData(editingCell.rowNum, editingCell.field, editValue);
      setEditingCell(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleCommitEdit();
    } else if (e.key === "Escape") {
      setEditingCell(null);
    }
  };

  return (
    <div className="flex flex-col h-full space-y-2">
      {/* Filter and summary bar */}
      <div className="flex items-center justify-between px-3 py-1.5 bg-canvas rounded-lg text-xs border border-line">
        <div className="flex items-center gap-1.5">
          <Filter className="h-3.5 w-3.5 text-ink-3" />
          <span className="font-semibold text-ink-2">Filter Preview:</span>
          <button
            onClick={() => setFilterMode("all")}
            className={`px-2 py-0.5 rounded font-medium transition-colors ${
              filterMode === "all" ? "bg-accent text-accent-ink" : "bg-surface text-ink hover:bg-surface-hover"
            }`}
          >
            All ({rows.length})
          </button>
          <button
            onClick={() => setFilterMode("errors")}
            className={`px-2 py-0.5 rounded font-medium transition-colors ${
              filterMode === "errors" ? "bg-danger text-accent-ink" : "bg-surface text-danger hover:bg-danger-bg"
            }`}
          >
            Errors ({rows.filter((r) => r.errors.some((e) => e.severity === "error")).length})
          </button>
          <button
            onClick={() => setFilterMode("duplicates")}
            className={`px-2 py-0.5 rounded font-medium transition-colors ${
              filterMode === "duplicates" ? "bg-surface text-ink border border-line" : "bg-surface text-warn hover:bg-warn-bg"
            }`}
          >
            Duplicates ({rows.filter((r) => Boolean(r.duplicateMatch)).length})
          </button>
        </div>
        <div className="text-ink-3 text-xs italic">
          Click any cell to edit inline and re-validate
        </div>
      </div>

      {/* Grid Container */}
      <div className="flex-1 overflow-auto border border-line rounded-lg bg-surface shadow-inner max-h-[360px]">
        <table className="app-sheet w-full border-collapse text-xs text-left">
          <thead className="bg-canvas sticky top-0 z-10 border-b border-line">
            <tr>
              <th className="px-2.5 py-2 w-12 text-center font-semibold text-ink-2 border-r border-line">
                #
              </th>
              <th className="px-2.5 py-2 w-28 font-semibold text-ink-2 border-r border-line">
                Status / Action
              </th>
              {fields.map((f) => (
                <th key={f.key} className="px-3 py-2 font-semibold text-ink border-r border-line whitespace-nowrap">
                  {f.label} {f.required && <span className="text-danger">*</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line-soft font-sans">
            {filteredRows.map((row) => {
              const hasErrors = row.errors.some((e) => e.severity === "error");
              const hasWarnings = row.errors.some((e) => e.severity === "warning");
              const isDuplicate = Boolean(row.duplicateMatch);

              return (
                <tr
                  key={row.rowNumber}
                  className={`hover:bg-surface-subtle transition-colors ${
                    hasErrors ? "bg-danger-bg" : isDuplicate ? "bg-warn-bg" : ""
                  }`}
                >
                  {/* Row Number */}
                  <td className="px-2.5 py-1.5 text-center font-mono text-xs text-ink-3 border-r border-line">
                    {row.rowNumber}
                  </td>

                  {/* Status & Action Selector */}
                  <td className="px-2 py-1.5 border-r border-line whitespace-nowrap">
                    <div className="flex items-center gap-1.5">
                      {hasErrors ? (
                        <div title={row.errors.map((e) => e.message).join("\n")}>
                          <AlertCircle className="h-4 w-4 text-danger shrink-0" />
                        </div>
                      ) : hasWarnings ? (
                        <div title={row.errors.map((e) => e.message).join("\n")}>
                          <AlertTriangle className="h-4 w-4 text-warn shrink-0" />
                        </div>
                      ) : (
                        <CheckCircle2 className="h-4 w-4 text-ok shrink-0" />
                      )}

                      <select
                        value={row.action}
                        onChange={(e) => onUpdateRowAction(row.rowNumber, e.target.value as RowAction)}
                        className={`text-xs font-semibold rounded px-1.5 py-0.5 border focus:outline-none ${
                          row.action === "create"
                            ? "bg-ok-bg text-ok border-ok-line"
                            : row.action === "update"
                            ? "bg-accent-soft text-accent border-accent"
                            : row.action === "merge"
                            ? "bg-accent-soft text-accent border-accent"
                            : row.action === "skip"
                            ? "bg-canvas text-ink-2 border-line"
                            : "bg-danger-bg text-danger border-danger-line"
                        }`}
                      >
                        <option value="create">Create</option>
                        <option value="update">Update</option>
                        <option value="merge">Merge</option>
                        <option value="skip">Skip</option>
                      </select>
                    </div>
                    {isDuplicate && (
                      <div className="text-xs text-warn font-medium truncate max-w-[110px]" title={row.duplicateMatch?.existingSummary}>
                        Dup: {row.duplicateMatch?.existingSummary}
                      </div>
                    )}
                  </td>

                  {/* Data Cells */}
                  {fields.map((f) => {
                    const cellVal = row.data[f.key];
                    const isEditing = editingCell?.rowNum === row.rowNumber && editingCell?.field === f.key;
                    const fieldError = row.errors.find((e) => e.field === f.key);

                    return (
                      <td
                        key={f.key}
                        onClick={() => handleStartEdit(row.rowNumber, f.key, cellVal)}
                        className={`px-3 py-1.5 border-r border-line cursor-pointer relative group ${
                          fieldError?.severity === "error"
                            ? "bg-danger-bg text-danger font-semibold"
                            : fieldError?.severity === "warning"
                            ? "bg-warn-bg text-warn"
                            : "text-ink"
                        }`}
                        title={fieldError ? fieldError.message : "Click to edit"}
                      >
                        {isEditing ? (
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              autoFocus
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              onBlur={handleCommitEdit}
                              onKeyDown={handleKeyDown}
                              className="w-full text-xs bg-surface border border-accent rounded px-1.5 py-0.5 focus:outline-none shadow-xs"
                            />
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingCell(null);
                              }}
                              className="text-ink-3 hover:text-ink-2"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate max-w-[180px]">
                              {cellVal !== undefined && cellVal !== null && cellVal !== ""
                                ? String(cellVal)
                                : <span className="text-ink-3 italic">empty</span>}
                            </span>
                            <Edit3 className="h-2.5 w-2.5 text-ink-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
