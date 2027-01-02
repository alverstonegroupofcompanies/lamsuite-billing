import React, { useState, useEffect } from "react";
import { X, History, RotateCcw, CheckCircle, AlertCircle, Calendar, FileText, User } from "lucide-react";
import { transactionalImporter } from "../engine/transactionalImporter";
import { useModalEscape } from "../../ui/modalEscapeManager";

interface ImportHistoryModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ImportHistoryModal: React.FC<ImportHistoryModalProps> = ({ isOpen, onClose }) => {
  useModalEscape(isOpen, onClose);
  const [history, setHistory] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; type: "success" | "error" } | null>(null);

  useEffect(() => {
    if (isOpen) {
      loadHistory();
    }
  }, [isOpen]);

  const loadHistory = async () => {
    setIsLoading(true);
    try {
      const records = await transactionalImporter.getImportHistory();
      setHistory(records);
    } catch (err: any) {
      console.error(err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleRollback = async (batchId: string) => {
    if (!window.confirm(`Are you sure you want to rollback import batch "${batchId}"? This will reverse all created and modified records.`)) {
      return;
    }

    setRevertingId(batchId);
    try {
      const res = await transactionalImporter.rollbackImport(batchId);
      setMessage({
        text: `Successfully rolled back batch ${batchId}. ${res.revertedCount} records were reversed.`,
        type: "success",
      });
      await loadHistory();
    } catch (err: any) {
      setMessage({ text: err?.message || "Rollback failed.", type: "error" });
    } finally {
      setRevertingId(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 select-none">
      <div className="w-full max-w-4xl rounded-2xl bg-surface shadow-2xl border border-line overflow-hidden flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-6 py-4 bg-surface-subtle">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-accent text-accent-ink shadow-xs">
              <History className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-ink">Import History & Audit Trail</h3>
              <p className="text-xs text-ink-3 font-medium">
                Review past batch imports, record counts, and perform one-click rollbacks
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-ink-3 hover:text-ink-2 rounded-lg hover:bg-surface-hover transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Status Message */}
        {message && (
          <div
            className={`px-6 py-2.5 text-xs font-semibold flex items-center gap-2 ${
              message.type === "success" ? "bg-ok-bg text-ok" : "bg-danger-bg text-danger"
            }`}
          >
            {message.type === "success" ? <CheckCircle className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
            <span>{message.text}</span>
          </div>
        )}

        {/* Content Table */}
        <div className="flex-1 overflow-auto p-6">
          {isLoading ? (
            <div className="py-12 text-center text-xs text-ink-3">Loading audit history...</div>
          ) : history.length === 0 ? (
            <div className="py-12 text-center text-xs text-ink-3 italic">No import history found.</div>
          ) : (
            <div className="border border-line rounded-xl overflow-hidden shadow-xs">
              <table className="app-sheet w-full text-left text-xs border-collapse">
                <thead className="bg-surface-subtle border-b border-line font-semibold text-ink">
                  <tr>
                    <th className="px-4 py-2.5">Date & Time</th>
                    <th className="px-4 py-2.5">Entity / Type</th>
                    <th className="px-4 py-2.5">File Name</th>
                    <th className="px-4 py-2.5 text-center">Created</th>
                    <th className="px-4 py-2.5 text-center">Updated</th>
                    <th className="px-4 py-2.5 text-center">Skipped</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {history.map((item) => (
                    <tr key={item.id} className="hover:bg-surface-subtle transition-colors">
                      <td className="px-4 py-2.5 text-ink-2 font-mono text-xs">
                        {new Date(item.created_at).toLocaleString("en-IN")}
                      </td>
                      <td className="px-4 py-2.5 font-semibold text-ink capitalize">
                        {item.entity_type}
                      </td>
                      <td className="px-4 py-2.5 text-ink-2 truncate max-w-[180px]" title={item.file_name}>
                        {item.file_name}
                      </td>
                      <td className="px-4 py-2.5 text-center font-semibold text-ok">
                        {item.created_count}
                      </td>
                      <td className="px-4 py-2.5 text-center font-semibold text-accent">
                        {item.updated_count}
                      </td>
                      <td className="px-4 py-2.5 text-center text-ink-3">
                        {item.skipped_count}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${
                            item.status === "completed"
                              ? "bg-ok-bg text-ok"
                              : item.status === "rolled_back"
                              ? "bg-surface-hover text-ink"
                              : "bg-danger-bg text-danger"
                          }`}
                        >
                          {item.status.toUpperCase()}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {item.status === "completed" ? (
                          <button
                            onClick={() => handleRollback(item.id)}
                            disabled={revertingId === item.id}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-canvas hover:bg-danger-bg text-ink hover:text-danger border border-line font-semibold text-xs transition-colors"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>{revertingId === item.id ? "Reverting..." : "Undo"}</span>
                          </button>
                        ) : (
                          <span className="text-xs text-ink-3 italic">Reverted</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-line bg-surface-subtle px-6 py-3 flex justify-end">
          <button
            onClick={onClose}
            className="rounded-lg border border-line bg-surface px-4 py-1.5 text-xs font-semibold text-ink hover:bg-canvas"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
