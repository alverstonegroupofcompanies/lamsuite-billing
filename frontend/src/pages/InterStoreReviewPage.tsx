import React, { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, AlertTriangle, CheckCircle2, Link2, RefreshCw, XCircle } from "lucide-react";
import {
  decideDocument,
  getIncomingDocument,
  getPurchasePayload,
  interStoreLineBaseUnits,
  isInterStorePending,
  type InterStoreDocumentLine,
  type InterStoreIncomingDocument,
  type InterStorePurchasePayload,
} from "../lib/sales/interStoreInboxService";
import { ServerRefusal } from "../lib/data/transport";
import { shortcutDispatcher } from "../lib/keyboard/shortcutDispatcher";
import { useModalEscape } from "../lib/ui/modalEscapeManager";
import { LineMappingModal } from "../components/interstore/LineMappingModal";
import { interStoreStatusChipClass } from "./InterStoreInboxPage";

interface LineEdit {
  accepted: string;
  reason: string;
}

function money(value: number | null | undefined): string {
  return `₹${Number(value ?? 0).toFixed(2)}`;
}

function differenceLabel(paise: number): string {
  const rupees = Math.abs(paise) / 100;
  return `Difference: ${paise < 0 ? "-" : ""}₹${rupees.toFixed(2)}`;
}

const SOURCE_LABELS: Record<string, string> = {
  saved: "saved",
  barcode: "barcode",
  hsn_name: "HSN+name",
  manual: "manual",
};

/**
 * The buyer's review of one incoming inter-store document: the seller's line
 * snapshot, this store's product mapping, the accept/reject decision in base
 * units, and the server's own totals comparison for the purchase it will file.
 */
