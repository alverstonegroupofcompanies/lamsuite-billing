import React, { useEffect, useState } from "react";
import { Send, X } from "lucide-react";
import { api } from "../../services/api";

interface Target {
  store_id: number;
  name: string | null;
  code?: string | null;
  auto_accept: boolean;
}

interface ExistingDocument {
  id: number;
  status: string;
  to_store: string | null;
}

interface ProductRef {
  id: number;
  name: string;
  barcode: string | null;
  units_per_pack: number;
  gst_percent: number;
}

interface PreviewLine {
  seller_product_id: number;
  name: string;
  barcode: string | null;
  qty: number;
  match: ProductRef | null;
}

interface Props {
  invoiceId: number;
  invoiceNumber: string;
  onClose: () => void;
  onSent: (message: string) => void;
}

/** Sends one sales invoice to a linked store, where it becomes that store's purchase to review. */
export const SendToStoreModal: React.FC<Props> = ({ invoiceId, invoiceNumber, onClose, onSent }) => {
  const [targets, setTargets] = useState<Target[]>([]);
  const [existing, setExisting] = useState<ExistingDocument | null>(null);
  const [toStoreId, setToStoreId] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lines, setLines] = useState<PreviewLine[]>([]);
  const [picks, setPicks] = useState<Record<number, ProductRef>>({});
  const [createMissing, setCreateMissing] = useState(true);
  const [pickerFor, setPickerFor] = useState<number | null>(null);
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<ProductRef[]>([]);

  useEffect(() => {
    let live = true;
    api
      .get<{ targets: Target[]; document: ExistingDocument | null }>(`/admin/trading/invoices/${invoiceId}/targets`)
      .then((res) => {
        if (!live) return;
        setTargets(res.targets || []);
        setExisting(res.document || null);
        if (res.targets?.length === 1) setToStoreId(String(res.targets[0].store_id));
      })
      .catch((err: any) => live && setError(err?.message || "Could not load the linked stores."))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [invoiceId]);

  // Once a store is chosen, show what each line would map to.
  useEffect(() => {
    setLines([]);
    setPicks({});
    setPickerFor(null);
    if (!toStoreId) return;
    let live = true;
    api
      .get<{ lines: PreviewLine[] }>(`/admin/trading/invoices/${invoiceId}/preview`, { to_store_id: toStoreId })
      .then((res) => live && setLines(res.lines || []))
      .catch((err: any) => live && setError(err?.message || "Could not preview the lines."));
    return () => {
      live = false;
    };
  }, [invoiceId, toStoreId]);

  // Search the buyer store's catalog for the line being picked.
  useEffect(() => {
    if (pickerFor === null || !toStoreId) return;
    let live = true;
    const t = setTimeout(() => {
      api
        .get<{ products: ProductRef[] }>(`/admin/trading/invoices/${invoiceId}/buyer-products`, { to_store_id: toStoreId, search: term })
        .then((res) => live && setResults(res.products || []))
        .catch(() => live && setResults([]));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [invoiceId, toStoreId, pickerFor, term]);

  const newCount = lines.filter((l) => !l.match && !picks[l.seller_product_id]).length;

  const send = async () => {
    if (!toStoreId) return;
    setSending(true);
    setError(null);
    try {
      await api.post(`/admin/trading/invoices/${invoiceId}/send`, {
        to_store_id: Number(toStoreId),
        idempotency_key: `admin-send-${invoiceId}-${toStoreId}`,
        create_missing: createMissing,
        mappings: Object.entries(picks).map(([sellerId, product]) => ({
          seller_product_id: Number(sellerId),
          buyer_product_id: product.id,
        })),
      });
      const name = targets.find((t) => String(t.store_id) === toStoreId)?.name ?? "the linked store";
      onSent(`Sent ${invoiceNumber} to ${name}.`);
    } catch (err: any) {
      setError(err?.message || "Failed to send the invoice.");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-label="Send invoice to store">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 max-w-2xl w-full max-h-[calc(100vh-2rem)] flex flex-col overflow-hidden">
        <div className="shrink-0 flex items-center justify-between p-4 border-b border-slate-100 dark:border-slate-800">
          <h3 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
            <Send className="w-4 h-4 text-brand-600" /> Send {invoiceNumber} to a store
          </h3>
          <button onClick={onClose} aria-label="Close" className="p-1 text-slate-400 hover:text-slate-700">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 text-sm flex-1 min-h-0 overflow-y-auto">
          {loading ? (
            <p className="text-slate-400">Loading linked stores…</p>
          ) : existing ? (
            <p className="p-3 rounded-xl bg-amber-50 text-amber-800 border border-amber-200">
              Already sent to <strong>{existing.to_store ?? "a linked store"}</strong> ({existing.status.replace(/_/g, " ")}). Track or
              resend it under Store Trading → Inter-Store Documents.
            </p>
          ) : targets.length === 0 ? (
            <p className="text-slate-500">
              This store has no active, enabled trading link. Create one under Store Trading → Trading Links first.
            </p>
          ) : (
            <>
              <label htmlFor="send-to-store" className="block font-medium text-slate-700 dark:text-slate-300">
                Send to store
              </label>
              <select
                id="send-to-store"
                value={toStoreId}
                onChange={(e) => setToStoreId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                <option value="">Select a store…</option>
                {targets.map((t) => (
                  <option key={t.store_id} value={t.store_id}>
                    {t.name}
                    {t.code ? ` (${t.code})` : ""}
                  </option>
                ))}
              </select>
              <p className="text-xs text-slate-500">
                It arrives in that store's inbox as a purchase to review.
                {targets.find((t) => String(t.store_id) === toStoreId)?.auto_accept && " This link auto-accepts incoming documents."}
              </p>

              {lines.length > 0 && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 text-left">
                      <tr>
                        <th className="px-3 py-2">Product sold</th>
                        <th className="px-3 py-2 text-right">Qty</th>
                        <th className="px-3 py-2">Buyer product</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map((l) => {
                        const picked = picks[l.seller_product_id];
                        const target = picked ?? l.match;
                        return (
                          <React.Fragment key={l.seller_product_id}>
                            <tr className="border-t border-slate-100 dark:border-slate-800 align-top">
                              <td className="px-3 py-2 font-medium">{l.name}</td>
                              <td className="px-3 py-2 text-right font-mono">{l.qty}</td>
                              <td className="px-3 py-2">
                                {target ? (
                                  <span className="text-emerald-700 dark:text-emerald-400">
                                    {target.name} <span className="text-slate-400">{picked ? "(picked)" : "(matched)"}</span>
                                  </span>
                                ) : (
                                  <span className="text-amber-700 dark:text-amber-400">
                                    {createMissing ? "Will be added as a new product" : "Left unmapped"}
                                  </span>
                                )}
                                <div className="mt-1 flex gap-3">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPickerFor(pickerFor === l.seller_product_id ? null : l.seller_product_id);
                                      setTerm("");
                                      setResults([]);
                                    }}
                                    className="text-brand-600 font-semibold"
                                  >
                                    {target ? "Change" : "Pick product"}
                                  </button>
                                  {picked && (
                                    <button
                                      type="button"
                                      onClick={() => setPicks(({ [l.seller_product_id]: _drop, ...rest }) => rest)}
                                      className="text-slate-500"
                                    >
                                      Clear
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                            {pickerFor === l.seller_product_id && (
                              <tr className="bg-slate-50 dark:bg-slate-800/40">
                                <td colSpan={3} className="px-3 py-2">
                                  <input
                                    autoFocus
                                    value={term}
                                    onChange={(e) => setTerm(e.target.value)}
                                    placeholder="Search the buyer store by name or barcode"
                                    aria-label="Search buyer products"
                                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                                  />
                                  <ul className="mt-1 max-h-36 overflow-y-auto">
                                    {results.length === 0 && <li className="px-2 py-1 text-slate-400">No products found.</li>}
                                    {results.map((p) => (
                                      <li key={p.id}>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setPicks((cur) => ({ ...cur, [l.seller_product_id]: p }));
                                            setPickerFor(null);
                                          }}
                                          className="w-full text-left px-2 py-1 rounded hover:bg-white dark:hover:bg-slate-700"
                                        >
                                          {p.name}
                                          <span className="text-slate-400">
                                            {p.barcode ? ` · ${p.barcode}` : ""} · pack {p.units_per_pack} · GST {p.gst_percent}%
                                          </span>
                                        </button>
                                      </li>
                                    ))}
                                  </ul>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {newCount > 0 && (
                <label className="flex items-start gap-2 text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={createMissing}
                    onChange={(e) => setCreateMissing(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-brand-600"
                  />
                  <span>
                    Add the {newCount} unmatched product{newCount === 1 ? "" : "s"} to the buyer store as new products
                    <span className="block text-slate-400">
                      Untick to leave them unmapped; the buyer must then map them before the purchase can be posted.
                    </span>
                  </span>
                </label>
              )}
            </>
          )}
          {error && <div role="alert" className="p-2.5 rounded-xl bg-red-50 text-red-700 border border-red-200">{error}</div>}
        </div>

        <div className="shrink-0 flex justify-end gap-2 p-4 border-t border-slate-100 dark:border-slate-800">
          <button onClick={onClose} className="px-3.5 py-2 rounded-xl border border-slate-300 font-semibold text-sm">
            {existing || targets.length === 0 ? "Close" : "Cancel"}
          </button>
          {!existing && targets.length > 0 && (
            <button data-enter-primary
              onClick={() => void send()}
              disabled={!toStoreId || sending}
              className="px-3.5 py-2 rounded-xl bg-brand-600 text-white font-semibold text-sm disabled:opacity-50"
            >
              {sending ? "Sending…" : "Send"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
