import {
  createLookup,
  deleteLookup,
  listLookups,
  lookupReferences,
  masterWriteKey,
  resetLookups,
  updateLookup,
  type ServerLookup,
} from "../data/serverMasters";
import type {
  ChargeItcEligibility,
  ChargeSpreadMethod,
  ChargeTreatment,
} from "../tax-engine/taxEngine";

export type ChargeHeadAllowedSign = "positive" | "negative" | "both";

/**
 * EXP-02: a ledger's direction. An expense head is offered on a purchase bill,
 * an income head on a sale — the direction belongs to the ledger, not the row.
 */
export type ChargeHeadLedgerType = "expense" | "income";

export interface ChargeHeadMaster {
  id: string;
  type: "charge_head";
  name: string;
  code: string;
  sac_code?: string;
  ledger_type: ChargeHeadLedgerType;
  /** Own GST rate for the charge line, in percent. 0 means the charge is untaxed. */
  gst_percent: number;
  /** Yes: the charge joins the items' taxable value and GST is charged at the item rate. */
  include_in_assessable: boolean;
  default_treatment: ChargeTreatment;
  default_spread_method: ChargeSpreadMethod;
  default_itc_eligibility: ChargeItcEligibility;
  allowed_sign: ChargeHeadAllowedSign;
  is_active: boolean;
  store_id?: string;
  /** True when the row came from the server's default set, so reset may drop it. */
  seeded: boolean;
}

/**
 * The set the server seeds a store with (ChargeHeadDefaultsService). The till does
 * not seed anything — it is here so a screen and its tests can name the heads the
 * store gets back on a first read.
 */
export const DEFAULT_CHARGE_HEADS: Omit<
  ChargeHeadMaster,
  "id" | "type" | "store_id"
>[] = [
  {
    name: "Freight",
    code: "FREIGHT",
    sac_code: "996731",
    ledger_type: "expense",
    gst_percent: 0,
    include_in_assessable: false,
    default_treatment: "add_to_cost",
    default_spread_method: "value",
    default_itc_eligibility: "eligible",
    allowed_sign: "positive",
    is_active: true,
    seeded: true,
  },
  {
    name: "Packing",
    code: "PACKING",
    ledger_type: "expense",
    gst_percent: 0,
    include_in_assessable: false,
    default_treatment: "add_to_cost",
    default_spread_method: "value",
    default_itc_eligibility: "eligible",
    allowed_sign: "positive",
    is_active: true,
    seeded: true,
  },
  {
    name: "Loading/Unloading",
    code: "LOADING",
    ledger_type: "expense",
    gst_percent: 0,
    include_in_assessable: false,
    default_treatment: "add_to_cost",
    default_spread_method: "quantity",
    default_itc_eligibility: "eligible",
    allowed_sign: "positive",
    is_active: true,
    seeded: true,
  },
  {
    name: "Insurance",
    code: "INSURANCE",
    ledger_type: "expense",
    gst_percent: 0,
    include_in_assessable: false,
    default_treatment: "add_to_cost",
    default_spread_method: "value",
    default_itc_eligibility: "eligible",
    allowed_sign: "positive",
    is_active: true,
    seeded: true,
  },
  {
    name: "Other",
    code: "OTHER",
    ledger_type: "expense",
    gst_percent: 0,
    include_in_assessable: false,
    default_treatment: "expense",
    default_spread_method: "value",
    default_itc_eligibility: "eligible",
    allowed_sign: "both",
    is_active: true,
    seeded: true,
  },
  {
    name: "Courier Charges Collected",
    code: "COURIER",
    sac_code: "996812",
    ledger_type: "income",
    gst_percent: 18,
    include_in_assessable: false,
    default_treatment: "expense",
    default_spread_method: "value",
    default_itc_eligibility: "eligible",
    allowed_sign: "both",
    is_active: true,
    seeded: true,
  },
  {
    name: "Other Income",
    code: "OTHERINC",
    ledger_type: "income",
    gst_percent: 18,
    include_in_assessable: false,
    default_treatment: "expense",
    default_spread_method: "value",
    default_itc_eligibility: "eligible",
    allowed_sign: "both",
    is_active: true,
    seeded: true,
  },
];

/** A head already used by a posted bill — the bill is named so the operator can reassign. */
export interface ChargeHeadReference {
  purchase_id: string;
  invoice_number: string;
  amount: number;
}

const TREATMENTS: ChargeTreatment[] = ["add_to_cost", "expense"];
const SPREAD_METHODS: ChargeSpreadMethod[] = ["value", "quantity", "weight"];
const ITC_VALUES: ChargeItcEligibility[] = [
  "eligible",
  "ineligible",
  "blocked",
  "partial",
];
const SIGNS: ChargeHeadAllowedSign[] = ["positive", "negative", "both"];
const LEDGER_TYPES: ChargeHeadLedgerType[] = ["expense", "income"];

