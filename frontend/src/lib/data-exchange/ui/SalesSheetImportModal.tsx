import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Loader2, Upload, X } from "lucide-react";
import { searchProducts } from "../../data/serverSearch";
import { readWorkbookFile, type WorkbookGrid } from "../salesSheets/workbookReader";
import { parseWorkbook, ROLE_LABELS, type ParsedBill, type Role, type RoleOverrides } from "../salesSheets/sheetParser";
import { AUTO_MATCH, NameIndex, SUGGEST_MATCH, normName, type Named } from "../salesSheets/nameMatching";
import {
  billSubtotal,
  loadCustomerDirectory,
  loadProductCatalog,
  runImport,
  type BillDraft,
  type BillOutcome,
  type CatalogProduct,
  type ImportSettings,
  type PartyChoice,
  type ProductChoice,
} from "../salesSheets/salesSheetImporter";

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

type Stage = "pick" | "review" | "running" | "done";
type Tab = "bills" | "products" | "customers" | "columns";

const inr = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const ROLE_ORDER: Role[] = [
  "product", "qty", "rate", "gst", "mrp", "discount", "free", "batch", "expiry", "hsn", "amount",
  "invoice_no", "date", "customer", "phone", "gstin", "paid", "ignore",
];

function ProductPicker(props: {
  value: ProductChoice;
  candidates: Array<{ id: string | number; name: string; score: number }>;
  onChange: (c: ProductChoice) => void;
}) {
  const { value, candidates, onChange } = props;
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Array<{ id: string | number; name: string }>>([]);

  useEffect(() => {
    if (query.trim().length < 2) {
      setFound([]);
      return;
    }
    const handle = setTimeout(() => {
      searchProducts(query.trim(), { limit: 8 })
        .then((hits) => setFound(hits.map((h) => ({ id: h.id, name: h.label }))))
        .catch(() => setFound([]));
    }, 300);
    return () => clearTimeout(handle);
  }, [query]);

  const options = new Map<string, { id: string | number; name: string; score?: number }>();
  for (const c of candidates) options.set(String(c.id), c);
  for (const f of found) options.set(String(f.id), f);
  if (value.kind === "match" && !options.has(String(value.id))) options.set(String(value.id), { id: value.id, name: value.name });

  const current = value.kind === "match" ? `m:${value.id}` : value.kind;
  return (
    <div className="flex items-center gap-2">
      <select
        className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 py-1 text-xs text-ink"
        value={current}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "create") onChange({ kind: "create" });
          else if (v === "skip") onChange({ kind: "skip" });
          else {
            const o = options.get(v.slice(2));
            if (o) onChange({ kind: "match", id: o.id, name: o.name });
          }
        }}
      >
        <option value="create">+ Create as a new product</option>
        <option value="skip">Skip these lines</option>
        {[...options.values()].map((o) => (
          <option key={String(o.id)} value={`m:${o.id}`}>
            {o.name}
            {o.score !== undefined ? ` (${Math.round(o.score * 100)}%)` : ""}
          </option>
        ))}
      </select>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="find product…"
        className="w-32 rounded-lg border border-line bg-surface px-2 py-1 text-xs text-ink"
      />
    </div>
  );
}

function PartyPicker(props: {
  value: PartyChoice;
  candidates: Array<{ id: string | number; name: string; score?: number }>;
  directory: Named[];
  onChange: (c: PartyChoice) => void;
}) {
  const { value, candidates, directory, onChange } = props;
  const [query, setQuery] = useState("");
  const typed = query.trim().toLowerCase();
  const extra = typed.length >= 2 ? directory.filter((d) => d.name.toLowerCase().includes(typed)).slice(0, 8) : [];

  const options = new Map<string, { id: string | number; name: string; score?: number }>();
  for (const c of candidates) options.set(String(c.id), c);
  for (const f of extra) options.set(String(f.id), f);
  if (value.kind === "match" && !options.has(String(value.id))) options.set(String(value.id), { id: value.id, name: value.name });

  const current = value.kind === "match" ? `m:${value.id}` : value.kind;
  return (
    <div className="flex items-center gap-2">
      <select
        className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 py-1 text-xs text-ink"
        value={current}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "create") onChange({ kind: "create" });
          else if (v === "walkin") onChange({ kind: "walkin" });
          else {
            const o = options.get(v.slice(2));
            if (o) onChange({ kind: "match", id: o.id, name: o.name });
          }
        }}
      >
        <option value="create">+ Create as a new customer</option>
        <option value="walkin">Bill as walk-in customer</option>
        {[...options.values()].map((o) => (
          <option key={String(o.id)} value={`m:${o.id}`}>
            {o.name}
            {o.score !== undefined ? ` (${Math.round(o.score * 100)}%)` : ""}
          </option>
        ))}
      </select>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="find customer…"
        className="w-32 rounded-lg border border-line bg-surface px-2 py-1 text-xs text-ink"
      />
    </div>
  );
}

