import React, { useEffect, useState } from "react";
import { formatINR } from "../ui/format";
import { X, FileClock, Trash2, ArrowRight, RefreshCw } from "lucide-react";
import { purchaseDraftService, type PurchaseDraftItem } from "../../lib/purchases/purchaseDraftService";
import { useModalEscape } from "../../lib/ui/modalEscapeManager";

interface PurchaseDraftsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectDraft: (draft: PurchaseDraftItem) => void;
}

export const PurchaseDraftsModal: React.FC<PurchaseDraftsModalProps> = ({
  isOpen,
  onClose,
  onSelectDraft,
}) => {
  useModalEscape(isOpen, onClose);

  const [drafts, setDrafts] = useState<PurchaseDraftItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      loadDrafts();
    }
  }, [isOpen]);

  const loadDrafts = async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const res = await purchaseDraftService.getAllDrafts();
      setDrafts(res);
    } catch (err) {
      // A pile this machine cannot read is not an empty pile.
      setDrafts([]);
      setLoadError(err instanceof Error ? err.message : "the store did not answer");
    } finally {
      setIsLoading(false);
    }
  };

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setDeleteError(null);
    try {
      await purchaseDraftService.deleteDraft(id);
      setDrafts((prev) => prev.filter((d) => d.id !== id));
    } catch (err) {
      // The row stays: the store still holds it.
      setDeleteError(
        `Could not discard the draft on the store: ${
          err instanceof Error ? err.message : "the store did not answer"
        }`
      );
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
      <div className="w-full max-w-lg rounded bg-surface shadow-2xl border border-line overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5 bg-canvas">
          <div className="flex items-center gap-2">
            <FileClock className="h-5 w-5 text-accent" />
            <h3 className="text-sm font-semibold text-ink">Saved Purchase Drafts</h3>
          </div>
          <button onClick={onClose} className="text-ink-2 hover:text-ink transition-colors">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto p-4 space-y-2">
          {deleteError && (
            <div className="rounded-lg border border-danger-line bg-danger-bg px-3 py-2 text-xs text-danger">
              {deleteError}
            </div>
          )}
          {isLoading ? (
            <div className="flex items-center justify-center py-8 text-ink-3 text-xs">
              <RefreshCw className="h-4 w-4 animate-spin mr-2" />
              <span>Loading drafts...</span>
            </div>
          ) : loadError ? (
            <div className="rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-left">
              <p className="text-xs font-semibold text-danger">
                Could not read the saved drafts from the store.
              </p>
              <p className="mt-1 text-xs text-danger">{loadError}</p>
              <p className="mt-1 text-xs text-danger">
                Nothing is listed because nothing was read — this is not an empty pile.
              </p>
              <button
                onClick={loadDrafts}
                className="mt-2 rounded border border-danger-line bg-surface px-3 py-1 text-xs font-semibold text-danger hover:bg-danger-bg"
              >
                Retry
              </button>
            </div>
          ) : drafts.length === 0 ? (
            <div className="py-12 text-center text-ink-3">
              <FileClock className="mx-auto h-8 w-8 text-ink-3 mb-1" />
              <p className="text-xs font-semibold">No saved drafts found</p>
              <p className="text-xs text-ink-3">Save a draft anytime using F4 while creating a purchase bill</p>
            </div>
          ) : (
            drafts.map((d) => (
              <div
                key={d.id}
                onClick={() => {
                  onSelectDraft(d);
                  onClose();
                }}
                className="group flex items-center justify-between rounded-lg border border-line p-3 hover:border-accent hover:bg-accent-soft cursor-pointer transition-colors"
              >
                <div>
                  <div className="font-semibold text-xs text-ink group-hover:text-accent">
                    {d.title}
                  </div>
                  <div className="text-xs text-ink-3 flex items-center gap-3 mt-1">
                    <span>{d.item_count} Items</span>
                    {d.total_estimate > 0 && <span>Est: {formatINR(d.total_estimate)}</span>}
                    <span>{new Date(d.updated_at).toLocaleDateString()}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={(e) => handleDelete(d.id, e)}
                    className="p-1.5 text-ink-3 hover:text-danger rounded hover:bg-danger-bg"
                    title="Delete Draft"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                  <span className="flex items-center gap-1 text-xs font-semibold text-accent bg-accent-soft px-2.5 py-1 rounded">
                    Load <ArrowRight className="h-3 w-3" />
                  </span>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="border-t border-line bg-surface-subtle px-5 py-3 flex justify-end">
          <button
            onClick={onClose}
            className="rounded border border-line bg-surface px-4 py-1.5 text-xs font-semibold text-ink hover:bg-canvas"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
