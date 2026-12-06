import { chargeHeadsStore, type ChargeHeadMaster } from "../masters/chargeHeadsStore";
import type {
  ChargeItcEligibility,
  ChargeSpreadMethod,
  ChargeTreatment,
  TaxEngineChargeInput,
  TaxEngineLineInput,
} from "../tax-engine/taxEngine";
import type { PurchaseLineItemInput } from "./purchaseService";

/**
 * CR-C on the till. A charge line is turned into what the shared tax engine prices, so the
 * screen's totals bar, the printed bill and the store's own row are the same paisa (SYNC-007).
 *
 * Nothing here decides a number and nothing here writes a row: the store prices the bill it
 * ingests, books the expense register, spreads the landed cost and posts the supplier's balance
 * (ONL-001). This module is the one resolver the screen and the push payload share, so the bill
 * leaving this machine is exactly the bill the screen showed.
 */

export type ChargeSource = "manual" | "legacy_freight" | "return_reversal";

export interface PurchaseChargeInput {
  external_id?: string;
  /** Head code or head name — resolved against this store's own heads (rule R12). */
  head_code: string;
  head_name?: string;
  note?: string | null;
  amount: number;
  gst_percent: number;
  cess_percent?: number;
  treatment?: ChargeTreatment;
  spread_method?: ChargeSpreadMethod;
  itc_eligibility?: ChargeItcEligibility;
  /**
   * The ledger's "include in assessable value": the charge joins each goods line's taxable
   * value and GST is recomputed at the item's own rate. Carried from the head unless stated.
   */
  include_in_assessable?: boolean;
  is_rcm?: boolean;
  paid_separately?: boolean;
  paid_to_label?: string | null;
  place_of_supply?: string | null;
  sac_code?: string | null;
  /** Where the line came from; a grid row keyed from a legacy Freight field says so. */
  source?: ChargeSource;
  seq?: number;
}

export interface ResolvedCharge extends TaxEngineChargeInput {
  charge_id: string;
  external_id: string;
  seq: number;
  head_code: string;
  head_name: string;
  note: string | null;
  place_of_supply: string | null;
  source: ChargeSource;
  include_in_assessable: boolean;
}

const PAISA = 0.005;

/**
 * Turn the operator's charge lines into engine inputs, filled from this store's own heads.
 * A head the store does not have is refused rather than invented, because a charge posted
 * against a foreign head could never be reassigned or totalled in that store's registers.
 */
export async function resolveCharges(
  charges: PurchaseChargeInput[],
  documentPlaceOfSupply?: string | null
): Promise<ResolvedCharge[]> {
  return resolveChargesWith(await chargeHeadsStore.getAllHeads(), charges, documentPlaceOfSupply);
}

/**
 * The same resolution against heads the caller already holds. The purchase screen prices its
 * totals from this on every keystroke, so it cannot wait on the master each time — and it must
 * not keep a second copy of these rules either, or the screen and the posted bill disagree.
 */
export function resolveChargesWith(
  heads: ChargeHeadMaster[],
  charges: PurchaseChargeInput[],
  documentPlaceOfSupply?: string | null
): ResolvedCharge[] {
  const resolved: ResolvedCharge[] = [];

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

    const allowed = head.allowed_sign;
    if (amount < 0 && allowed === "positive") {
      throw new Error(`A negative amount is not allowed on the charge head "${head.name}".`);
    }
    if (amount > 0 && allowed === "negative") {
      throw new Error(`Only a credit (negative) amount is allowed on "${head.name}".`);
    }

    // The engine taxes a document, not a line: a charge claiming its own place of supply
    // would be silently ignored, so it is refused instead — same rule the server applies.
    if (
      raw.place_of_supply &&
      documentPlaceOfSupply &&
      String(raw.place_of_supply) !== String(documentPlaceOfSupply)
    ) {
      throw new Error(
        "A charge is taxed by the place of supply of its supplier bill, not its own."
      );
    }

    const seq = resolved.length + 1;
    const externalId = raw.external_id?.trim() || `chg-${head.code}-${amount}`;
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
      gst_percent: Number(raw.gst_percent) || 0,
      cess_percent: Number(raw.cess_percent) || 0,
      // An assessable charge is always an add-to-cost: its GST is the goods' own rate.
      treatment: includeInAssessable ? "add_to_cost" : raw.treatment ?? head.default_treatment,
      spread_method: raw.spread_method ?? head.default_spread_method,
      itc_eligibility: raw.itc_eligibility ?? head.default_itc_eligibility,
      include_in_assessable: includeInAssessable,
      is_rcm: Boolean(raw.is_rcm),
      paid_separately: Boolean(raw.paid_separately),
      paid_to_label: raw.paid_to_label ?? null,
      sac_code: raw.sac_code || head.sac_code || undefined,
      place_of_supply: raw.place_of_supply ?? documentPlaceOfSupply ?? null,
      source: raw.source ?? "manual",
    });
  }

  return resolved;
}