export const SalesSheetImportModal: React.FC<Props> = ({ isOpen, onClose }) => {
  const [stage, setStage] = useState<Stage>("pick");
  const [tab, setTab] = useState<Tab>("bills");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [workbook, setWorkbook] = useState<WorkbookGrid | null>(null);
  const [overrides, setOverrides] = useState<RoleOverrides>({});
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [customers, setCustomers] = useState<Named[]>([]);

  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [dateEdit, setDateEdit] = useState<Record<string, string>>({});
  const [nameEdit, setNameEdit] = useState<Record<string, string>>({});
  const [productPick, setProductPick] = useState<Record<string, ProductChoice>>({});
  const [partyPick, setPartyPick] = useState<Record<string, PartyChoice>>({});
  const [settings, setSettings] = useState<ImportSettings>({ payment: "credit", useSheetGst: true, fallbackDate: null });
  const [confirming, setConfirming] = useState(false);

  const [progress, setProgress] = useState({ done: 0, total: 0, phase: "" });
  const [outcomes, setOutcomes] = useState<Map<string, BillOutcome>>(new Map());
  const [setupNotes, setSetupNotes] = useState<string[]>([]);
  const stopRef = useRef(false);

  const parsed = useMemo(() => (workbook ? parseWorkbook(workbook, overrides) : null), [workbook, overrides]);
  const bills: ParsedBill[] = parsed?.bills ?? [];

  const productIndex = useMemo(() => new NameIndex(products), [products]);
  const customerIndex = useMemo(() => new NameIndex(customers), [customers]);

  const effective = useCallback(
    (b: ParsedBill): BillDraft & { included: boolean } => ({
      bill: b,
      date: dateEdit[b.key] ?? b.date ?? settings.fallbackDate ?? "",
      customerName: (nameEdit[b.key] ?? b.customerName).trim(),
      included: !excluded.has(b.key),
    }),
    [dateEdit, nameEdit, settings.fallbackDate, excluded],
  );

  const drafts = useMemo(() => bills.map(effective), [bills, effective]);

  /** Every distinct product name on the included bills, with how the screen would bill it by default. */
  const productRows = useMemo(() => {
    const rows = new Map<string, { norm: string; name: string; lines: number; qty: number; ranked: ReturnType<NameIndex<CatalogProduct>["rank"]> }>();
    for (const d of drafts) {
      if (!d.included) continue;
      for (const l of d.bill.lines) {
        const norm = normName(l.product);
        const row = rows.get(norm);
        if (row) {
          row.lines += 1;
          row.qty += l.qty;
        } else rows.set(norm, { norm, name: l.product, lines: 1, qty: l.qty, ranked: productIndex.rank(l.product, 5) });
      }
    }
    return [...rows.values()];
  }, [drafts, productIndex]);

  const productChoice = useCallback(
    (row: { norm: string; ranked: Array<{ item: CatalogProduct; score: number }> }): ProductChoice => {
      const manual = productPick[row.norm];
      if (manual) return manual;
      const top = row.ranked[0];
      if (top && top.score >= SUGGEST_MATCH) return { kind: "match", id: top.item.id, name: top.item.name };
      return { kind: "create" };
    },
    [productPick],
  );

  const customerRows = useMemo(() => {
    const rows = new Map<string, { norm: string; name: string; bills: number; ranked: ReturnType<NameIndex<Named>["rank"]> }>();
    for (const d of drafts) {
      if (!d.included) continue;
      const norm = normName(d.customerName);
      const row = rows.get(norm);
      if (row) row.bills += 1;
      else rows.set(norm, { norm, name: d.customerName, bills: 1, ranked: customerIndex.rank(d.customerName, 5) });
    }
    return [...rows.values()];
  }, [drafts, customerIndex]);

  const customerChoice = useCallback(
    (row: { norm: string; ranked: Array<{ item: Named; score: number }> }): PartyChoice => {
      const manual = partyPick[row.norm];
      if (manual) return manual;
      const top = row.ranked[0];
      if (top && top.score >= SUGGEST_MATCH) return { kind: "match", id: top.item.id, name: top.item.name };
      return { kind: "create" };
    },
    [partyPick],
  );

  const numberCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const b of bills) if (b.invoiceNo) m.set(b.invoiceNo, (m.get(b.invoiceNo) ?? 0) + 1);
    return m;
  }, [bills]);

  const includedDrafts = drafts.filter((d) => d.included);
  const missingDate = includedDrafts.filter((d) => !d.date).length;
  const newProducts = productRows.filter((r) => productChoice(r).kind === "create").length;
  const newCustomers = customerRows.filter((r) => customerChoice(r).kind === "create").length;
  const needCheckProducts = productRows.filter((r) => !productPick[r.norm] && r.ranked[0] && r.ranked[0].score < AUTO_MATCH && r.ranked[0].score >= SUGGEST_MATCH).length;

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const wb = await readWorkbookFile(file);
      const [catalog, directory] = await Promise.all([loadProductCatalog(), loadCustomerDirectory()]);
      setProducts(catalog);
      setCustomers(directory);
      setWorkbook(wb);
      setOverrides({});
      setExcluded(new Set());
      setDateEdit({});
      setNameEdit({});
      setProductPick({});
      setPartyPick({});
      setOutcomes(new Map());
      setStage("review");
      setTab("bills");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function start(onlyFailed: boolean) {
    setConfirming(false);
    stopRef.current = false;
    const targets = includedDrafts.filter((d) => d.date && (!onlyFailed || outcomes.get(d.bill.key)?.status === "failed"));
    const productChoices = new Map<string, ProductChoice>();
    for (const r of productRows) productChoices.set(r.norm, productChoice(r));
    const partyChoices = new Map<string, PartyChoice>();
    for (const r of customerRows) partyChoices.set(r.norm, customerChoice(r));

    setStage("running");
    setProgress({ done: 0, total: targets.length, phase: "Starting" });
    const next = new Map(onlyFailed ? outcomes : []);
    const notes: string[] = [];
    const results = await runImport({
      drafts: targets,
      productChoices,
      partyChoices,
      settings,
      numberCounts,
      shouldStop: () => stopRef.current,
      onProgress: (done, total, last, phase) => {
        setProgress({ done, total, phase });
        if (last) next.set(last.key, last);
      },
    });
    for (const r of results) {
      if (r.key.startsWith("product:") || r.key.startsWith("customer:")) notes.push(r.message ?? r.key);
      else next.set(r.key, r);
    }
    for (const r of results) if (r.key.startsWith("product:") || r.key.startsWith("customer:")) next.delete(r.key);
    setSetupNotes(notes);
    setOutcomes(new Map(next));
    setStage("done");
  }

  if (!isOpen) return null;

  const filed = [...outcomes.values()].filter((o) => o.status === "filed").length;
  const failed = [...outcomes.values()].filter((o) => o.status === "failed").length;

  const tabButton = (id: Tab, label: string, badge?: number) => (
    <button
      key={id}
      onClick={() => setTab(id)}
      className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${tab === id ? "bg-accent text-accent-ink" : "text-ink-2 hover:bg-surface-hover"}`}
    >
      {label}
      {badge ? <span className="ml-1.5 rounded-full bg-warn-bg px-1.5 text-warn">{badge}</span> : null}
    </button>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
      <div className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-line px-6 py-3.5">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-accent p-2 text-accent-ink">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-ink">Import sales from Excel / CSV</h3>
              <p className="text-xs text-ink-3">
                Reads each sheet as an invoice, whatever its layout. The store files every bill, issues its number and deducts batch stock.
              </p>
            </div>
          </div>
          <button onClick={onClose} disabled={stage === "running"} className="rounded-lg p-1.5 text-ink-3 hover:bg-surface-hover">
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mx-6 mt-3 flex items-center gap-2 rounded-xl border border-danger-line bg-danger-bg px-4 py-2 text-xs font-semibold text-danger">
            <AlertTriangle className="h-4 w-4" /> {error}
          </div>
        )}

        <div className="flex-1 overflow-auto p-6">
          {stage === "pick" && (
            <label className="flex cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-line bg-canvas px-6 py-16 text-center">
              {busy ? <Loader2 className="h-8 w-8 animate-spin text-accent" /> : <Upload className="h-8 w-8 text-accent" />}
              <span className="text-sm font-semibold text-ink">{busy ? "Reading the file and the store's catalogue…" : "Choose an .xlsx or .csv file"}</span>
              <span className="max-w-lg text-xs text-ink-3">
                One sheet per invoice (header block + item table), or a flat table with one row per item and an invoice-number column. You can fix
                column meanings, customers and products before anything is filed.
              </span>
              <input type="file" accept=".xlsx,.xlsm,.csv,.tsv,.txt" className="hidden" disabled={busy} onChange={(e) => onFile(e.target.files?.[0])} />
            </label>
          )}

          {stage !== "pick" && parsed && (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                {tabButton("bills", `Invoices (${includedDrafts.length}/${bills.length})`)}
                {tabButton("products", `Products (${productRows.length})`, needCheckProducts + newProducts)}
                {tabButton("customers", `Customers (${customerRows.length})`, newCustomers)}
                {tabButton("columns", "Columns")}
                <span className="ml-auto text-xs text-ink-3">
                  {workbook?.fileName} · {workbook?.sheets.length} sheet(s)
                  {parsed.skipped.length > 0 ? ` · ${parsed.skipped.length} skipped` : ""}
                </span>
              </div>

              {tab === "bills" && (
                <div className="space-y-3">
                  <div className="grid gap-3 rounded-xl border border-line bg-canvas p-3 text-xs text-ink-2 md:grid-cols-4">
                    <label className="flex flex-col gap-1">
                      <span className="font-semibold text-ink">Payment</span>
                      <select
                        value={settings.payment}
                        onChange={(e) => setSettings({ ...settings, payment: e.target.value as ImportSettings["payment"] })}
                        className="rounded-lg border border-line bg-surface px-2 py-1"
                      >
                        <option value="credit">Unpaid — on the customer's account</option>
                        <option value="cash">Paid in full — cash</option>
                      </select>
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="font-semibold text-ink">GST rate</span>
                      <select
                        value={settings.useSheetGst ? "sheet" : "master"}
                        onChange={(e) => setSettings({ ...settings, useSheetGst: e.target.value === "sheet" })}
                        className="rounded-lg border border-line bg-surface px-2 py-1"
                      >
                        <option value="sheet">As written on the sheet</option>
                        <option value="master">From the product master</option>
                      </select>
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="font-semibold text-ink">Date for bills with none</span>
                      <input
                        type="date"
                        value={settings.fallbackDate ?? ""}
                        onChange={(e) => setSettings({ ...settings, fallbackDate: e.target.value || null })}
                        className="rounded-lg border border-line bg-surface px-2 py-1"
                      />
                    </label>
                    <div className="flex flex-col justify-center gap-0.5">
                      <span>Prices are read as before-GST rates; GST is added on top.</span>
                      <span>Stock is deducted from the sheet's batch (or the product's first batch).</span>
                    </div>
                  </div>

                  <div className="overflow-auto rounded-xl border border-line">
                    <table className="app-sheet w-full text-xs">
                      <thead className="sticky top-0 bg-canvas text-left text-ink-3">
                        <tr>
                          <th className="p-2"><input type="checkbox" checked={excluded.size === 0} onChange={(e) => setExcluded(e.target.checked ? new Set() : new Set(bills.map((b) => b.key)))} /></th>
                          <th className="p-2">Sheet</th>
                          <th className="p-2">Sheet inv. no</th>
                          <th className="p-2">Date</th>
                          <th className="p-2">Customer</th>
                          <th className="p-2 text-right">Lines</th>
                          <th className="p-2 text-right">Before GST</th>
                          <th className="p-2 text-right">Sheet says</th>
                          <th className="p-2">Notes / result</th>
                        </tr>
                      </thead>
                      <tbody>
                        {drafts.map((d) => {
                          const b = d.bill;
                          const sub = billSubtotal(b);
                          const off = b.sheetTotals.sub !== null && Math.abs(sub - b.sheetTotals.sub) > 1;
                          const out = outcomes.get(b.key);
                          return (
                            <tr key={b.key} className={`border-t border-line-soft ${d.included ? "" : "opacity-45"}`}>
                              <td className="p-2">
                                <input
                                  type="checkbox"
                                  checked={d.included}
                                  onChange={(e) => {
                                    const next = new Set(excluded);
                                    if (e.target.checked) next.delete(b.key);
                                    else next.add(b.key);
                                    setExcluded(next);
                                  }}
                                />
                              </td>
                              <td className="max-w-[10rem] truncate p-2" title={b.sheet}>{b.sheet.trim()}</td>
                              <td className="p-2">{b.invoiceNo ?? "—"}</td>
                              <td className="p-2">
                                <input
                                  type="date"
                                  value={d.date}
                                  onChange={(e) => setDateEdit({ ...dateEdit, [b.key]: e.target.value })}
                                  className={`rounded border px-1 py-0.5 ${d.date ? "border-line" : "border-danger-line bg-danger-bg"}`}
                                />
                              </td>
                              <td className="p-2">
                                <input
                                  value={nameEdit[b.key] ?? b.customerName}
                                  onChange={(e) => setNameEdit({ ...nameEdit, [b.key]: e.target.value })}
                                  className="w-48 rounded border border-line px-1 py-0.5"
                                />
                              </td>
                              <td className="p-2 text-right">{b.lines.length}</td>
                              <td className="p-2 text-right">{inr(sub)}</td>
                              <td className={`p-2 text-right ${off ? "font-semibold text-warn" : ""}`} title={off ? "The sheet's own sub-total differs from its lines" : undefined}>
                                {inr(b.sheetTotals.sub)}
                              </td>
                              <td className="p-2">
                                {out ? (
                                  out.status === "filed" ? (
                                    <span className="text-ok">
                                      Filed as {out.serverNumber ?? "—"} · {inr(out.serverTotal)}
                                      {b.sheetTotals.grand !== null && out.serverTotal !== null && out.serverTotal !== undefined && Math.abs(out.serverTotal - b.sheetTotals.grand) > 1
                                        ? ` (sheet ${inr(b.sheetTotals.grand)})`
                                        : ""}
                                    </span>
                                  ) : (
                                    <span className="text-danger">{out.message}</span>
                                  )
                                ) : (
                                  <span className="text-warn" title={b.issues.join("\n")}>
                                    {[...b.issues, ...(b.invoiceNo && (numberCounts.get(b.invoiceNo) ?? 0) > 1 ? [] : [])].slice(0, 1).join("")}
                                    {b.issues.length > 1 ? ` (+${b.issues.length - 1})` : ""}
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {parsed.skipped.length > 0 && (
                    <details className="rounded-xl border border-line bg-canvas p-3 text-xs text-ink-2">
                      <summary className="cursor-pointer font-semibold text-ink">{parsed.skipped.length} sheet(s) skipped</summary>
                      <ul className="mt-2 list-disc pl-5">
                        {parsed.skipped.map((s) => (
                          <li key={s.sheet}>
                            <b>{s.sheet.trim()}</b> — {s.reason}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              )}

              {tab === "products" && (
                <div className="space-y-2">
                  <p className="text-xs text-ink-3">
                    Each name below is how the sheets spell a product. Close matches are pre-selected; check the ones under 92%. Anything you leave as “Create” becomes a new
                    product with the sheet's MRP, rate and GST.
                  </p>
                  <div className="overflow-auto rounded-xl border border-line">
                    <table className="app-sheet w-full text-xs">
                      <thead className="bg-canvas text-left text-ink-3">
                        <tr>
                          <th className="p-2">Name on the sheet</th>
                          <th className="p-2 text-right">Lines</th>
                          <th className="p-2">Bill it as</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...productRows]
                          .sort((a, b) => (a.ranked[0]?.score ?? 0) - (b.ranked[0]?.score ?? 0))
                          .map((row) => (
                            <tr key={row.norm} className="border-t border-line-soft">
                              <td className="p-2">{row.name}</td>
                              <td className="p-2 text-right">{row.lines}</td>
                              <td className="p-2">
                                <ProductPicker
                                  value={productChoice(row)}
                                  candidates={row.ranked.map((m) => ({ id: m.item.id, name: m.item.name, score: m.score }))}
                                  onChange={(c) => setProductPick({ ...productPick, [row.norm]: c })}
                                />
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {tab === "customers" && (
                <div className="overflow-auto rounded-xl border border-line">
                  <table className="app-sheet w-full text-xs">
                    <thead className="bg-canvas text-left text-ink-3">
                      <tr>
                        <th className="p-2">Name on the sheet</th>
                        <th className="p-2 text-right">Bills</th>
                        <th className="p-2">Bill to</th>
                      </tr>
                    </thead>
                    <tbody>
                      {customerRows.map((row) => (
                        <tr key={row.norm} className="border-t border-line-soft">
                          <td className="p-2">{row.name}</td>
                          <td className="p-2 text-right">{row.bills}</td>
                          <td className="p-2">
                            <PartyPicker
                              value={customerChoice(row)}
                              candidates={row.ranked.map((m) => ({ id: m.item.id, name: m.item.name, score: m.score }))}
                              directory={customers}
                              onChange={(c) => setPartyPick({ ...partyPick, [row.norm]: c })}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {tab === "columns" && (
                <div className="space-y-2">
                  <p className="text-xs text-ink-3">
                    How each column heading was understood. If a heading was read wrongly, change it here — every sheet with that heading is re-read.
                  </p>
                  <div className="overflow-auto rounded-xl border border-line">
                    <table className="app-sheet w-full text-xs">
                      <thead className="bg-canvas text-left text-ink-3">
                        <tr>
                          <th className="p-2">Heading</th>
                          <th className="p-2 text-right">Sheets</th>
                          <th className="p-2">Read as</th>
                        </tr>
                      </thead>
                      <tbody>
                        {parsed.headings.map((h) => (
                          <tr key={h.norm} className="border-t border-line-soft">
                            <td className="p-2">{h.text}</td>
                            <td className="p-2 text-right">{h.sheets}</td>
                            <td className="p-2">
                              <select
                                value={overrides[h.norm] ?? h.role}
                                onChange={(e) => setOverrides({ ...overrides, [h.norm]: e.target.value as Role })}
                                className="rounded-lg border border-line bg-surface px-2 py-1"
                              >
                                {ROLE_ORDER.map((r) => (
                                  <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                                ))}
                              </select>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}

          {stage === "running" && (
            <div className="mt-4 rounded-xl border border-line bg-canvas p-4 text-xs text-ink-2">
              <div className="flex items-center gap-2 font-semibold text-ink">
                <Loader2 className="h-4 w-4 animate-spin text-accent" /> {progress.phase} — {progress.done} of {progress.total}
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded bg-line">
                <div className="h-full bg-accent" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
              </div>
              <button onClick={() => (stopRef.current = true)} className="mt-3 rounded-lg border border-line px-3 py-1 font-semibold">
                Stop after the current bill
              </button>
            </div>
          )}

          {stage === "done" && (
            <div className="mt-4 space-y-2 rounded-xl border border-line bg-canvas p-4 text-xs">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                <CheckCircle2 className="h-4 w-4 text-ok" /> {filed} invoice(s) filed{failed ? `, ${failed} failed` : ""}.
              </div>
              {setupNotes.map((n) => (
                <div key={n} className="text-danger">{n}</div>
              ))}
              <div className="text-ink-3">
                The store issued its own invoice numbers. The sheet's number is kept as the import reference, so running this file again will not file a bill twice.
              </div>
            </div>
          )}
        </div>

        {stage === "review" && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-6 py-3">
            <div className="text-xs text-ink-2">
              {includedDrafts.length} invoice(s) · {newProducts} new product(s) · {newCustomers} new customer(s)
              {missingDate > 0 && <span className="ml-2 font-semibold text-danger">{missingDate} without a date</span>}
            </div>
            {confirming ? (
              <div className="flex items-center gap-2 text-xs">
                <span className="font-semibold text-ink">
                  File {includedDrafts.length - missingDate} invoices, which deduct stock and post to the ledger?
                </span>
                <button onClick={() => setConfirming(false)} className="rounded-lg border border-line px-3 py-1.5 font-semibold">Not yet</button>
                <button onClick={() => start(false)} className="rounded-lg bg-accent px-3 py-1.5 font-semibold text-accent-ink">Yes, import</button>
              </div>
            ) : (
              <button
                disabled={includedDrafts.length - missingDate === 0}
                onClick={() => setConfirming(true)}
                className="rounded-lg bg-accent px-4 py-1.5 text-xs font-semibold text-accent-ink disabled:opacity-40"
              >
                Import {includedDrafts.length - missingDate} invoices
              </button>
            )}
          </div>
        )}
        {stage === "done" && (
          <div className="flex items-center justify-end gap-2 border-t border-line px-6 py-3">
            {failed > 0 && (
              <>
                <button onClick={() => setStage("review")} className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold">Review failures</button>
                <button onClick={() => start(true)} className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink">Retry failed</button>
              </>
            )}
            <button onClick={onClose} className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold">Close</button>
          </div>
        )}
      </div>
    </div>
  );
};
