import { command } from "../../data/commands";
import { saveDocument } from "../../data/serverDocuments";
import { listParties, listProducts, masterWriteKey, saveParty, saveProduct } from "../../data/serverMasters";
import { ServerRefusal } from "../../data/transport";
import type { Named } from "./nameMatching";
import { normName } from "./nameMatching";
import type { ParsedBill, ParsedLine } from "./sheetParser";

/**
 * Files parsed sheet-invoices through the till's ordinary doors. Nothing here writes to the book
 * itself: products and customers go through `saveProduct` / `saveParty`, every invoice through the
 * same `invoice.create` command a counter sale uses — so the server numbers it, prices its tax,
 * moves the batch stock and refuses what a live sale would refuse.
 */
export interface CatalogProduct extends Named {
  gst: number | null;
  mrp: number | null;
}

export type ProductChoice = { kind: "match"; id: string | number; name: string } | { kind: "create" } | { kind: "skip" };
export type PartyChoice = { kind: "match"; id: string | number; name: string } | { kind: "create" } | { kind: "walkin" };

export type PaymentPlan = "credit" | "cash";

export interface ImportSettings {
  payment: PaymentPlan;
  /** Send the GST % written on the sheet; off → the product master's own rate decides. */
  useSheetGst: boolean;
  /** Date for a bill whose sheet carries none (YYYY-MM-DD). */
  fallbackDate: string | null;
}

export interface BillOutcome {
  key: string;
  status: "filed" | "failed";
  serverNumber?: string | null;
  serverTotal?: number | null;
  message?: string;
}

const PAGE = 500;
const MAX_PAGES = 60;

async function loadAll(
  read: (params: { page: number; page_size: number; type?: string }) => Promise<Record<string, unknown>[]>,
  type?: string,
): Promise<Record<string, unknown>[]> {
  const all: Record<string, unknown>[] = [];
  let firstOfPrevious: unknown = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const rows = await read({ page, page_size: PAGE, type });
    if (rows.length === 0) break;
    // A door that ignores paging answers the same list every time; stop rather than loop on it.
    if (page > 1 && rows[0]?.id === firstOfPrevious) break;
    if (page === 1) firstOfPrevious = rows[0]?.id;
    all.push(...rows);
    if (rows.length < PAGE) break;
  }
  return all;
}

export async function loadProductCatalog(): Promise<CatalogProduct[]> {
  const rows = await loadAll((p) => listProducts({ page: p.page, page_size: p.page_size, force: true }));
  return rows
    .filter((r) => r.id !== undefined && r.name)
    .map((r) => ({
      id: r.id as string | number,
      name: String(r.name),
      gst: r.gst_percent === undefined || r.gst_percent === null ? null : Number(r.gst_percent),
      mrp: r.mrp === undefined || r.mrp === null ? null : Number(r.mrp),
    }));
}

export async function loadCustomerDirectory(): Promise<Named[]> {
  const rows = await loadAll((p) => listParties({ page: p.page, page_size: p.page_size, type: "customer", force: true }), "customer");
  return rows.filter((r) => r.id !== undefined && r.name).map((r) => ({ id: r.id as string | number, name: String(r.name) }));
}