/**
 * PUR-017: a bill keyed before CR-C carried one freight scalar. It enters the same path as a
 * Freight charge at 0% GST, so nothing is re-taxed and no historic total is restated.
 */
export async function legacyFreightCharge(
  freightCharges: number,
  documentPlaceOfSupply?: string | null
): Promise<ResolvedCharge[]> {
  if (Math.abs(Number(freightCharges) || 0) < PAISA) return [];

  return resolveCharges(
    [
      {
        head_code: "FREIGHT",
        amount: Number(freightCharges),
        gst_percent: 0,
        treatment: "add_to_cost",
        spread_method: "value",
        itc_eligibility: "eligible",
        note: "Legacy freight carried over from a pre-charges bill",
      },
    ],
    documentPlaceOfSupply
  ).then((list) => list.map((c) => ({ ...c, source: "legacy_freight" as const })));
}

function findHead(
  heads: Awaited<ReturnType<typeof chargeHeadsStore.getAllHeads>>,
  needle: string
) {
  const query = String(needle || "").trim().toLowerCase();
  if (!query) return null;
  return (
    heads.find((h) => h.code.toLowerCase() === query) ||
    heads.find((h) => h.name.toLowerCase() === query) ||
    null
  );
}

/**
 * Purchase lines in the shape the shared engine expects. One builder for the totals bar, the
 * posted document and the push payload, so the screen can never show a different number than
 * the bill it saves.
 */
export function engineLines(
  lines: PurchaseLineItemInput[],
  opts: { taxInclusive: boolean; rateBasis?: "ptr" | "mrp" | "pts" | "ptss" | "sel_rate" }
): TaxEngineLineInput[] {
  return (lines || []).map((line, idx) => {
    const discountType = line.discount_type;
    return {
      line_id: String(idx),
      product_id: line.product_id,
      product_name: line.product_name,
      hsn_code: line.hsn_code,
      qty: Math.max(0, line.pack_qty ?? line.qty ?? 0),
      loose_qty: Math.max(0, line.loose_qty || 0),
      free_qty: Math.max(0, line.free_qty || 0),
      free_loose_qty: Math.max(0, line.free_loose_qty || 0),
      units_per_pack: Math.max(1, line.units_per_pack || 1),
      unit_price: line.purchase_rate,
      mrp: line.mrp,
      rate_basis: opts.rateBasis || "ptr",
      discount_percent: discountType === "amount" ? 0 : line.discount_percent || 0,
      discount_amount: discountType === "percent" ? 0 : line.discount_amount || 0,
      gst_percent: line.gst_percent,
      cess_percent: line.cess_percent || 0,
      // CR-C D1: weight is entered per line at purchase so a weight-spread charge needs no
      // master data; absent weight makes the engine fall back to value for the whole charge.
      gross_weight_kg:
        line.gross_weight_kg === undefined || line.gross_weight_kg === null
          ? null
          : Number(line.gross_weight_kg),
      is_tax_inclusive: opts.taxInclusive,
    };
  });
}

/** The charge lines exactly as the server's sync ingest expects them. */
export function chargePayload(charges: ResolvedCharge[]): Record<string, unknown>[] {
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
    itc_eligibility: c.itc_eligibility,
    include_in_assessable: c.include_in_assessable ? 1 : 0,
    is_rcm: c.is_rcm ? 1 : 0,
    paid_separately: c.paid_separately ? 1 : 0,
    paid_to_label: c.paid_to_label,
    place_of_supply: c.place_of_supply,
    sac_code: c.sac_code,
    source: c.source,
  }));
}

