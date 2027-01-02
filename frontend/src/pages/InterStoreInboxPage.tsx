import React, { useEffect, useRef, useState } from "react";
import { formatINR } from "../components/ui/format";
import { useNavigate } from "react-router-dom";
import { Inbox, RefreshCw } from "lucide-react";
import {
  isInterStorePending,
  listIncomingDocuments,
  publishPendingIncomingCount,
  type InterStoreIncomingDocument,
} from "../lib/sales/interStoreInboxService";
import { shortcutDispatcher } from "../lib/keyboard/shortcutDispatcher";

type InboxFilter = "all" | "pending" | "needs_mapping" | "posted" | "rejected" | "cancelled";

const FILTERS: Array<{ id: InboxFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "pending", label: "Pending" },
  { id: "needs_mapping", label: "Needs mapping" },
  { id: "posted", label: "Posted" },
  { id: "rejected", label: "Rejected" },
  { id: "cancelled", label: "Cancelled" },
];

const STATUS_STYLES: Record<string, string> = {
  sent: "bg-warn-bg text-warn border-warn-line",
  received: "bg-accent-soft text-accent border-accent",
  in_review: "bg-accent-soft text-accent border-accent",
  accepted: "bg-ok-bg text-ok border-ok-line",
  partially_accepted: "bg-ok-bg text-ok border-ok-line",
  rejected: "bg-danger-bg text-danger border-danger-line",
  posted: "bg-ok-bg text-ok border-ok-line",
  returned: "bg-warn-bg text-warn border-warn-line",
  cancelled: "bg-canvas text-ink-2 border-line",
};

export function interStoreStatusChipClass(status: string): string {
  return STATUS_STYLES[status] ?? "bg-canvas text-ink-2 border-line";
}

