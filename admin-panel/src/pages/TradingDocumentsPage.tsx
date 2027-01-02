import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api, downloadFile } from "../services/api";
import { useAuth } from "../context/AuthContext";
import { ConfirmModal } from "../components/ConfirmModal";
import { downloadCsv } from "../utils/csv";
import { AlertCircle, Download, RefreshCw, X } from "lucide-react";
import type { TradingLink } from "./TradingLinksPage";

/** IST-004/005: every inter-store document, the pair reconciliation and the period report. */

const STATUSES = ["sent", "received", "in_review", "accepted", "partially_accepted", "rejected", "posted", "returned", "cancelled"];

interface StoreRef { id: number; name: string }
interface DocumentRow {
  id: number;
  kind: string;
  status: string;
  link_id: number;
  seller_invoice_number: string | null;
  seller_invoice_date?: string | null;
  seller_grand_total: number | string | null;
  buyer_purchase_number: string | null;
  buyer_grand_total: number | string | null;
  mismatch_paise: number | null;
  mismatch_reason?: string | null;
  sent_at: string | null;
  lines_count?: number;
  unmapped_lines_count?: number;
  link?: { id: number; seller_store?: StoreRef | null; buyer_store?: StoreRef | null };
}
interface AuditRow { id: number; action: string; created_at: string; user?: { name?: string } | null; user_id?: number | null; new_values?: unknown }
interface ReconRow {
  link_id: number;
  seller_store?: StoreRef | null;
  buyer_store?: StoreRef | null;
  counts: Record<string, number>;
  pending_documents_count: number;
  seller_grand_total: number;
  buyer_grand_total: number;
  mismatch_paise_total: number;
}
interface ReportPair {
  link_id: number;
  seller_store?: StoreRef | null;
  buyer_store?: StoreRef | null;
  documents_count: number;
  posted_count: number;
  pending_count: number;
  rejected_count: number;
  cancelled_count: number;
  seller_grand_total: number;
  buyer_grand_total: number;
  cgst_total: number;
  sgst_total: number;
  igst_total: number;
  mismatch_paise_total: number;
}

