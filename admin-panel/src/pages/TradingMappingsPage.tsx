import React, { useEffect, useState } from "react";
import { api } from "../services/api";
import { ConfirmModal } from "../components/ConfirmModal";
import { AlertCircle, ArrowRight, Download, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { parseMappingImport, type MappingImportRow } from "../utils/tradingMappingImport";
import type { TradingLink } from "./TradingLinksPage";

/** IST-003: the saved seller-product → buyer-product mappings of one store pair. */

interface ProductRef {
  id: number;
  name: string;
  barcode?: string | null;
  hsn_sac_code?: string | null;
}
interface Mapping {
  id: number;
  source_product_id: number;
  dest_product_id: number;
  matched_by?: string | null;
  sourceProduct?: ProductRef | null;
  destProduct?: ProductRef | null;
}
interface ImportResult {
  row: number;
  status: "ok" | "error";
  message?: string;
  source_name?: string;
  dest_name?: string;
}
interface ImportResponse {
  dry_run: boolean;
  imported: number;
  failed: number;
  results: ImportResult[];
}

const inputCls =
  "w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white text-xs";

const ErrorBanner: React.FC<{ message: string }> = ({ message }) => (
  <div role="alert" className="p-3 rounded-xl text-xs flex items-center gap-2.5 bg-red-50 text-red-800 border border-red-300 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800">
    <AlertCircle className="w-4 h-4 shrink-0" />
    <span className="font-medium">{message}</span>
  </div>
);

export const TradingMappingsPage: React.FC = () => {
  const [links, setLinks] = useState<TradingLink[]>([]);
  const [linkId, setLinkId] = useState("");
  const [mappings, setMappings] = useState<Mapping[]>([]);
  const [unmapped, setUnmapped] = useState<ProductRef[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState({ seller: "", buyer: "" });
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const [importText, setImportText] = useState("");
  const [importPreview, setImportPreview] = useState<ImportResponse | null>(null);
  const [importRows, setImportRows] = useState<MappingImportRow[]>([]);
  const [importError, setImportError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<Mapping | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await api.get<{ links: TradingLink[] }>("/admin/trading/links");
        const active = (res.links || []).filter((l) => l.status === "active");
        setLinks(active);
        if (active.length === 1) setLinkId(String(active[0].id));
      } catch (err: any) {
        setError(err?.message || "Failed to load trading links.");
      }
    })();
  }, []);

  const load = async (id: string) => {
    if (!id) {
      setMappings([]);
      setUnmapped([]);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const [m, u] = await Promise.all([
        api.get<{ mappings: Mapping[] }>("/admin/trading/mappings", { link_id: id }),
        api.get<{ products: ProductRef[] }>("/admin/trading/mappings/unmapped", { link_id: id }),
      ]);
      setMappings(m.mappings || []);
      setUnmapped(u.products || []);
    } catch (err: any) {
      setError(err?.message || "Failed to load mappings.");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void load(linkId);
  }, [linkId]);

  /** A free-text cell is a barcode, an id or a name — same rule as the import file. */
  const side = (value: string, prefix: "source" | "dest"): MappingImportRow => {
    const v = value.trim();
    if (/^\d{6,}$/.test(v)) return { [`${prefix}_barcode`]: v } as MappingImportRow;
    if (/^\d{1,5}$/.test(v)) return { [`${prefix}_product_id`]: Number(v) } as MappingImportRow;
    return { [`${prefix}_name`]: v } as MappingImportRow;
  };

  const saveOne = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkId || !form.seller.trim() || !form.buyer.trim()) {
      setFormError("Pick a pair and name both the seller product and the buyer product (barcode, id or exact name).");
      return;
    }
    setIsSaving(true);
    setFormError(null);
    try {
      const res = await api.post<ImportResponse>("/admin/trading/mappings/import", {
        link_id: Number(linkId),
        rows: [{ ...side(form.seller, "source"), ...side(form.buyer, "dest") }],
      });
      const failed = res.results?.find((r) => r.status === "error");
      if (failed) {
        setFormError(failed.message || "That mapping could not be saved.");
        return;
      }
      setForm({ seller: "", buyer: "" });
      await load(linkId);
    } catch (err: any) {
      setFormError(err?.message || "Failed to save the mapping.");
    } finally {
      setIsSaving(false);
    }
  };

  const doDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.delete(`/admin/trading/mappings/${deleteTarget.id}`);
      setDeleteTarget(null);
      await load(linkId);
    } catch (err: any) {
      setDeleteTarget(null);
      setError(err?.message || "Failed to delete the mapping.");
    }
  };

  const runImport = async (dryRun: boolean, rows: MappingImportRow[]) => {
    setIsImporting(true);
    setImportError(null);
    try {
      const res = await api.post<ImportResponse>("/admin/trading/mappings/import", {
        link_id: Number(linkId),
        dry_run: dryRun,
        rows,
      });
      setImportPreview(res);
      if (!dryRun) {
        setImportText("");
        setImportRows([]);
        await load(linkId);
      }
    } catch (err: any) {
      setImportError(err?.message || "The import failed.");
    } finally {
      setIsImporting(false);
    }
  };

  const preview = async () => {
    const parsed = parseMappingImport(importText);
    setImportPreview(null);
    if (parsed.errors.length > 0 && parsed.rows.length === 0) {
      setImportError(parsed.errors.join(" "));
      return;
    }
    setImportRows(parsed.rows);
    setImportError(parsed.errors.length ? parsed.errors.join(" ") : null);
    await runImport(true, parsed.rows);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setImportText(await file.text());
    setImportPreview(null);
  };

  const template = () => {
    const blob = new Blob(["seller_product,buyer_product\n8901000000011,8901000000099\n"], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "trading-mappings-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5 text-xs">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-900 dark:text-white">Product Mappings</h1>
          <p className="text-slate-500 dark:text-slate-400">
            The seller product → buyer product pairs the buying store matches automatically.
          </p>
        </div>
        <button
          onClick={() => load(linkId)}
          disabled={!linkId || isLoading}
          className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-50"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </button>
      </div>

      {error && <ErrorBanner message={error} />}

      <div className="max-w-md">
        <label htmlFor="map-link" className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
          Store pair
        </label>
        <select id="map-link" value={linkId} onChange={(e) => setLinkId(e.target.value)} className={inputCls}>
          <option value="">Choose a pair…</option>
          {links.map((l) => (
            <option key={l.id} value={l.id}>
              {(l.seller_store?.name || l.seller_store_id) + " → " + (l.buyer_store?.name || l.buyer_store_id)}
            </option>
          ))}
        </select>
      </div>

      {!linkId ? (
        <div className="p-8 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-slate-400">
          {links.length === 0 ? "No active trading links. Link two stores first." : "Choose a store pair to see its mappings."}
        </div>
      ) : (
        <>
          <form onSubmit={saveOne} className="flex flex-wrap items-end gap-3 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <div className="flex-1 min-w-[12rem]">
              <label htmlFor="map-seller" className="block font-medium mb-1">Seller product</label>
              <input id="map-seller" value={form.seller} onChange={(e) => setForm({ ...form, seller: e.target.value })} placeholder="barcode, id or name" className={inputCls} />
            </div>
            <ArrowRight className="w-4 h-4 mb-2.5 text-slate-400" />
            <div className="flex-1 min-w-[12rem]">
              <label htmlFor="map-buyer" className="block font-medium mb-1">Buyer product</label>
              <input id="map-buyer" value={form.buyer} onChange={(e) => setForm({ ...form, buyer: e.target.value })} placeholder="barcode, id or name" className={inputCls} />
            </div>
            <button type="submit" disabled={isSaving} className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 text-white font-semibold disabled:opacity-50">
              <Plus className="w-3.5 h-3.5" /> {isSaving ? "Saving…" : "Add / replace mapping"}
            </button>
            {formError && <div className="w-full"><ErrorBanner message={formError} /></div>}
          </form>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <table className="w-full text-left text-slate-600 dark:text-slate-300">
              <thead className="bg-slate-50 dark:bg-slate-800/50 uppercase text-[10px] font-semibold border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">Seller product</th>
                  <th className="px-4 py-3">Buyer product</th>
                  <th className="px-4 py-3">Matched by</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {isLoading ? (
                  <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-400">Loading mappings…</td></tr>
                ) : mappings.length === 0 ? (
                  <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-400">No mappings saved for this pair yet. They are created as the buying store maps lines, or by the import below.</td></tr>
                ) : (
                  mappings.map((m) => (
                    <tr key={m.id}>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900 dark:text-white">{m.sourceProduct?.name ?? `#${m.source_product_id}`}</div>
                        <div className="font-mono text-[10px] text-slate-400">{m.sourceProduct?.barcode || "—"}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900 dark:text-white">{m.destProduct?.name ?? `#${m.dest_product_id}`}</div>
                        <div className="font-mono text-[10px] text-slate-400">{m.destProduct?.barcode || "—"}</div>
                      </td>
                      <td className="px-4 py-2.5 capitalize">{m.matched_by || "manual"}</td>
                      <td className="px-4 py-2.5 text-right">
                        <button onClick={() => setDeleteTarget(m)} aria-label={`Delete mapping for ${m.sourceProduct?.name ?? m.source_product_id}`} className="p-1.5 rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <section className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3" aria-label="Import mappings">
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-slate-900 dark:text-white">Import from CSV / Excel</h2>
              <button type="button" onClick={template} className="flex items-center gap-1 text-brand-600 font-semibold">
                <Download className="w-3.5 h-3.5" /> Template
              </button>
            </div>
            <p className="text-slate-500 dark:text-slate-400">
              Columns <code>seller_product</code> and <code>buyer_product</code> (barcode, id or exact name). Choose a CSV file, or paste cells copied from Excel.
            </p>
            <input type="file" accept=".csv,.tsv,.txt,text/csv" aria-label="Mapping file" onChange={(e) => void onFile(e.target.files?.[0])} className="text-xs" />
            <textarea
              value={importText}
              onChange={(e) => { setImportText(e.target.value); setImportPreview(null); }}
              rows={5}
              aria-label="Mapping rows"
              placeholder={"seller_product,buyer_product\n8901000000011,8901000000099"}
              className={`${inputCls} font-mono`}
            />
            {importError && <ErrorBanner message={importError} />}
            <div className="flex gap-2">
              <button type="button" onClick={() => void preview()} disabled={isImporting || !importText.trim()} className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-600 font-semibold disabled:opacity-50">
                Preview (nothing saved)
              </button>
              <button
                type="button"
                onClick={() => void runImport(false, importRows)}
                disabled={isImporting || !importPreview || importPreview.imported === 0}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-brand-600 text-white font-semibold disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" /> Import {importPreview ? `${importPreview.imported} valid row(s)` : ""}
              </button>
            </div>
            {importPreview && (
              <div role="status" className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-1">
                <div className="font-semibold">
                  {importPreview.dry_run ? "Preview" : "Imported"}: {importPreview.imported} valid, {importPreview.failed} with errors
                </div>
                {importPreview.results.filter((r) => r.status === "error").map((r) => (
                  <div key={r.row} className="text-red-600">Row {r.row}: {r.message}</div>
                ))}
              </div>
            )}
          </section>

          <section className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900" aria-label="Unmapped products">
            <h2 className="font-bold text-slate-900 dark:text-white mb-2">Unmapped products in recent documents</h2>
            {unmapped.length === 0 ? (
              <p className="text-slate-400">Every seller product on recent documents has a mapping or a match.</p>
            ) : (
              <ul className="grid sm:grid-cols-2 gap-1.5">
                {unmapped.map((p) => (
                  <li key={p.id} className="flex items-center justify-between rounded-lg bg-amber-50 dark:bg-amber-950/30 px-2.5 py-1.5">
                    <span className="font-semibold">{p.name}</span>
                    <button type="button" onClick={() => setForm({ seller: p.barcode || String(p.id), buyer: "" })} className="text-brand-600 font-semibold">Map</button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      <ConfirmModal
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void doDelete()}
        title="Delete mapping"
        message={`Delete the mapping for ${deleteTarget?.sourceProduct?.name ?? "this product"}? The buying store will match it by barcode or HSN and name next time.`}
        confirmText="Delete mapping"
        danger
        requireReason={false}
      />
    </div>
  );
};
