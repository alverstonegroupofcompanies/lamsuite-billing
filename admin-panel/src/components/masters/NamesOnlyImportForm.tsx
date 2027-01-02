import React, { useState } from "react";
import { api } from "../../services/api";
import { GST_SLABS } from "../../lib/gstSlabs";

/** One request per this many names, so a long list neither times out nor locks the catalog. */
export const NAMES_PER_REQUEST = 500;

/** One product per line, straight from a spreadsheet column. Commas are part of the name. */
export function parseNames(text: string): { names: string[]; repeated: number } {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (lines.length && /^(name|product ?name|item ?name|products?)$/i.test(lines[0])) lines.shift();

  const seen = new Set<string>();
  const names = lines.filter((name) => {
    const key = name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return { names, repeated: lines.length - names.length };
}

interface Preview {
  valid: number;
  errors: string[];
}

const fieldClass =
  "rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs text-slate-900 dark:text-white";

export const NamesOnlyImportForm: React.FC<{
  storeId: number;
  onImported: (count: number) => void;
}> = ({ storeId, onImported }) => {
  const [text, setText] = useState("");
  const [gst, setGst] = useState("");
  const [hsn, setHsn] = useState("30049099");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { names, repeated } = parseNames(text);
  const ready = names.length > 0 && gst !== "" && hsn.trim() !== "" && progress === null;

  const send = async (previewOnly: boolean) => {
    setError(null);
    const errors: string[] = [];
    let count = 0;
    let done = 0;
    try {
      for (let at = 0; at < names.length; at += NAMES_PER_REQUEST) {
        const chunk = names.slice(at, at + NAMES_PER_REQUEST);
        setProgress(`${previewOnly ? "Checking" : "Importing"} ${done} of ${names.length}…`);
        const res = await api.post<any>("/admin/masters/import", {
          store_id: storeId,
          type: "products",
          names_only: true,
          gst_percent: Number(gst),
          hsn_sac_code: hsn.trim(),
          rows: chunk.map((name) => ({ name })),
          preview_only: previewOnly,
        });
        count += previewOnly ? res.valid_count : res.imported_count;
        errors.push(...(res.errors || []));
        done += chunk.length;
      }
      if (previewOnly) setPreview({ valid: count, errors });
      else onImported(count);
    } catch (err: any) {
      // Earlier requests are already saved; importing again skips those names.
      setError(
        `${err?.message || "The import failed."}${
          !previewOnly && count > 0 ? ` ${count} products were saved before this; running it again skips them.` : ""
        }`
      );
    } finally {
      setProgress(null);
    }
  };

  return (
    <div data-enter-scope className="space-y-3 text-xs text-slate-600 dark:text-slate-300">
      <p>Paste one product name per line, for example a column copied from Excel.</p>
      <textarea
        aria-label="Product names"
        rows={8}
        value={text}
        disabled={progress !== null}
        onChange={(e) => {
          setText(e.target.value);
          setPreview(null);
        }}
        className={`${fieldClass} w-full p-3 font-mono`}
      />

      <div className="flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2">
          <span>GST rate for all</span>
          <select value={gst} onChange={(e) => setGst(e.target.value)} className={fieldClass}>
            <option value="">Choose…</option>
            {GST_SLABS.map((rate) => (
              <option key={rate} value={rate}>
                {rate}%
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <span>HSN code for all</span>
          <input value={hsn} onChange={(e) => setHsn(e.target.value)} className={`${fieldClass} w-28`} />
        </label>
      </div>

      <p>
        {names.length} names
        {repeated > 0 ? ` (${repeated} repeated lines left out)` : ""}. Each gets a temporary barcode; price and stock
        are added later.
      </p>

      {preview && (
        <div className="space-y-1 rounded-xl border border-slate-200 dark:border-slate-700 p-3">
          <div className="font-bold text-emerald-600">
            {preview.valid} to add, {preview.errors.length} skipped
          </div>
          {preview.errors.length > 0 && (
            <ul className="max-h-28 overflow-y-auto">
              {preview.errors.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {progress && <p role="status">{progress}</p>}
      {error && (
        <p role="alert" className="text-rose-600">
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <button data-enter-primary
          type="button"
          disabled={!ready}
          onClick={() => send(true)}
          className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 font-semibold disabled:opacity-50"
        >
          Preview
        </button>
        <button
          type="button"
          disabled={!ready || !preview || preview.valid === 0}
          onClick={() => send(false)}
          className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white font-bold disabled:opacity-50"
        >
          Import names
        </button>
      </div>
    </div>
  );
};
