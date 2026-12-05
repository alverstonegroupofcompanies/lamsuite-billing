import { chargeHeadsStore, type ChargeHeadMaster } from "../masters/chargeHeadsStore";
import type { ChargeSpreadMethod, TaxEngineChargeInput } from "../tax-engine/taxEngine";

/**
 * EXP-02 on the till. An income ledger keyed below a sale is priced by the same shared engine
 * the server runs (SYNC-007): the charge's money is attributed to the goods lines, its GST is
 * billed at the ledger's own SAC rate into the payable.
 *
 * Resolution turns a head code into this store's own head presets (rule R12); nothing here
 * decides a number. What the engine answered with is not kept locally either — the bill is sent
 * with its `charges`, and the priced rows come back from the server
 * (`lib/data/serverInvoice.readInvoiceCharges`).
 */

export type InvoiceChargeSource = "manual" | "return_reversal";

export interface InvoiceChargeInput {
  external_id?: string;
  seq?: number;
  /** Head code or head name — resolved against this store's income heads (rule R12). */
  head_code: string;
  head_name?: string;
  note?: string | null;
  amount: number;
  gst_percent?: number;
  cess_percent?: number;
  spread_method?: ChargeSpreadMethod;
  include_in_assessable?: boolean;
  place_of_supply?: string | null;
  sac_code?: string | null;
}

/** One editable row in the billing screen's ledgers section, before it prices into the bill. */
export interface InvoiceChargeDraft {
  external_id: string;
  head_code: string;
  amount: number | null;
  include_in_assessable: boolean;
  gst_percent: number;
  spread_method: ChargeSpreadMethod;
}

export interface ResolvedInvoiceCharge extends TaxEngineChargeInput {
  external_id: string;
  seq: number;
  head_code: string;
  head_name: string;
  note: string | null;
  place_of_supply: string | null;
  include_in_assessable: boolean;
  source: InvoiceChargeSource;
}

const PAISA = 0.005;

let idCounter = 0;

/** A charge line's identity is the till's own; a re-post of the same bill reuses it. */
export function newChargeExternalId(): string {
  idCounter = (idCounter + 1) % 1000;
  return `chg_${Date.now()}_${Math.random().toString(16).slice(2, 6)}${idCounter}`;
}

/** The screen's rows in the shape the resolver reads. A blank amount is simply not billed. */
export function chargeInputsFromDrafts(drafts: InvoiceChargeDraft[]): InvoiceChargeInput[] {
  return (drafts || []).map((d) => ({
    external_id: d.external_id,
    head_code: d.head_code,
    amount: Number(d.amount) || 0,
    gst_percent: d.gst_percent,
    include_in_assessable: d.include_in_assessable,
    spread_method: d.spread_method,
  }));
}

/** Re-derive the editable rows from already-resolved charge lines (a recalled bill). */
export function chargeDraftsFromResolved(charges: ResolvedInvoiceCharge[]): InvoiceChargeDraft[] {
  return (charges || []).map((c) => ({
    external_id: c.external_id,
    head_code: c.head_code,
    amount: Number(c.amount) || 0,
    include_in_assessable: c.include_in_assessable,
    gst_percent: Number(c.gst_percent) || 0,
    spread_method: (c.spread_method as ChargeSpreadMethod) || "value",
  }));
}

export async function resolveInvoiceCharges(
  charges: InvoiceChargeInput[],
  documentPlaceOfSupply?: string | null
): Promise<ResolvedInvoiceCharge[]> {
  return resolveInvoiceChargesWith(
    await chargeHeadsStore.getAllHeads(),
    charges,
    documentPlaceOfSupply
  );
}

/**
 * The same resolution against heads the caller already holds, so the billing screen can price
 * every keystroke without reading the master again — and without a second copy of these rules.
 */