function money(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** What the sheet's own lines come to before GST, priced the way the file will price them. */
export function billSubtotal(bill: ParsedBill): number {
  return bill.lines.reduce((sum, l) => sum + (l.qty > 0 && l.rate !== null ? l.qty * l.rate : 0), 0);
}

export function billTaxEstimate(bill: ParsedBill): number {
  return bill.lines.reduce((sum, l) => sum + (l.qty > 0 && l.rate !== null ? (l.qty * l.rate * (l.gst ?? 0)) / 100 : 0), 0);
}

export function externalIdFor(bill: ParsedBill, number: string | null, date: string | null): string {
  const base = (number ?? bill.sheet).replace(/\s+/g, " ").trim();
  return `sheetimp:${base}:${date ?? "nodate"}`.slice(0, 100);
}

export interface BillDraft {
  bill: ParsedBill;
  date: string;
  customerName: string;
}

export function buildInvoicePayload(
  draft: BillDraft,
  productFor: (line: ParsedLine) => { id: string | number; name: string } | null,
  party: { id: string | number | null; name: string },
  settings: ImportSettings,
  externalId: string,
): Record<string, unknown> | null {
  const items: Record<string, unknown>[] = [];
  for (const line of draft.bill.lines) {
    if (!(line.qty > 0) || line.rate === null) continue;
    const product = productFor(line);
    if (!product) continue;
    items.push({
      product_id: product.id,
      product_name: product.name,
      batch_no: line.batch ?? undefined,
      expiry_date: line.expiry ?? undefined,
      qty: line.qty,
      free_qty: line.free > 0 ? line.free : 0,
      unit_price: money(line.rate),
      discount_percent: line.discountPercent ?? 0,
      ...(settings.useSheetGst && line.gst !== null ? { gst_percent: line.gst } : {}),
    });
  }
  if (items.length === 0) return null;

  const sheetGrand = draft.bill.sheetTotals.grand;
  const estimate = money(billSubtotal(draft.bill) + billTaxEstimate(draft.bill));
  const settle = money(sheetGrand ?? estimate);

  return {
    external_id: externalId,
    idempotency_key: externalId,
    invoice_date: draft.date,
    customer_id: party.id ?? undefined,
    customer_name: party.name,
    customer_phone: draft.bill.phone ?? undefined,
    customer_gstin: draft.bill.gstin ?? undefined,
    // The sheet prices are taxable values; GST is added on top, as the sheets' own footers do.
    tax_mode: "exclusive",
    payment_mode: settings.payment === "cash" ? "Cash" : "Credit",
    paid_amount: settings.payment === "cash" ? settle : 0,
    payments: settings.payment === "cash" ? [{ mode: "Cash", amount: settle }] : [],
    items,
  };
}

function refusalText(error: unknown): string {
  if (error instanceof ServerRefusal) {
    const body = error.body as Record<string, unknown> | null;
    const detail = body && typeof body.message === "string" ? body.message : null;
    const hint = body && typeof body.hint === "string" ? ` ${body.hint}` : "";
    return `${detail ?? error.message}${hint}`.trim();
  }
  return error instanceof Error ? error.message : String(error);
}

export interface RunInput {
  drafts: BillDraft[];
  /** Normalised sheet product name → what to bill it as. */
  productChoices: Map<string, ProductChoice>;
  /** Normalised sheet customer name → whom to bill. */
  partyChoices: Map<string, PartyChoice>;
  settings: ImportSettings;
  numberCounts: Map<string, number>;
  onProgress: (done: number, total: number, last: BillOutcome | null, phase: string) => void;
  shouldStop: () => boolean;
}

export async function runImport(input: RunInput): Promise<BillOutcome[]> {
  const { drafts, productChoices, partyChoices, settings } = input;
  const total = drafts.length;
  const outcomes: BillOutcome[] = [];

  // 1. New products, once each, from the first line that names them.
  const createdProducts = new Map<string, { id: string | number; name: string }>();
  const firstLine = new Map<string, ParsedLine>();
  for (const d of drafts) for (const l of d.bill.lines) if (!firstLine.has(normName(l.product))) firstLine.set(normName(l.product), l);
  const toCreate = [...productChoices.entries()].filter(([, c]) => c.kind === "create");
  let made = 0;
  for (const [norm] of toCreate) {
    if (input.shouldStop()) break;
    const line = firstLine.get(norm);
    if (!line) continue;
    input.onProgress(0, total, null, `Creating product ${++made} of ${toCreate.length}`);
    try {
      const reply = await saveProduct(
        {
          name: line.product,
          print_name: line.product,
          ...(line.hsn ? { hsn_sac_code: line.hsn } : {}),
          mrp: line.mrp ?? line.rate ?? 0,
          sel_rate: line.rate ?? line.mrp ?? 0,
          ptr: line.rate ?? 0,
          gst_percent: line.gst ?? 0,
          units_per_pack: 1,
        },
        { key: masterWriteKey("product") },
      );
      createdProducts.set(norm, { id: reply.id, name: line.product });
    } catch (error) {
      createdProducts.set(norm, { id: "", name: line.product });
      outcomes.push({ key: `product:${line.product}`, status: "failed", message: `Could not create product "${line.product}": ${refusalText(error)}` });
    }
  }

  // 2. New customers.
  const createdParties = new Map<string, { id: string | number; name: string }>();
  const wantParty = new Map<string, BillDraft>();
  for (const d of drafts) if (partyChoices.get(normName(d.customerName))?.kind === "create") wantParty.set(normName(d.customerName), d);
  let madeParty = 0;
  for (const [norm, d] of wantParty) {
    if (input.shouldStop()) break;
    input.onProgress(0, total, null, `Creating customer ${++madeParty} of ${wantParty.size}`);
    try {
      const reply = await saveParty(
        {
          type: "customer",
          name: d.customerName,
          ...(d.bill.phone ? { phone: d.bill.phone } : {}),
          ...(d.bill.gstin ? { gstin: d.bill.gstin } : {}),
          ...(d.bill.address ? { address: d.bill.address } : {}),
        },
        { key: masterWriteKey("party") },
      );
      createdParties.set(norm, { id: reply.id, name: d.customerName });
    } catch (error) {
      outcomes.push({ key: `customer:${d.customerName}`, status: "failed", message: `Could not create customer "${d.customerName}": ${refusalText(error)}` });
    }
  }

  // 3. The invoices, oldest first so the store's numbers follow the dates.
  const ordered = [...drafts].sort((a, b) => a.date.localeCompare(b.date));
  let done = 0;
  for (const draft of ordered) {
    if (input.shouldStop()) break;
    const norm = normName(draft.customerName);
    const choice = partyChoices.get(norm) ?? { kind: "walkin" as const };
    let party: { id: string | number | null; name: string };
    if (choice.kind === "match") party = { id: choice.id, name: choice.name };
    else if (choice.kind === "create") {
      const made1 = createdParties.get(norm);
      party = made1 ? { id: made1.id, name: made1.name } : { id: null, name: draft.customerName };
    } else party = { id: null, name: "Walk-in Customer" };

    const number = draft.bill.invoiceNo && (input.numberCounts.get(draft.bill.invoiceNo) ?? 0) === 1 ? draft.bill.invoiceNo : null;
    const externalId = externalIdFor(draft.bill, number, draft.date);

    const payload = buildInvoicePayload(
      draft,
      (line) => {
        const n = normName(line.product);
        const choiceP = productChoices.get(n);
        if (!choiceP || choiceP.kind === "skip") return null;
        if (choiceP.kind === "match") return { id: choiceP.id, name: choiceP.name };
        const created = createdProducts.get(n);
        return created && created.id !== "" ? created : null;
      },
      party,
      settings,
      externalId,
    );

    let outcome: BillOutcome;
    if (!payload) {
      outcome = { key: draft.bill.key, status: "failed", message: "Nothing to file: every line was skipped or has no price/quantity." };
    } else {
      try {
        const doc = await saveDocument(command("invoice.create", payload, externalId));
        const raw = doc.raw as Record<string, unknown>;
        outcome = {
          key: draft.bill.key,
          status: "filed",
          serverNumber: doc.number,
          serverTotal: raw.grand_total === undefined ? null : Number(raw.grand_total),
        };
      } catch (error) {
        outcome = { key: draft.bill.key, status: "failed", message: refusalText(error) };
      }
    }
    outcomes.push(outcome);
    done += 1;
    input.onProgress(done, total, outcome, "Filing invoices");
  }
  return outcomes;
}