export class ChargeHeadsStore {
  /**
   * The store's heads, read from the server. Its presets arrive nested under
   * `config`; the grid wants them flat.
   */
  async getAllHeads(force = false): Promise<ChargeHeadMaster[]> {
    const rows = await listLookups("charge_head", { force });
    return rows.map((r) => this.toMaster(r));
  }

  /**
   * Ask for the store's heads. The default set is the server's to create, and it
   * creates one on a read of an empty set, so the POS charges grid is never empty.
   */
  async seedDefaultsIfEmpty(): Promise<ChargeHeadMaster[]> {
    return this.getAllHeads(true);
  }

  /** Restore the store's default head set; the server decides what is unreferenced. */
  async resetToDefaults(): Promise<{ seeded: string[]; removed: string[]; kept: string[] }> {
    return resetLookups("charge_head", { key: masterWriteKey("reset_heads") });
  }

  /** Active ledgers offered in one direction's charges section. */
  async getHeadsForDirection(
    direction: ChargeHeadLedgerType
  ): Promise<ChargeHeadMaster[]> {
    const heads = await this.getAllHeads();
    return heads.filter((h) => h.is_active && h.ledger_type === direction);
  }

  /** Head by name or code, case-insensitive — how the POS grid resolves a typed head. */
  async findHeadByNameOrCode(query: string): Promise<ChargeHeadMaster | null> {
    if (!query || !query.trim()) return null;
    const clean = query.trim().toLowerCase();
    const heads = await this.getAllHeads();
    return (
      heads.find(
        (h) => h.name.toLowerCase() === clean || h.code.toLowerCase() === clean
      ) || null
    );
  }

  async getHeadById(id: string): Promise<ChargeHeadMaster | null> {
    if (!id) return null;
    const heads = await this.getAllHeads();
    return heads.find((h) => h.id === String(id)) || null;
  }

  /**
   * Posted bills whose charge lines still reference the head, as the server that
   * would refuse the delete counts them: one row per bill, with its charge total.
   */
  async getHeadReferences(headId: string): Promise<ChargeHeadReference[]> {
    const { references } = await lookupReferences(headId);
    return references.map((r) => {
      const row = r as Record<string, unknown>;
      return {
        purchase_id: String(row.purchase_id ?? ""),
        invoice_number: String(row.invoice_number ?? row.purchase_id ?? ""),
        amount: Number(row.amount ?? 0),
      };
    });
  }

  /**
   * Retag every charge line referencing this head onto the replacement and delete
   * the head — the server's one guarded write. Posted amounts never change.
   */
  async reassignHead(fromHeadId: string, toHeadId: string): Promise<number> {
    if (String(fromHeadId) === String(toHeadId)) {
      throw new Error("The replacement charge head must be different from the head being deleted.");
    }

    return deleteLookup(fromHeadId, {
      reassignTo: toHeadId,
      key: masterWriteKey(`reassign_head_${fromHeadId}`),
    });
  }

  async upsertHead(
    head: Partial<ChargeHeadMaster> & { name: string }
  ): Promise<ChargeHeadMaster> {
    const name = head.name.trim();
    if (!name) throw new Error("Charge head name is required");

    const rows = await this.getAllHeads();
    const existing = head.id
      ? rows.find((h) => h.id === head.id) || null
      : rows.find((h) => h.name.toLowerCase() === name.toLowerCase()) || null;

    const code = String(head.code || existing?.code || name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4))
      .trim()
      .toUpperCase();

    const includeInAssessable = this.pickBoolean(
      head.include_in_assessable,
      existing?.include_in_assessable
    );

    const fullHead: ChargeHeadMaster = {
      id: existing?.id ?? String(head.id ?? ""),
      type: "charge_head",
      name,
      code,
      sac_code: this.normalizeSac(head.sac_code ?? existing?.sac_code),
      ledger_type: this.pick(head.ledger_type, existing?.ledger_type, LEDGER_TYPES, "expense"),
      gst_percent: this.pickRate(head.gst_percent, existing?.gst_percent),
      include_in_assessable: includeInAssessable,
      default_treatment: this.pick(
        // An assessable charge is spread into the items' value, so it can only be a
        // cost addition; the same rule the server applies to the row.
        includeInAssessable ? "add_to_cost" : head.default_treatment,
        existing?.default_treatment,
        TREATMENTS,
        "add_to_cost"
      ),
      default_spread_method: this.pick(head.default_spread_method, existing?.default_spread_method, SPREAD_METHODS, "value"),
      default_itc_eligibility: this.pick(
        head.default_itc_eligibility,
        existing?.default_itc_eligibility,
        ITC_VALUES,
        "eligible"
      ),
      allowed_sign: this.pick(head.allowed_sign, existing?.allowed_sign, SIGNS, "positive"),
      is_active: head.is_active !== false,
      store_id: existing?.store_id,
      // A customised default head stays resettable, so the seeded flag survives an edit.
      seeded: head.seeded ?? existing?.seeded ?? false,
    };

