import { sqliteStorage } from "../db/sqliteStorage";
import { chargeHeadsStore, type ChargeHeadMaster } from "../masters/chargeHeadsStore";
import type {
  ChargeSpreadMethod,
  TaxEngineCalculatedCharge,
  TaxEngineChargeInput,
  TaxEngineDocumentTotals,
} from "../tax-engine/taxEngine";

/**
 * EXP-02 on the till. An income ledger keyed below a sale is priced by the same shared engine
 * the server runs (SYNC-007): the charge's money is attributed to the goods lines, its GST is
 * billed at the ledger's own SAC rate into the payable, and the row the till stores carries the
 * exact figures that priced the printed bill.
 *
 * Resolution turns a head code into this store's own head presets (rule R12); nothing here
 * decides a number.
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
 * The bill's own payload rows, read back as resolved lines — used by the offline fallback,
 * which recomputes the same document from the payload it is about to queue.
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

/** Take a bill's charge rows out, with the per-line spread they generated. */
export async function removeInvoiceCharges(invoiceId: string): Promise<void> {
  const key = String(invoiceId || "");
  if (!key) return;

  const rows = (await sqliteStorage.findAll<Record<string, any>>("invoice_charges")).filter(
    (row) => String(row.invoice_id) === key
  );
  if (rows.length === 0) return;

  const chargeIds = new Set(rows.map((row) => String(row.id)));
  const allocations = await sqliteStorage.findAll<Record<string, any>>("invoice_charge_allocations");
  for (const allocation of allocations) {
    if (chargeIds.has(String(allocation.invoice_charge_id))) {
      await sqliteStorage.deleteRecord("invoice_charge_allocations", String(allocation.id));
    }
  }
  for (const row of rows) {
    await sqliteStorage.deleteRecord("invoice_charges", String(row.id));
  }
}

/**
 * Write the engine's charge numbers onto the bill: the charge row, and the paisa-exact share of
 * it each goods line took. Rows are keyed by the till's external id, so a re-post updates the
 * same row; a charge a re-post did not send is deleted, because a removed charge leaves no trace.
 */
export async function postInvoiceCharges(args: {
  invoiceId: string;
  charges: ResolvedInvoiceCharge[];
  result: TaxEngineDocumentTotals;
  itemIdsByLine: Record<string, string>;
  createdBy?: string;
}): Promise<void> {
  const storeId = sqliteStorage.getActiveStoreId() || "";
  const now = Date.now();

  const existing = (await sqliteStorage.findAll<Record<string, any>>("invoice_charges")).filter(
    (row) => String(row.invoice_id) === args.invoiceId
  );

  if (args.charges.length === 0) {
    for (const row of existing) {
      await sqliteStorage.deleteRecord("invoice_charges", String(row.id));
    }
    const staleAllocations = await sqliteStorage.findAll<Record<string, any>>("invoice_charge_allocations");
    for (const allocation of staleAllocations) {
      if (existing.some((row) => String(row.id) === String(allocation.invoice_charge_id))) {
        await sqliteStorage.deleteRecord("invoice_charge_allocations", String(allocation.id));
      }
    }
    return;
  }

  const incoming = new Set(args.charges.map((c) => c.external_id));
  const existingByExternal = new Map<string, Record<string, any>>();
  for (const row of existing) {
    if (incoming.has(String(row.external_id))) {
      existingByExternal.set(String(row.external_id), row);
      continue;
    }
    await sqliteStorage.deleteRecord("invoice_charges", String(row.id));
  }

  const weights = (args.result.lines || []).map((line) => Number((line as any).gross_weight_kg) || 0);
  const lineIndex = new Map(
    (args.result.lines || []).map((line, idx) => [String(line.line_id), idx] as const)
  );

  for (const charge of args.charges) {
    const calculated = args.result.charges[charge.seq - 1] as TaxEngineCalculatedCharge | undefined;
    if (!calculated) continue;

    // A charge cached from the server is rewritten under the key it already has, so a re-post
// updates one row instead of leaving the server's copy beside the till's.
    const chargeId = String(
      existingByExternal.get(charge.external_id)?.id ?? `chg_${args.invoiceId}_${charge.external_id}`
    );
    const allocated = round2(
      (calculated.allocations || []).reduce((sum, a) => sum + a.allocated_amount, 0)
    );

    const basis = spreadBasis(calculated.spread_basis_used, args.result.lines, weights);
    const totalBasis = basis.reduce((sum, b) => sum + Math.abs(b), 0);

    await sqliteStorage.insertRecord("invoice_charges", chargeId, {
      id: chargeId,
      external_id: charge.external_id,
      store_id: storeId,
      invoice_id: args.invoiceId,
      seq: charge.seq,
      head_code: charge.head_code,
      head_name: charge.head_name,
      note: charge.note,
      spread_method: calculated.spread_method,
      spread_basis_used: calculated.spread_basis_used,
      // The ledger's assessable answer that priced this bill is what is stored (PUR-016).
      include_in_assessable: calculated.include_in_assessable ? 1 : 0,
      place_of_supply: charge.place_of_supply,
      sac_code: calculated.sac_code,
      amount: calculated.amount,
      gst_percent: calculated.gst_rate,
      taxable_amount: calculated.taxable_amount,
      cgst_amount: calculated.cgst_amount,
      sgst_amount: calculated.sgst_amount,
      igst_amount: calculated.igst_amount,
      cess_amount: calculated.cess_amount,
      total_amount: calculated.total_amount,
      allocated_amount: allocated,
      reversed_amount: 0,
      source: charge.source,
      created_by: args.createdBy ?? null,
      created_at: now,
      updated_at: now,
    });

    const allocationRows: Record<string, unknown>[] = [];
    (calculated.allocations || []).forEach((allocation, idx) => {
      // The engine only fills line_id when its caller did; the cart's line builder leaves it
      // out, so position in the allocation list is the fallback identity.
      const lineId = allocation.line_id !== undefined ? String(allocation.line_id) : String(idx);
      const itemId = args.itemIdsByLine[lineId] ?? args.itemIdsByLine[String(idx)];
      if (!itemId) return;

      const basisAmount = basis[lineIndex.get(lineId) ?? idx] ?? 0;
      allocationRows.push({
        id: `${chargeId}|${lineId}`,
        store_id: storeId,
        invoice_charge_id: chargeId,
        invoice_item_id: itemId,
        basis_amount: basisAmount,
        basis_share: totalBasis > 0 ? basisAmount / totalBasis : 0,
        allocated_amount: allocation.allocated_amount,
        is_remainder_paisa: allocation.is_remainder_paisa ? 1 : 0,
        created_at: now,
        updated_at: now,
      });
    });

    const existingAllocations = (
      await sqliteStorage.findAll<Record<string, any>>("invoice_charge_allocations")
    ).filter((a) => String(a.invoice_charge_id) === chargeId);
    const keep = new Set(allocationRows.map((a) => String(a.id)));
    for (const stale of existingAllocations) {
      if (!keep.has(String(stale.id))) {
        await sqliteStorage.deleteRecord("invoice_charge_allocations", String(stale.id));
      }
    }
    for (const allocation of allocationRows) {
      await sqliteStorage.insertRecord("invoice_charge_allocations", String(allocation.id), allocation);
    }
  }
}