export function formatInterStoreAge(sentAt: string | null): string {
  if (!sentAt) return "—";
  const sent = new Date(sentAt).getTime();
  if (!Number.isFinite(sent)) return "—";
  const minutes = Math.max(0, Math.floor((Date.now() - sent) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function matchesFilter(doc: InterStoreIncomingDocument, filter: InboxFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "pending":
      return isInterStorePending(doc.status);
    case "needs_mapping":
      return isInterStorePending(doc.status) && doc.unmapped_lines_count > 0;
    case "posted":
      return doc.status === "posted";
    case "rejected":
      return doc.status === "rejected";
    case "cancelled":
      return doc.status === "cancelled";
  }
}

/**
 * The buyer's inbox: every invoice a linked seller store sent to this store.
 * Opening a row hands over to the review screen, where the mapping and the
 * accept/reject decision live.
 */
export const InterStoreInboxPage: React.FC = () => {
  const navigate = useNavigate();
  const [documents, setDocuments] = useState<InterStoreIncomingDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [focusIndex, setFocusIndex] = useState(0);
  const rowRefs = useRef<Array<HTMLTableRowElement | null>>([]);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await listIncomingDocuments();
      setDocuments(rows);
      publishPendingIncomingCount(rows.filter((doc) => isInterStorePending(doc.status)).length);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The store did not answer.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = documents.filter((doc) => matchesFilter(doc, filter));
  const filteredRef = useRef(filtered);
  filteredRef.current = filtered;

  // Arrow keys walk the register; Enter on the focused row opens the review.
  useEffect(() => {
    const isTyping = (event: unknown) => {
      const target = (event as KeyboardEvent)?.target;
      return (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      );
    };
    const move = (delta: number) => (event: KeyboardEvent | { key: string }) => {
      if (isTyping(event)) return false;
      const count = filteredRef.current.length;
      if (count === 0) return false;
      setFocusIndex((prev) => {
        const next = Math.max(0, Math.min(count - 1, prev + delta));
        rowRefs.current[next]?.focus();
        return next;
      });
      return true;
    };
    return shortcutDispatcher.register({
      id: "inter-store-inbox",
      scope: "interStore",
      handlers: {
        interStoreLineUp: move(-1),
        interStoreLineDown: move(1),
      },
    });
  }, []);

  const openDocument = (doc: InterStoreIncomingDocument) => {
    navigate(`/inter-store/${doc.id}`);
  };

  return (
    <div className="space-y-4 text-xs">
      <div className="page-bar flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Inbox className="h-5 w-5 text-accent" />
          <div>
            <h1 className="text-base font-semibold text-ink">Inter-Store Inbox</h1>
            <p className="text-xs text-ink-3">Invoices sent to this store by linked seller stores</p>
          </div>
        </div>
        <button
          onClick={load}
          className="flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 font-semibold text-ink hover:bg-surface-subtle"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {FILTERS.map((entry) => (
          <button
            key={entry.id}
            onClick={() => {
              setFilter(entry.id);
              setFocusIndex(0);
            }}
            className={`rounded-full border px-3 py-1 font-semibold transition-colors ${
              filter === entry.id
                ? "border-accent bg-accent text-accent-ink"
                : "border-line bg-surface text-ink-2 hover:bg-surface-subtle"
            }`}
          >
            {entry.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="rounded-xl border border-line bg-surface p-8 text-center text-ink-3">
          Loading inbox…
        </div>
      ) : error ? (
        <div role="alert" className="rounded-xl border border-danger-line bg-danger-bg p-6 text-center space-y-3">
          <p className="font-semibold text-danger">{error}</p>
          <button
            onClick={load}
            className="rounded-lg border border-danger-line bg-surface px-4 py-1.5 font-semibold text-danger hover:bg-danger-bg"
          >
            Retry
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface p-10 text-center text-ink-3">
          {documents.length === 0
            ? "No invoices from linked stores yet"
            : "No documents match this filter"}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="app-sheet w-full text-left">
            <thead>
              <tr className="border-b border-line bg-surface-subtle text-xs text-ink-3">
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">Seller store</th>
                <th className="px-3 py-2.5">Invoice</th>
                <th className="px-3 py-2.5">Date</th>
                <th className="px-3 py-2.5 text-right">Grand total</th>
                <th className="px-3 py-2.5 text-right">Lines</th>
                <th className="px-3 py-2.5">Age</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {filtered.map((doc, idx) => (
                <tr
                  key={doc.id}
                  ref={(el) => {
                    rowRefs.current[idx] = el;
                  }}
                  tabIndex={0}
                  role="button"
                  aria-label={`Open ${doc.seller_invoice_number} from ${doc.seller_store?.name ?? "seller"}`}
                  onClick={() => openDocument(doc)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openDocument(doc);
                    }
                  }}
                  onFocus={() => setFocusIndex(idx)}
                  className={`cursor-pointer hover:bg-accent-soft focus:bg-accent-soft focus:outline-none ${
                    idx === focusIndex ? "bg-accent-soft" : ""
                  }`}
                >
                  <td className="px-3 py-2.5">
                    <span
                      className={`inline-block rounded-full border px-2 py-0.5 text-xs font-semibold ${interStoreStatusChipClass(doc.status)}`}
                    >
                      {doc.status.replace(/_/g, " ")}
                    </span>
                    {doc.kind === "return_request" && (
                      <span className="ml-1 inline-block rounded-full border border-warn-line bg-warn-bg px-2 py-0.5 text-xs font-semibold text-warn">
                        return
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 font-semibold text-ink">{doc.seller_store?.name ?? "—"}</td>
                  <td className="px-3 py-2.5 font-mono text-ink">{doc.seller_invoice_number}</td>
                  <td className="px-3 py-2.5 text-ink-2">{doc.seller_invoice_date ?? "—"}</td>
                  <td className="px-3 py-2.5 text-right font-mono font-semibold text-ink">
                    {formatINR(Number(doc.seller_grand_total ?? 0))}
                  </td>
                  <td className="px-3 py-2.5 text-right text-ink-2">
                    {doc.lines_count}
                    {doc.unmapped_lines_count > 0 && (
                      <span className="ml-1 rounded bg-warn-bg px-1.5 py-0.5 text-xs font-semibold text-warn">
                        {doc.unmapped_lines_count} unmapped
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-ink-3">{formatInterStoreAge(doc.sent_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};