const money = (v: number | string | null | undefined) => `₹${Number(v ?? 0).toFixed(2)}`;
const paise = (p: number | null | undefined) => (p === null || p === undefined ? "—" : p === 0 ? "Matches" : `${p > 0 ? "+" : "−"}₹${(Math.abs(p) / 100).toFixed(2)}`);
const ageOf = (iso: string | null) => {
  if (!iso) return "—";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  return days <= 0 ? "today" : `${days}d`;
};
const pairLabel = (a?: StoreRef | null, b?: StoreRef | null) => `${a?.name ?? "?"} → ${b?.name ?? "?"}`;
const newKey = () => `adm_post_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

const STATUS_STYLE: Record<string, string> = {
  posted: "bg-emerald-100 text-emerald-700",
  rejected: "bg-red-100 text-red-700",
  cancelled: "bg-slate-200 text-slate-600",
  returned: "bg-purple-100 text-purple-700",
};

const inputCls = "px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white text-xs";

const Banner: React.FC<{ message: string }> = ({ message }) => (
  <div role="alert" className="p-3 rounded-xl text-xs flex items-center gap-2.5 bg-red-50 text-red-800 border border-red-300">
    <AlertCircle className="w-4 h-4 shrink-0" />
    <span className="font-medium">{message}</span>
  </div>
);

export const TradingDocumentsPage: React.FC = () => {
  const { hasPermission } = useAuth();
  const [tab, setTab] = useState<"documents" | "reconciliation" | "report">("documents");
  const [links, setLinks] = useState<TradingLink[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [filters, setFilters] = useState({ link_id: "", status: "", from: "", to: "", search: "" });
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selected, setSelected] = useState<DocumentRow | null>(null);
  const [audits, setAudits] = useState<AuditRow[]>([]);

  const [action, setAction] = useState<null | { kind: "cancel" | "post" | "reassign" | "reject"; doc: DocumentRow }>(null);
  const [reassignTo, setReassignTo] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);
  const [postKey, setPostKey] = useState(newKey);

  const [recon, setRecon] = useState<ReconRow[]>([]);
  const [report, setReport] = useState<{ period: { from: string; to: string }; pairs: ReportPair[] } | null>(null);
  const [period, setPeriod] = useState(() => {
    const now = new Date();
    return { from: new Date(now.getFullYear(), now.getMonth(), 1).toLocaleDateString("en-CA"), to: now.toLocaleDateString("en-CA") };
  });

  const query = useMemo(() => {
    const q: Record<string, string> = {};
    Object.entries(filters).forEach(([k, v]) => { if (v) q[k] = v; });
    return q;
  }, [filters]);

  const loadDocuments = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.get<{ documents: DocumentRow[] }>("/admin/trading/documents", query);
      setDocuments(res.documents || []);
    } catch (err: any) {
      setError(err?.message || "Failed to load documents.");
    } finally {
      setIsLoading(false);
    }
  }, [query]);

  useEffect(() => { void loadDocuments(); }, [loadDocuments]);
  useEffect(() => {
    api.get<{ links: TradingLink[] }>("/admin/trading/links").then((r) => setLinks(r.links || [])).catch(() => {});
  }, []);

  useEffect(() => {
    if (tab === "reconciliation") {
      api.get<{ links: ReconRow[] }>("/admin/trading/reconciliation").then((r) => setRecon(r.links || [])).catch((e) => setError(e?.message || "Failed to load reconciliation."));
    }
  }, [tab]);

  const loadReport = async () => {
    setError(null);
    try {
      setReport(await api.get("/admin/reports/inter-store", { from: period.from, to: period.to, ...(filters.link_id ? { link_id: filters.link_id } : {}) }));
    } catch (err: any) {
      setError(err?.message || "Failed to run the report.");
    }
  };
  useEffect(() => { if (tab === "report") void loadReport(); /* eslint-disable-next-line */ }, [tab]);

  const open = async (doc: DocumentRow) => {
    setSelected(doc);
    setAudits([]);
    setActionNote(null);
    try {
      const res = await api.get<{ document: DocumentRow; audits: AuditRow[] }>(`/admin/trading/documents/${doc.id}`);
      setSelected(res.document ? { ...doc, ...res.document } : doc);
      setAudits(res.audits || []);
    } catch (err: any) {
      setError(err?.message || "Failed to open the document.");
    }
  };

  const canEdit = hasPermission("trading", "edit");
  const finished = (d: DocumentRow) => ["posted", "returned"].includes(d.status);

  const canPost = hasPermission("trading", "post");
  const isPending = (d: DocumentRow) => ["sent", "received", "in_review"].includes(d.status);
  const isAccepted = (d: DocumentRow) => ["accepted", "partially_accepted"].includes(d.status);

  /** Status change: accept every line, or refuse the document. */
  const decide = async (doc: DocumentRow, decision: "accept_all" | "reject", reason?: string, thenPost = false) => {
    setActionError(null);
    try {
      await api.post(`/admin/trading/documents/${doc.id}/decide`, { decision, ...(reason ? { reason } : {}) });
      setActionNote(decision === "accept_all" ? `Accepted ${doc.seller_invoice_number ?? doc.id}.` : `Rejected ${doc.seller_invoice_number ?? doc.id}.`);
      setAction(null);
      await loadDocuments();
      await open(doc);
      if (thenPost) setAction({ kind: "post", doc: { ...doc, status: "accepted" } });
    } catch (err: any) {
      setActionError(err?.message || "Failed to change the status.");
    }
  };

  const run = async (doc: DocumentRow, kind: "resend" | "cancel" | "reassign" | "post", body: Record<string, unknown> = {}) => {
    setActionError(null);
    try {
      await api.post(`/admin/trading/documents/${doc.id}/${kind}`, kind === "post" ? { ...body, idempotency_key: postKey } : body);
      setActionNote(`${kind === "post" ? "Posted" : kind[0].toUpperCase() + kind.slice(1) + (kind.endsWith("l") ? "led" : "ed")} ${doc.seller_invoice_number ?? doc.id}.`);
      if (kind === "post") setPostKey(newKey());
      setAction(null);
      await loadDocuments();
      await open(doc);
    } catch (err: any) {
      setActionError(err?.message || `Failed to ${kind}.`);
    }
  };

  const exportCsv = () => {
    const qs = new URLSearchParams({ ...query, export: "true" }).toString();
    void downloadFile(`/admin/trading/documents?${qs}`, "inter-store-documents.csv");
  };

  const buyerLinks = selected ? links.filter((l) => l.status === "active" && l.seller_store_id === selected.link?.seller_store?.id && l.id !== selected.link_id) : [];

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-900 dark:text-white">Inter-Store Documents</h1>
          <p className="text-slate-500 dark:text-slate-400">Every invoice sent between linked stores, where it stands and whether the two books agree.</p>
        </div>
        <div role="tablist" className="flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
          {(["documents", "reconciliation", "report"] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`px-3.5 py-2 font-semibold capitalize ${tab === t ? "bg-brand-600 text-white" : "bg-white dark:bg-slate-900 text-slate-600"}`}>
              {t === "report" ? "Sales & purchases report" : t}
            </button>
          ))}
        </div>
      </div>

      {error && <Banner message={error} />}

      {tab === "documents" && (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <select aria-label="Store pair" value={filters.link_id} onChange={(e) => setFilters({ ...filters, link_id: e.target.value })} className={inputCls}>
              <option value="">All pairs</option>
              {links.map((l) => <option key={l.id} value={l.id}>{pairLabel(l.seller_store, l.buyer_store)}</option>)}
            </select>
            <select aria-label="Status" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })} className={inputCls}>
              <option value="">Any status</option>
              {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
            </select>
            <input aria-label="From" type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} className={inputCls} />
            <input aria-label="To" type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} className={inputCls} />
            <input aria-label="Search" placeholder="Invoice or purchase no." value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} className={inputCls} />
            <button onClick={() => void loadDocuments()} className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700"><RefreshCw className="w-3.5 h-3.5" /> Refresh</button>
            {hasPermission("trading", "export") && (
              <button onClick={exportCsv} className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700"><Download className="w-3.5 h-3.5" /> Export CSV</button>
            )}
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-left text-slate-600 dark:text-slate-300">
              <thead className="bg-slate-50 dark:bg-slate-800/50 uppercase text-[10px] font-semibold border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-3 py-3">Pair</th><th className="px-3 py-3">Invoice</th><th className="px-3 py-3">Status</th>
                  <th className="px-3 py-3">Age</th><th className="px-3 py-3 text-right">Seller total</th><th className="px-3 py-3 text-right">Buyer total</th><th className="px-3 py-3">Difference</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {isLoading ? (
                  <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">Loading documents…</td></tr>
                ) : documents.length === 0 ? (
                  <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">No inter-store documents match these filters.</td></tr>
                ) : documents.map((d) => (
                  <tr key={d.id} onClick={() => void open(d)} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-3 py-2.5">{pairLabel(d.link?.seller_store, d.link?.buyer_store)}</td>
                    <td className="px-3 py-2.5 font-mono font-semibold">{d.seller_invoice_number}{d.kind === "return_request" ? " (return)" : ""}</td>
                    <td className="px-3 py-2.5"><span className={`px-2 py-0.5 rounded-full font-bold capitalize ${STATUS_STYLE[d.status] ?? "bg-blue-100 text-blue-700"}`}>{d.status.replace(/_/g, " ")}</span></td>
                    <td className="px-3 py-2.5">{ageOf(d.sent_at)}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{money(d.seller_grand_total)}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{d.buyer_grand_total === null ? "—" : money(d.buyer_grand_total)}</td>
                    <td className="px-3 py-2.5">{paise(d.mismatch_paise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === "reconciliation" && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/50 uppercase text-[10px] font-semibold border-b border-slate-200">
              <tr><th className="px-3 py-3">Pair</th><th className="px-3 py-3 text-right">Seller sent</th><th className="px-3 py-3 text-right">Buyer posted</th><th className="px-3 py-3 text-right">Pending docs</th><th className="px-3 py-3">Difference</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {recon.length === 0 ? (
                <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-400">No trading pairs to reconcile.</td></tr>
              ) : recon.map((r) => (
                <tr key={r.link_id}>
                  <td className="px-3 py-2.5 font-semibold">{pairLabel(r.seller_store, r.buyer_store)}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{money(r.seller_grand_total)}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{money(r.buyer_grand_total)}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{r.pending_documents_count}</td>
                  <td className="px-3 py-2.5">{paise(r.mismatch_paise_total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "report" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <input aria-label="Period from" type="date" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} className={inputCls} />
            <input aria-label="Period to" type="date" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} className={inputCls} />
            <select aria-label="Report pair" value={filters.link_id} onChange={(e) => setFilters({ ...filters, link_id: e.target.value })} className={inputCls}>
              <option value="">All pairs</option>
              {links.map((l) => <option key={l.id} value={l.id}>{pairLabel(l.seller_store, l.buyer_store)}</option>)}
            </select>
            <button onClick={() => void loadReport()} className="px-3 py-2 rounded-xl bg-brand-600 text-white font-semibold">Run report</button>
            {report && report.pairs.length > 0 && (
              <button
                onClick={() => downloadCsv("inter-store-report.csv",
                  ["Pair", "Documents", "Posted", "Pending", "Rejected", "Cancelled", "Seller total", "Buyer total", "CGST", "SGST", "IGST", "Difference (paise)"],
                  report.pairs.map((p) => [pairLabel(p.seller_store, p.buyer_store), p.documents_count, p.posted_count, p.pending_count, p.rejected_count, p.cancelled_count, p.seller_grand_total, p.buyer_grand_total, p.cgst_total, p.sgst_total, p.igst_total, p.mismatch_paise_total])
                )}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200"
              ><Download className="w-3.5 h-3.5" /> Export CSV</button>
            )}
          </div>
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/50 uppercase text-[10px] font-semibold border-b border-slate-200">
                <tr><th className="px-3 py-3">Pair</th><th className="px-3 py-3 text-right">Docs</th><th className="px-3 py-3 text-right">Posted</th><th className="px-3 py-3 text-right">Pending</th><th className="px-3 py-3 text-right">Seller total</th><th className="px-3 py-3 text-right">Buyer total</th><th className="px-3 py-3 text-right">CGST</th><th className="px-3 py-3 text-right">SGST</th><th className="px-3 py-3 text-right">IGST</th><th className="px-3 py-3">Difference</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {!report || report.pairs.length === 0 ? (
                  <tr><td colSpan={10} className="px-4 py-8 text-center text-slate-400">No inter-store activity in this period.</td></tr>
                ) : report.pairs.map((p) => (
                  <tr key={p.link_id}>
                    <td className="px-3 py-2.5 font-semibold">{pairLabel(p.seller_store, p.buyer_store)}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{p.documents_count}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{p.posted_count}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{p.pending_count}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{money(p.seller_grand_total)}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{money(p.buyer_grand_total)}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{money(p.cgst_total)}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{money(p.sgst_total)}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{money(p.igst_total)}</td>
                    <td className="px-3 py-2.5">{paise(p.mismatch_paise_total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {selected && (
        <aside role="dialog" aria-label="Document detail" className="fixed inset-y-0 right-0 w-full max-w-md bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl p-5 overflow-y-auto space-y-4 z-40">
          <div className="flex items-start justify-between">
            <div>
              <div className="font-mono font-bold text-sm">{selected.seller_invoice_number}</div>
              <div className="text-slate-500">{pairLabel(selected.link?.seller_store, selected.link?.buyer_store)}</div>
            </div>
            <button onClick={() => setSelected(null)} aria-label="Close" className="p-1"><X className="w-4 h-4" /></button>
          </div>
          <dl className="grid grid-cols-2 gap-2">
            <dt className="text-slate-500">Status</dt><dd className="font-semibold capitalize">{selected.status.replace(/_/g, " ")}</dd>
            <dt className="text-slate-500">Seller total</dt><dd className="font-mono">{money(selected.seller_grand_total)}</dd>
            <dt className="text-slate-500">Buyer total</dt><dd className="font-mono">{selected.buyer_grand_total === null ? "—" : money(selected.buyer_grand_total)}</dd>
            <dt className="text-slate-500">Difference</dt><dd>{paise(selected.mismatch_paise)}</dd>
            {selected.mismatch_reason && (<><dt className="text-slate-500">Reason</dt><dd>{selected.mismatch_reason}</dd></>)}
            <dt className="text-slate-500">Purchase</dt><dd className="font-mono">{selected.buyer_purchase_number || "—"}</dd>
            {Number(selected.unmapped_lines_count) > 0 && (<><dt className="text-slate-500">Unmapped lines</dt><dd className="text-amber-700 font-semibold">{selected.unmapped_lines_count}</dd></>)}
          </dl>

          {actionNote && <div role="status" className="p-2.5 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200">{actionNote}</div>}
          {actionError && <Banner message={actionError} />}

          {selected.kind === "invoice" && !finished(selected) && (canEdit || canPost) && (
            <div className="flex flex-wrap gap-2">
              {canPost && isPending(selected) && (
                <>
                  <button onClick={() => void decide(selected, "accept_all")} className="px-3 py-2 rounded-xl border border-emerald-300 text-emerald-700 font-semibold">Accept all</button>
                  <button onClick={() => { setActionError(null); setAction({ kind: "reject", doc: selected }); }} className="px-3 py-2 rounded-xl border border-red-300 text-red-700 font-semibold">Reject</button>
                  <button onClick={() => void decide(selected, "accept_all", undefined, true)} className="px-3 py-2 rounded-xl bg-brand-600 text-white font-semibold">Accept &amp; post purchase</button>
                </>
              )}
              {canPost && isAccepted(selected) && (
                <button onClick={() => { setActionError(null); setAction({ kind: "post", doc: selected }); }} className="px-3 py-2 rounded-xl bg-brand-600 text-white font-semibold">Post purchase</button>
              )}
              {canEdit && (
                <>
                  <button onClick={() => void run(selected, "resend")} className="px-3 py-2 rounded-xl border border-slate-300 font-semibold">Resend notice</button>
                  {selected.status !== "cancelled" && <button onClick={() => { setActionError(null); setAction({ kind: "cancel", doc: selected }); }} className="px-3 py-2 rounded-xl border border-red-300 text-red-700 font-semibold">Cancel</button>}
                  {isPending(selected) && buyerLinks.length > 0 && (
                    <button onClick={() => { setActionError(null); setReassignTo(""); setAction({ kind: "reassign", doc: selected }); }} className="px-3 py-2 rounded-xl border border-slate-300 font-semibold">Reassign</button>
                  )}
                </>
              )}
            </div>
          )}

          <section aria-label="Audit trail">
            <h3 className="font-bold mb-1.5">Audit trail</h3>
            {audits.length === 0 ? <p className="text-slate-400">No audit entries yet.</p> : (
              <ol className="space-y-1.5">
                {audits.map((a) => (
                  <li key={a.id} className="rounded-lg bg-slate-50 dark:bg-slate-800/50 px-2.5 py-1.5">
                    <div className="font-semibold">{a.action.replace(/^ist_/, "").replace(/_/g, " ")}</div>
                    <div className="text-slate-500">{a.user?.name ?? (a.user_id ? `user #${a.user_id}` : "system")} · {new Date(a.created_at).toLocaleString()}</div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </aside>
      )}

      <ConfirmModal
        isOpen={action?.kind === "cancel"}
        onClose={() => setAction(null)}
        onConfirm={(reason) => action && void run(action.doc, "cancel", { reason })}
        title="Cancel document"
        message="The buying store is told the invoice was withdrawn. A posted purchase cannot be cancelled here."
        confirmText="Cancel document"
        danger
        requireReason
      />
      <ConfirmModal
        isOpen={action?.kind === "reject"}
        onClose={() => setAction(null)}
        onConfirm={(reason) => action && void decide(action.doc, "reject", reason)}
        title="Reject document"
        message="The buying store refuses this invoice. The selling store sees the reason and can resend it."
        confirmText="Reject document"
        danger
        requireReason
      />
      <ConfirmModal
        isOpen={action?.kind === "post"}
        onClose={() => setAction(null)}
        onConfirm={(reason) => action && void run(action.doc, "post", reason ? { mismatch_reason: reason } : {})}
        title="Post purchase for the buying store"
        message="Files the normal purchase in the buying store with the accepted lines. If the total differs from the invoice, give the reason below."
        confirmText="Post purchase"
      />
      {action?.kind === "reassign" && (
        <div role="dialog" aria-label="Reassign document" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 w-full max-w-sm space-y-3">
            <h3 className="font-bold text-sm">Reassign to another buyer</h3>
            <select aria-label="New buyer store" value={reassignTo} onChange={(e) => setReassignTo(e.target.value)} className={`${inputCls} w-full`}>
              <option value="">Choose a store…</option>
              {buyerLinks.map((l) => <option key={l.id} value={l.buyer_store_id}>{l.buyer_store?.name ?? l.buyer_store_id}</option>)}
            </select>
            {actionError && <Banner message={actionError} />}
            <div className="flex justify-end gap-2">
              <button onClick={() => setAction(null)} className="px-3 py-2 rounded-xl border border-slate-300">Close</button>
              <button data-enter-primary disabled={!reassignTo} onClick={() => void run(action.doc, "reassign", { to_store_id: Number(reassignTo) })} className="px-3 py-2 rounded-xl bg-brand-600 text-white font-semibold disabled:opacity-50">Reassign</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