/**
 * The server returns its own charge rows on the authoritative response. They are written under
 * the bill's canonical key, with each allocation pointing at the local line key the same
 * response produced (`item_<server item id>`).
 */
export async function cacheServerInvoiceCharges(
  serverCharges: any[],
  canonicalInvoiceId: string,
  storeId: string,
  /** How this caller keys its local line rows; the POST path prefixes, a pulled mirror does not. */
  itemIdFor: (serverItemId: string) => string = (id) => `item_${id}`
): Promise<void> {
  await removeInvoiceCharges(canonicalInvoiceId);

  const now = Date.now();
  for (const charge of Array.isArray(serverCharges) ? serverCharges : []) {
    if (!charge) continue;
    const chargeId = `srvchg_${String(charge.id ?? charge.external_id ?? Math.random())}`;
    await sqliteStorage.insertRecord("invoice_charges", chargeId, {
      id: chargeId,
      external_id: charge.external_id ?? null,
      store_id: storeId,
      invoice_id: canonicalInvoiceId,
      seq: Number(charge.seq) || 0,
      head_code: charge.head_code,
      head_name: charge.head_name,
      note: charge.note ?? null,
      spread_method: charge.spread_method,
      spread_basis_used: charge.spread_basis_used,
      include_in_assessable: charge.include_in_assessable ? 1 : 0,
      place_of_supply: charge.place_of_supply ?? null,
      sac_code: charge.sac_code ?? null,
      amount: Number(charge.amount) || 0,
      gst_percent: Number(charge.gst_percent) || 0,
      taxable_amount: Number(charge.taxable_amount) || 0,
      cgst_amount: Number(charge.cgst_amount) || 0,
      sgst_amount: Number(charge.sgst_amount) || 0,
      igst_amount: Number(charge.igst_amount) || 0,
      cess_amount: Number(charge.cess_amount) || 0,
      total_amount: Number(charge.total_amount) || 0,
      allocated_amount: Number(charge.allocated_amount) || 0,
      reversed_amount: Number(charge.reversed_amount) || 0,
      source: charge.source ?? "manual",
      created_by: charge.created_by ?? null,
      created_at: now,
      updated_at: now,
    });

    for (const allocation of Array.isArray(charge.allocations) ? charge.allocations : []) {
      if (!allocation || allocation.invoice_item_id === undefined || allocation.invoice_item_id === null) {
        continue;
      }
      const allocationId = `${chargeId}|${String(allocation.invoice_item_id)}`;
      await sqliteStorage.insertRecord("invoice_charge_allocations", allocationId, {
        id: allocationId,
        store_id: storeId,
        invoice_charge_id: chargeId,
        invoice_item_id: itemIdFor(String(allocation.invoice_item_id)),
        basis_amount: Number(allocation.basis_amount) || 0,
        basis_share: Number(allocation.basis_share) || 0,
        allocated_amount: Number(allocation.allocated_amount) || 0,
        is_remainder_paisa: allocation.is_remainder_paisa ? 1 : 0,
        created_at: now,
        updated_at: now,
      });
    }
  }
}

function spreadBasis(
  basisUsed: string,
  lines: TaxEngineDocumentTotals["lines"],
  weights: number[]
): number[] {
  return lines.map((line, idx) =>
    basisUsed === "quantity"
      ? Number(line.total_units) || 0
      : basisUsed === "weight"
        ? weights[idx] || 0
        : Number(line.taxable_amount) || 0
  );
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}