export function resolveInvoiceChargesWith(
  heads: ChargeHeadMaster[],
  charges: InvoiceChargeInput[],
  documentPlaceOfSupply?: string | null
): ResolvedInvoiceCharge[] {
  const resolved: ResolvedInvoiceCharge[] = [];

  for (const raw of charges || []) {
    if (!raw || typeof raw !== "object") continue;

    const amount = Number(raw.amount) || 0;
    if (Math.abs(amount) < PAISA) continue;

    const head = findHead(heads, raw.head_code);
    if (!head) {
      throw new Error(
        `Charge head "${String(raw.head_code || "").trim()}" does not exist in this store (rule R12).`
      );
    }
    if (!head.is_active) {
      throw new Error(`Charge head "${head.name}" is not active in this store.`);
    }
    if (head.ledger_type !== "income") {
      throw new Error(`"${head.name}" is an expense ledger and cannot be charged on a sale.`);
    }

    if (amount < 0 && head.allowed_sign === "positive") {
      throw new Error(`A negative amount is not allowed on the charge head "${head.name}".`);
    }
    if (amount > 0 && head.allowed_sign === "negative") {
      throw new Error(`Only a credit (negative) amount is allowed on "${head.name}".`);
    }

    if (
      raw.place_of_supply &&
      documentPlaceOfSupply &&
      String(raw.place_of_supply) !== String(documentPlaceOfSupply)
    ) {
      throw new Error(
        "A charge is taxed by the place of supply of its invoice, not its own."
      );
    }

    const seq = resolved.length + 1;
    const externalId = raw.external_id?.trim() || newChargeExternalId();
    const includeInAssessable =
      raw.include_in_assessable === undefined
        ? head.include_in_assessable === true
        : Boolean(raw.include_in_assessable);

    resolved.push({
      charge_id: externalId,
      external_id: externalId,
      seq,
      head_code: head.code,
      head_name: head.name,
      note: raw.note ?? null,
      amount,
      gst_percent: raw.gst_percent === undefined ? Number(head.gst_percent) || 0 : Number(raw.gst_percent) || 0,
      cess_percent: Number(raw.cess_percent) || 0,
      // An income charge is revenue attributed to the goods; an assessable one joins their
      // taxable value and is taxed at the items' own rate instead of its own.
      treatment: "add_to_cost",
      spread_method: raw.spread_method ?? head.default_spread_method,
      itc_eligibility: head.default_itc_eligibility,
      include_in_assessable: includeInAssessable,
      sac_code: raw.sac_code || head.sac_code || undefined,
      place_of_supply: raw.place_of_supply ?? documentPlaceOfSupply ?? null,
      source: "manual",
    });
  }

  return resolved;
}

function findHead(heads: ChargeHeadMaster[], needle: string): ChargeHeadMaster | null {
  const query = String(needle || "").trim().toLowerCase();
  if (!query) return null;
  return (
    heads.find((h) => h.code.toLowerCase() === query) ||
    heads.find((h) => h.name.toLowerCase() === query) ||
    null
  );
}

/**
 * Payload rows read back as resolved lines. A held cart the screen recalls and the
 * `charges` a filed bill answers with both rebuild their rows through here.
 */
export function chargesFromPayload(payloadCharges: any[] | undefined): ResolvedInvoiceCharge[] {
  return (Array.isArray(payloadCharges) ? payloadCharges : []).map((c, idx) => {
    const externalId = String(c?.external_id || newChargeExternalId());
    return {
      charge_id: externalId,
      external_id: externalId,
      seq: Number(c?.seq) || idx + 1,
      head_code: String(c?.head_code || ""),
      head_name: String(c?.head_name || c?.head_code || ""),
      note: c?.note ?? null,
      amount: Number(c?.amount) || 0,
      gst_percent: Number(c?.gst_percent) || 0,
      cess_percent: Number(c?.cess_percent) || 0,
      treatment: "add_to_cost",
      spread_method: c?.spread_method || "value",
      include_in_assessable: Boolean(c?.include_in_assessable),
      place_of_supply: c?.place_of_supply ?? null,
      sac_code: c?.sac_code || undefined,
      source: c?.source === "return_reversal" ? "return_reversal" : "manual",
    } as ResolvedInvoiceCharge;
  });
}

/** The charge lines exactly as the invoice POST and the sync push expect them. */
export function invoiceChargePayload(charges: ResolvedInvoiceCharge[]): Record<string, unknown>[] {
  return charges.map((c) => ({
    external_id: c.external_id,
    seq: c.seq,
    head_code: c.head_code,
    head_name: c.head_name,
    note: c.note,
    amount: c.amount,
    gst_percent: c.gst_percent,
    cess_percent: c.cess_percent || 0,
    treatment: c.treatment,
    spread_method: c.spread_method,
    include_in_assessable: c.include_in_assessable ? 1 : 0,
    place_of_supply: c.place_of_supply,
    sac_code: c.sac_code,
    source: c.source,
  }));
}