export const InterStoreReviewPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [document_, setDocument] = useState<InterStoreIncomingDocument | null>(null);
  const [lines, setLines] = useState<InterStoreDocumentLine[]>([]);
  const [payload, setPayload] = useState<InterStorePurchasePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [selectedLine, setSelectedLine] = useState(0);
  const [mappingLine, setMappingLine] = useState<InterStoreDocumentLine | null>(null);
  const [isRejectOpen, setIsRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [overallReason, setOverallReason] = useState("");
  const [edits, setEdits] = useState<Record<number, LineEdit>>({});

  useModalEscape(isRejectOpen, () => setIsRejectOpen(false));

  const showNotice = (message: string) => {
    setNotice(message);
    setTimeout(() => setNotice(null), 3500);
  };

  const initEdits = (rows: InterStoreDocumentLine[]) => {
    const next: Record<number, LineEdit> = {};
    for (const line of rows) {
      next[line.id] = {
        accepted: String(line.accepted_qty ?? interStoreLineBaseUnits(line)),
        reason: line.reject_reason ?? "",
      };
    }
    setEdits(next);
  };

  const refreshPayload = () => {
    if (!id) return;
    getPurchasePayload(id)
      .then(setPayload)
      .catch(() => setPayload(null));
  };

  const load = async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const res = await getIncomingDocument(id);
      setDocument(res.document);
      setLines(res.lines);
      initEdits(res.lines);
      refreshPayload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The store did not answer.");
    } finally {
      setLoading(false);
    }
  };

  const refresh = async () => {
    if (!id) return;
    try {
      const res = await getIncomingDocument(id);
      setDocument(res.document);
      setLines(res.lines);
      initEdits(res.lines);
      refreshPayload();
    } catch {
      // The decision itself already answered; a failed re-read keeps the last view.
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const unmappedLines = lines.filter((line) => !line.buyer_product_id);
  const status = document_?.status ?? "";
  const canDecide = isInterStorePending(status);
  const canCreatePurchase = status === "accepted" || status === "partially_accepted";

  const handleAcceptAll = async () => {
    if (!id || busy) return;
    setBusy(true);
    setDecisionError(null);
    try {
      const doc = await decideDocument(id, { decision: "accept_all" });
      setDocument(doc);
      showNotice("Accepted all lines.");
      await refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : "The store did not answer.";
      if (err instanceof ServerRefusal && err.status === 422 && unmappedLines.length > 0) {
        setDecisionError(`${message} Unmapped lines: ${unmappedLines.map((l) => l.seller_product_name).join(", ")}`);
      } else {
        setDecisionError(message);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRejectConfirm = async () => {
    if (!id || busy) return;
    const reason = rejectReason.trim();
    if (!reason) {
      setRejectError("A reason is required to reject this document.");
      return;
    }
    setBusy(true);
    setRejectError(null);
    try {
      const doc = await decideDocument(id, { decision: "reject", reason });
      setDocument(doc);
      setIsRejectOpen(false);
      setRejectReason("");
      showNotice("Document rejected.");
      await refresh();
    } catch (err) {
      setRejectError(err instanceof Error ? err.message : "The store did not answer.");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDecision = async () => {
    if (!id || busy) return;
    setDecisionError(null);
    const overall = overallReason.trim();
    const decisionLines: Array<{ line_id: number; accepted_qty: number; reject_reason?: string }> = [];
    for (const [index, line] of lines.entries()) {
      const base = interStoreLineBaseUnits(line);
      const edit = edits[line.id] ?? { accepted: String(base), reason: "" };
      const accepted = Number(edit.accepted);
      if (!Number.isFinite(accepted) || accepted < 0 || accepted > base) {
        setDecisionError(`Line ${index + 1}: accepted quantity must be between 0 and ${base} base units.`);
        return;
      }
      const reduced = accepted < base;
      const reason = edit.reason.trim() || overall;
      if (reduced && !reason) {
        setDecisionError(
          `Line ${index + 1} (${line.seller_product_name}): a reason is required for the refused quantity — per line or overall.`
        );
        return;
      }
      decisionLines.push({
        line_id: line.id,
        accepted_qty: accepted,
        reject_reason: reduced ? reason : undefined,
      });
    }
    setBusy(true);
    try {
      const doc = await decideDocument(id, {
        decision: "partial",
        reason: overall || undefined,
        lines: decisionLines,
      });
      setDocument(doc);
      showNotice("Decision saved.");
      await refresh();
    } catch (err) {
      setDecisionError(err instanceof Error ? err.message : "The store did not answer.");
    } finally {
      setBusy(false);
    }
  };

  const openMapping = (index: number) => {
    const line = lines[index];
    if (line) setMappingLine(line);
  };

  // Keyboard-first: the review screen owns the interStore scope while no popup
  // is open. Plain arrows/Enter hand the key back while a cell is being typed.
  const canCreatePurchaseRef = useRef(false);
  canCreatePurchaseRef.current = canCreatePurchase;
  const actionsRef = useRef({
    handleAcceptAll,
    handleSaveDecision,
    createPurchase: () => {},
    openMapping,
    selectedLine,
    lineCount: lines.length,
    popupOpen: Boolean(mappingLine) || isRejectOpen,
  });
  actionsRef.current = {
    handleAcceptAll,
    handleSaveDecision,
    createPurchase: () => createPurchase(),
    openMapping,
    selectedLine,
    lineCount: lines.length,
    popupOpen: Boolean(mappingLine) || isRejectOpen,
  };

  useEffect(() => {
    const isTyping = (event: unknown) => {
      const target = (event as KeyboardEvent)?.target;
      return (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLButtonElement
      );
    };
    return shortcutDispatcher.register({
      id: "inter-store-review",
      scope: "interStore",
      isActive: () => !actionsRef.current.popupOpen,
      handlers: {
        interStoreAcceptAll: () => {
          actionsRef.current.handleAcceptAll();
          return true;
        },
        interStoreReject: () => {
          setIsRejectOpen(true);
          return true;
        },
        interStoreSaveDecision: () => {
          actionsRef.current.handleSaveDecision();
          return true;
        },
        interStoreMapLine: (event) => {
          if (isTyping(event)) return false;
          actionsRef.current.openMapping(actionsRef.current.selectedLine);
          return true;
        },
        interStoreCreatePurchase: () => {
          if (!canCreatePurchaseRef.current) return false;
          actionsRef.current.createPurchase();
          return true;
        },
        interStoreLineUp: (event) => {
          if (isTyping(event)) return false;
          setSelectedLine((prev) => Math.max(0, prev - 1));
          return true;
        },
        interStoreLineDown: (event) => {
          if (isTyping(event)) return false;
          setSelectedLine((prev) => Math.min(actionsRef.current.lineCount - 1, prev + 1));
          return true;
        },
      },
    });
  }, []);

  /** One step: accept every line, then open the purchase entry for this document. */
  const acceptAndCreatePurchase = async () => {
    if (!id || busy) return;
    setBusy(true);
    setDecisionError(null);
    try {
      await decideDocument(id, { decision: "accept_all" });
      createPurchase();
    } catch (err) {
      setDecisionError(err instanceof Error ? err.message : "The store did not accept the document.");
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const createPurchase = () => {
    if (!document_) return;
    // The purchase-entry prefill reads this handoff on the purchases screen.
    navigate(`/purchases?inter_store=${document_.id}`, { state: { interStoreDocumentId: document_.id } });
  };

  if (loading) {
    return <div className="rounded-xl border border-line bg-surface p-8 text-center text-xs text-ink-3">Loading document…</div>;
  }

  if (error || !document_) {
    return (
      <div role="alert" className="rounded-xl border border-danger-line bg-danger-bg p-6 text-center text-xs space-y-3">
        <p className="font-semibold text-danger">{error ?? "Document not found."}</p>
        <button onClick={load} className="rounded-lg border border-danger-line bg-surface px-4 py-1.5 font-semibold text-danger hover:bg-danger-bg">
          Retry
        </button>
      </div>
    );
  }

  const preview = payload?.buyer_preview ?? null;

  return (
    <div data-enter-scope className="space-y-4 text-xs">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            onClick={() => navigate("/inter-store")}
            aria-label="Back to inbox"
            className="rounded-lg border border-line bg-surface p-1.5 text-ink-2 hover:bg-surface-subtle"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <h1 className="text-base font-semibold text-ink">
              {document_.seller_invoice_number}
              <span className={`ml-2 inline-block rounded-full border px-2 py-0.5 text-xs font-semibold align-middle ${interStoreStatusChipClass(status)}`}>
                {status.replace(/_/g, " ")}
              </span>
            </h1>
            <p className="text-xs text-ink-3">
              From {document_.seller_store?.name ?? "seller"} · {document_.seller_invoice_date ?? "—"} · Seller total {money(document_.seller_grand_total)}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={refresh}
            className="flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 font-semibold text-ink hover:bg-surface-subtle"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          {canDecide && (
            <button
              onClick={acceptAndCreatePurchase}
              disabled={busy}
              title="Accept every line and open the purchase"
              className="rounded-lg bg-accent px-4 py-1.5 font-semibold text-accent-ink shadow-xs hover:bg-accent-hover disabled:opacity-50"
            >
              Accept &amp; create purchase
            </button>
          )}
          {canCreatePurchase && (
            <button
              onClick={createPurchase}
              title="Create purchase (Alt+P)"
              className="rounded-lg bg-surface px-4 py-1.5 font-semibold text-ink shadow-xs hover:bg-surface-hover border border-line"
            >
              Create purchase
            </button>
          )}
        </div>
      </div>

      {document_.kind === "return_request" && (
        <div className="rounded-xl border border-warn-line bg-warn-bg p-3 font-semibold text-warn">
          Return requested by seller — reason: {document_.cancel_reason ?? "—"}
        </div>
      )}

      {notice && (
        <div className="flex items-center gap-2 rounded-xl border border-ok-line bg-ok-bg p-3 font-semibold text-ok">
          <CheckCircle2 className="h-4 w-4" />
          {notice}
        </div>
      )}

      {decisionError && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-danger-line bg-danger-bg p-3 text-danger">
          <XCircle className="h-4 w-4 shrink-0" />
          <span>{decisionError}</span>
        </div>
      )}

      {document_.reject_reason && (
        <div className="rounded-xl border border-danger-line bg-danger-bg p-3 text-danger">
          Rejected — reason: {document_.reject_reason}
        </div>
      )}

      {/* Lines */}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="app-sheet w-full text-left">
          <thead>
            <tr className="border-b border-line bg-surface-subtle text-xs text-ink-3">
              <th className="px-2 py-2.5">#</th>
              <th className="px-2 py-2.5">Seller product</th>
              <th className="px-2 py-2.5">Batch / Expiry</th>
              <th className="px-2 py-2.5 text-right">Packs + Free</th>
              <th className="px-2 py-2.5 text-right">Loose + Free</th>
              <th className="px-2 py-2.5 text-right">Rate</th>
              <th className="px-2 py-2.5 text-right">Disc</th>
              <th className="px-2 py-2.5 text-right">GST%</th>
              <th className="px-2 py-2.5 text-right">Taxable</th>
              <th className="px-2 py-2.5 text-right">Tax</th>
              <th className="px-2 py-2.5 text-right">Total</th>
              <th className="px-2 py-2.5">Buyer product</th>
              <th className="px-2 py-2.5 text-right">Accepted (base)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-soft">
            {lines.map((line, idx) => {
              const base = interStoreLineBaseUnits(line);
              const edit = edits[line.id] ?? { accepted: String(base), reason: "" };
              const accepted = Number(edit.accepted);
              const reduced = Number.isFinite(accepted) && accepted < base;
              return (
                <tr
                  key={line.id}
                  onClick={() => setSelectedLine(idx)}
                  className={`align-top cursor-pointer ${idx === selectedLine ? "bg-accent-soft" : "hover:bg-surface-subtle"}`}
                >
                  <td className="px-2 py-2.5 text-ink-3">{idx + 1}</td>
                  <td className="px-2 py-2.5">
                    <div className="font-semibold text-ink">{line.seller_product_name}</div>
                    <div className="text-xs text-ink-3 font-mono">
                      {line.seller_barcode ?? "—"}
                      {line.seller_hsn ? ` · HSN ${line.seller_hsn}` : ""}
                    </div>
                  </td>
                  <td className="px-2 py-2.5 text-ink-2">
                    {line.batch_no ?? "—"}
                    <div className="text-xs text-ink-3">{line.expiry_date ?? ""}</div>
                  </td>
                  <td className="px-2 py-2.5 text-right font-mono text-ink">
                    {line.qty} + {line.free_qty}
                  </td>
                  <td className="px-2 py-2.5 text-right font-mono text-ink">
                    {line.loose_qty} + {line.free_loose_qty}
                  </td>
                  <td className="px-2 py-2.5 text-right font-mono text-ink">{money(line.unit_price)}</td>
                  <td className="px-2 py-2.5 text-right font-mono text-ink-2">
                    {line.discount_percent ? `${line.discount_percent}%` : money(line.discount_amount)}
                  </td>
                  <td className="px-2 py-2.5 text-right font-mono text-ink-2">{line.gst_percent}%</td>
                  <td className="px-2 py-2.5 text-right font-mono text-ink">{money(line.taxable_amount)}</td>
                  <td className="px-2 py-2.5 text-right font-mono text-ink-2">{money(line.tax_amount)}</td>
                  <td className="px-2 py-2.5 text-right font-mono font-semibold text-ink">{money(line.total_amount)}</td>
                  <td className="px-2 py-2.5">
                    {line.buyer_product ? (
                      <div>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedLine(idx);
                            setMappingLine(line);
                          }}
                          className="text-left font-semibold text-accent hover:underline"
                        >
                          {line.buyer_product.name}
                        </button>
                        <div className="text-xs text-ink-3 font-mono">
                          {line.buyer_product.barcode ?? "—"} · pack of {line.buyer_product.units_per_pack}
                        </div>
                        {line.mapping_source && (
                          <span className="mt-0.5 inline-block rounded bg-canvas border border-line px-1.5 py-0.5 text-xs font-semibold uppercase text-ink-3">
                            {SOURCE_LABELS[line.mapping_source] ?? line.mapping_source}
                          </span>
                        )}
                        {line.conversion_note && (
                          <div className="text-xs text-ink-3 italic">{line.conversion_note}</div>
                        )}
                      </div>
                    ) : (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedLine(idx);
                          setMappingLine(line);
                        }}
                        className="flex items-center gap-1 rounded-lg border border-warn-line bg-warn-bg px-2.5 py-1 font-semibold text-warn hover:bg-warn-bg"
                      >
                        <Link2 className="h-3 w-3" />
                        Unmapped — map product
                      </button>
                    )}
                  </td>
                  <td className="px-2 py-2.5 text-right">
                    <input
                      type="number"
                      min={0}
                      max={base}
                      aria-label={`Accepted base units for ${line.seller_product_name}`}
                      value={edit.accepted}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        setEdits((prev) => ({
                          ...prev,
                          [line.id]: { ...edit, accepted: e.target.value },
                        }))
                      }
                      disabled={!canDecide}
                      className="w-20 rounded border border-line px-2 py-1 text-right font-mono text-xs focus:border-accent focus:outline-none disabled:bg-surface-subtle disabled:text-ink-3"
                    />
                    <div className="text-xs text-ink-3">of {base}</div>
                    {reduced && (
                      <input
                        type="text"
                        aria-label={`Refusal reason for ${line.seller_product_name}`}
                        placeholder="Refusal reason"
                        value={edit.reason}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          setEdits((prev) => ({
                            ...prev,
                            [line.id]: { ...edit, reason: e.target.value },
                          }))
                        }
                        disabled={!canDecide}
                        className="mt-1 w-32 rounded border border-warn-line px-2 py-1 text-xs focus:border-accent focus:outline-none disabled:bg-surface-subtle"
                      />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Decision controls */}
      {canDecide && (
        <div className="rounded-xl border border-line bg-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleAcceptAll}
              disabled={busy}
              title="Accept all lines (Alt+A)"
              className="rounded-lg bg-surface px-4 py-2 font-semibold text-ink shadow-xs hover:bg-surface-hover disabled:opacity-50 border border-line"
            >
              Accept all
            </button>
            <button
              onClick={() => setIsRejectOpen(true)}
              disabled={busy}
              title="Reject document (Alt+X)"
              className="rounded-lg border border-danger-line bg-danger-bg px-4 py-2 font-semibold text-danger hover:bg-danger-bg disabled:opacity-50"
            >
              Reject
            </button>
            <button data-enter-primary
              onClick={handleSaveDecision}
              disabled={busy}
              title="Save partial decision (Ctrl+Enter)"
              className="rounded-lg bg-accent px-4 py-2 font-semibold text-accent-ink shadow-xs hover:bg-accent-hover disabled:opacity-50"
            >
              Save decision
            </button>
            {unmappedLines.length > 0 && (
              <span className="text-xs font-semibold text-warn">
                {unmappedLines.length} line{unmappedLines.length > 1 ? "s" : ""} unmapped — accept all will be refused until every line is mapped.
              </span>
            )}
          </div>
          <div>
            <label htmlFor="inter-store-overall-reason" className="font-semibold text-ink block mb-1">
              Overall reason (covers refused quantities without a per-line reason)
            </label>
            <input
              id="inter-store-overall-reason"
              type="text"
              value={overallReason}
              onChange={(e) => setOverallReason(e.target.value)}
              placeholder="e.g. short supply, damaged stock"
              className="w-full max-w-lg rounded border border-line px-3 py-2 text-xs focus:border-accent focus:outline-none"
            />
          </div>
        </div>
      )}

      {/* Totals comparison, from the server's purchase payload */}
      {payload && (
        <div className="rounded-xl border border-line bg-surface p-4 space-y-3">
          <h2 className="text-xs font-semibold text-ink-3">Totals comparison</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-line bg-surface-subtle p-3">
              <div className="text-xs uppercase text-ink-3">Seller invoice</div>
              <div className="text-lg font-semibold font-mono text-ink">{money(payload.seller_totals.grand_total)}</div>
              <div className="text-xs text-ink-3">
                Subtotal {money(payload.seller_totals.subtotal)} · Tax {money(payload.seller_totals.tax_total)}
              </div>
            </div>
            <div className="rounded-lg border border-line bg-surface-subtle p-3">
              <div className="text-xs uppercase text-ink-3">Buyer purchase preview</div>
              <div className="text-lg font-semibold font-mono text-ink">
                {preview ? money(preview.grand_total) : "—"}
              </div>
              {preview && (
                <div className="text-xs text-ink-3">
                  {preview.is_interstate
                    ? `IGST ${money(preview.igst_total)}`
                    : `CGST ${money(preview.cgst_total)} · SGST ${money(preview.sgst_total)}`}
                  {preview.round_off ? ` · Round-off ${money(preview.round_off)}` : ""}
                </div>
              )}
            </div>
            <div
              className={`rounded-lg border p-3 ${
                payload.mismatch_paise === 0
                  ? "border-ok-line bg-ok-bg"
                  : "border-warn-line bg-warn-bg"
              }`}
            >
              <div className="text-xs uppercase text-ink-3">Match</div>
              <div className={`text-sm font-semibold ${payload.mismatch_paise === 0 ? "text-ok" : "text-warn"}`}>
                {payload.mismatch_paise === 0 ? "Matches the sales invoice" : differenceLabel(payload.mismatch_paise)}
              </div>
            </div>
          </div>

          {payload.mismatch_reason_required && (
            <div className="flex items-start gap-2 rounded-lg border border-warn-line bg-warn-bg p-2.5 text-warn">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>A mismatch reason will be required when posting this purchase.</span>
            </div>
          )}

          {payload.missing_charge_heads.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg border border-danger-line bg-danger-bg p-2.5 text-danger">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                Create these charge heads in Masters before posting: {payload.missing_charge_heads.join(", ")}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Mapping popup */}
      {mappingLine && (
        <LineMappingModal
          documentId={document_.id}
          line={mappingLine}
          onClose={() => setMappingLine(null)}
          onMapped={(result) => {
            setDocument(result.document);
            setLines(result.lines);
            initEdits(result.lines);
            refreshPayload();
            showNotice(`Mapped ${mappingLine.seller_product_name}.`);
          }}
        />
      )}

      {/* Reject dialog */}
      {isRejectOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4" aria-label="Reject document">
          <div className="w-full max-w-md rounded-xl bg-surface shadow-2xl border border-line overflow-hidden text-xs">
            <div className="border-b border-line px-5 py-3.5 bg-danger-bg">
              <h3 className="text-sm font-semibold text-danger">Reject {document_.seller_invoice_number}</h3>
            </div>
            <div className="p-5 space-y-3">
              {rejectError && (
                <div role="alert" className="rounded-lg bg-danger-bg p-2.5 text-danger border border-danger-line">
                  {rejectError}
                </div>
              )}
              <div>
                <label htmlFor="inter-store-reject-reason" className="font-semibold text-ink block mb-1">
                  Reason (required)
                </label>
                <textarea
                  id="inter-store-reject-reason"
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  rows={3}
                  autoFocus
                  className="w-full rounded border border-line px-3 py-2 text-xs focus:border-danger focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-line">
                <button
                  onClick={() => setIsRejectOpen(false)}
                  className="rounded-lg border border-line bg-surface px-4 py-2 font-semibold text-ink hover:bg-surface-subtle"
                >
                  Cancel
                </button>
                <button
                  onClick={handleRejectConfirm}
                  disabled={busy}
                  className="rounded-lg bg-danger px-4 py-2 font-semibold text-accent-ink shadow-xs hover:bg-danger disabled:opacity-50"
                >
                  Reject document
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};