    const config = {
      sac_code: fullHead.sac_code ?? null,
      ledger_type: fullHead.ledger_type,
      gst_percent: fullHead.gst_percent,
      include_in_assessable: fullHead.include_in_assessable,
      default_treatment: fullHead.default_treatment,
      default_spread_method: fullHead.default_spread_method,
      default_itc_eligibility: fullHead.default_itc_eligibility,
      allowed_sign: fullHead.allowed_sign,
      seeded: fullHead.seeded,
    };

    const reply = fullHead.id
      ? await updateLookup(fullHead.id, { name: fullHead.name, code: fullHead.code, is_active: fullHead.is_active, config },
          { key: masterWriteKey(`head_${fullHead.id}`) })
      : await createLookup({ type: "charge_head", name: fullHead.name, code: fullHead.code, is_active: fullHead.is_active, config },
          { key: masterWriteKey("head") });

    const saved = (reply.raw ?? {}) as Record<string, unknown>;

    return this.toMaster({
      ...(saved as Partial<ServerLookup>),
      id: reply.id,
      type: "charge_head",
      name: String(saved.name ?? fullHead.name),
      code: fullHead.code,
      config,
      is_active: saved.is_active === undefined ? fullHead.is_active : Boolean(saved.is_active),
    } as ServerLookup);
  }

  async deleteHead(id: string): Promise<boolean> {
    await deleteLookup(id, { key: masterWriteKey(`del_head_${id}`) });
    return true;
  }

  private toMaster(row: ServerLookup): ChargeHeadMaster {
    const cfg = (row.config ?? {}) as Record<string, unknown>;
    const code = String(row.code || row.name || "").trim().toUpperCase();
    const assessable = cfg.include_in_assessable === true || cfg.include_in_assessable === 1;

    return {
      id: String(row.id),
      type: "charge_head",
      name: String(row.name || "").trim(),
      code,
      sac_code: cfg.sac_code ? String(cfg.sac_code) : undefined,
      ledger_type: this.oneOf(cfg.ledger_type, LEDGER_TYPES, "expense"),
      gst_percent: this.rate(cfg.gst_percent),
      include_in_assessable: assessable,
      default_treatment: this.oneOf(assessable ? "add_to_cost" : cfg.default_treatment, TREATMENTS, "add_to_cost"),
      default_spread_method: this.oneOf(cfg.default_spread_method, SPREAD_METHODS, "value"),
      default_itc_eligibility: this.oneOf(cfg.default_itc_eligibility, ITC_VALUES, "eligible"),
      allowed_sign: this.oneOf(cfg.allowed_sign, SIGNS, "positive"),
      is_active: row.is_active === true || (row.is_active as unknown) === 1,
      store_id: row.store_id === undefined || row.store_id === null ? undefined : String(row.store_id),
      seeded: cfg.seeded === true || cfg.seeded === 1,
    };
  }

  /** GST rate as the store keeps it: 0–100, four decimals, unreadable values read as 0. */
  private rate(value: unknown): number {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.round(Math.min(100, Math.max(0, n)) * 10000) / 10000;
  }

  private oneOf<T extends string>(
    value: unknown,
    allowed: T[],
    fallback: T
  ): T {
    return allowed.includes(value as T) ? (value as T) : fallback;
  }

  /**
   * A head prefills the POS grid, so an invalid preset is refused rather than
   * silently stored with a different meaning — the same rule the server applies.
   */
  private pick<T extends string>(
    value: T | undefined,
    fallbackValue: T | undefined,
    allowed: T[],
    def: T
  ): T {
    if (value === undefined || value === null || value === "") {
      return fallbackValue ?? def;
    }
    if (!allowed.includes(value)) {
      throw new Error(`Charge head preset must be one of: ${allowed.join(", ")}.`);
    }
    return value;
  }

  /**
   * The charge line's own GST rate. Blank keeps the stored rate (or 0); anything
   * outside 0–100 is refused rather than silently clamped.
   */
  private pickRate(
    value: number | string | null | undefined,
    fallbackValue?: number
  ): number {
    if (value === undefined || value === null || (value as string | number) === "") {
      return this.rate(fallbackValue ?? 0);
    }
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      throw new Error("Charge head GST percent must be a number between 0 and 100.");
    }
    return Math.round(n * 10000) / 10000;
  }

  private pickBoolean(value: unknown, fallbackValue?: boolean): boolean {
    if (value === undefined || value === null) return fallbackValue ?? false;
    return value === true || value === 1;
  }

  private normalizeSac(value?: string | null): string | undefined {
    const sac = String(value ?? "").trim();
    if (sac === "") return undefined;
    if (!/^\d{6}(\d{2})?$/.test(sac)) {
      throw new Error("Charge head SAC must be a 6 or 8 digit code.");
    }
    return sac;
  }
}

export const chargeHeadsStore = new ChargeHeadsStore();
