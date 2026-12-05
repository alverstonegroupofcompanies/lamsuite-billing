import {
  fetchParty,
  listParties,
  masterWriteKey,
  mirrorHeldParty,
  saveParty,
} from "../data/serverMasters";
import { companySettingsService } from "../settings/companySettingsService";
import { stateCodeOf, stateLabel } from "../gst/stateCodes";

/**
 * GAP-01 / T3.1 — the party directory this counter sells to is the server's.
 *
 * A customer created at another counter, a credit limit set in the panel and a
 * supplier received on an inward bill used to reach this till only at the next pull,
 * because the list it read was its own copy of the table. Every read here now goes to
 * `/api/till/masters/parties` and is held in memory for the length of a screen's work
 * (ONL-013); every write goes to the party door that owns the row and the reply is
 * folded back into the held list. Nothing is written first and reconciled later, and
 * the fields the bill prints — the standing discount, the doctor's registration, a
 * supplier's credit days — travel with the server row so a second counter sees them.
 */
export interface Customer {
  id: string;
  customer_code?: string;
  name: string;
  phone: string;
  gstin?: string;
  address?: string;
  place_of_supply?: string;
  state_code?: string;
  price_list?: string;
  default_discount_percent?: number;
  outstanding_balance?: number;
  current_balance?: number;
  credit_limit?: number;
  credit_days?: number;
  email?: string;
  is_active: boolean;
  created_at?: number;
  updated_at?: number;
}

export interface Supplier {
  id: string;
  name: string;
  phone?: string;
  gstin?: string;
  address?: string;
  credit_period_days?: number;
  opening_balance?: number;
  is_active: boolean;
}

export interface Doctor {
  id: string;
  name: string;
  medical_reg_no: string;
  clinic_name?: string;
  phone?: string;
}

export interface Patient {
  id: string;
  name: string;
  age?: number | string;
  gender?: "Male" | "Female" | "Other";
  phone?: string;
}

export interface PartyMaster {
  id: string;
  type: "customer" | "supplier" | "doctor" | "patient";
  name: string;
  phone?: string;
  gstin?: string;
  address?: string;
  place_of_supply?: string;
  state_code?: string;
  outstanding_balance?: number;
  credit_limit?: number;
  default_discount_percent?: number;
  credit_period_days?: number;
  opening_balance?: number;
  is_active?: boolean;
  medical_reg_no?: string;
  clinic_name?: string;
  age?: number | string;
  gender?: "Male" | "Female" | "Other";
}

/** Accept only a bare two-digit GST state code; "3232" is not a state. */
function explicitStateCode(value?: string | null): string | null {
  const raw = String(value ?? "").trim();
  return /^\d{2}$/.test(raw) ? stateCodeOf(raw) : null;
}

/** Validate standard 15-character Indian GSTIN */
export function isValidGstin(gstin: string): boolean {
  const clean = gstin.trim().toUpperCase();
  if (clean.length !== 15) return false;
  const gstinRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
  return gstinRegex.test(clean);
}

/** Normalize Indian phone numbers (stripping +91 or leading 0) */
export function normalizeIndianPhone(phone: string): string {
  let clean = String(phone ?? "").replace(/\D/g, "");
  if (clean.length === 12 && clean.startsWith("91")) {
    clean = clean.slice(2);
  } else if (clean.length === 11 && clean.startsWith("0")) {
    clean = clean.slice(1);
  }
  return clean;
}

/** Validate standard 10-digit Indian Mobile Phone Number */
export function isValidIndianPhone(phone: string): boolean {
  const clean = normalizeIndianPhone(phone);
  return /^[6-9]\d{9}$/.test(clean);
}

/* -------------------------------------------------------------------------- */
/* the row shape the door answers, read as the shape the screens bill with     */
/* -------------------------------------------------------------------------- */

/** The server hands decimals back as strings ("5000.00"); screens call toFixed. */
function num(value: unknown, fallback?: number): number | undefined {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function text(value: unknown): string | undefined {
  return value === null || value === undefined || value === "" ? undefined : String(value);
}

/** Absent means active: a row that never carried the flag was never withdrawn. */
function isActive(value: unknown): boolean {
  return value !== false && value !== 0 && value !== "0" && value !== "false";
}

/** The details no screen computes on ride in `meta`; the money has its own columns. */
function metaOf(row: Record<string, unknown>): Record<string, unknown> {
  const meta = row.meta;
  return meta && typeof meta === "object" && !Array.isArray(meta)
    ? (meta as Record<string, unknown>)
    : {};
}

const PARTY_TYPES = ["customer", "supplier", "doctor", "patient"] as const;

function typeOf(row: Record<string, unknown>): PartyMaster["type"] {
  const raw = String(row.type ?? "customer");
  return (PARTY_TYPES as readonly string[]).includes(raw)
    ? (raw as PartyMaster["type"])
    : "customer";
}

function toParty(row: Record<string, unknown>): PartyMaster {
  const type = typeOf(row);
  const meta = metaOf(row);
  const stateCode = text(row.state_code);
  const balance = num(row.current_balance, num(row.outstanding_balance, 0));

  return {
    id: String(row.id),
    type,
    name: String(row.name ?? ""),
    phone: text(row.phone),
    gstin: text(row.gstin),
    address: text(row.address),
    state_code: stateCode,
    place_of_supply: stateCode ? stateLabel(stateCode) : text(meta.place_of_supply),
    credit_limit: num(row.credit_limit, 0),
    default_discount_percent: num(row.default_discount_percent, 0),
    credit_period_days: num(meta.credit_period_days),
    opening_balance: num(row.opening_balance, 0),
    outstanding_balance: balance,
    // A doctor's registration is the server's `reg_no`, which is also where a
    // customer's printed code lives.
    medical_reg_no: type === "doctor" ? text(row.reg_no) : undefined,
    clinic_name: text(meta.clinic_name),
    age: meta.age === undefined ? undefined : (meta.age as number | string),
    gender: text(meta.gender) as Patient["gender"],
    is_active: isActive(row.is_active),
  };
}

function toCustomer(row: Record<string, unknown>): Customer {
  const party = toParty(row);
  const meta = metaOf(row);

  return {
    id: party.id,
    customer_code: text(row.customer_code) ?? text(row.reg_no),
    name: party.name,
    phone: party.phone ?? "",
    gstin: party.gstin,
    email: text(row.email),
    address: party.address,
    state_code: party.state_code,
    place_of_supply: party.place_of_supply,
    price_list: text(row.price_list) ?? text(meta.price_list),
    default_discount_percent: party.default_discount_percent,
    outstanding_balance: party.outstanding_balance,
    current_balance: num(row.current_balance, party.outstanding_balance),
    credit_limit: party.credit_limit,
    credit_days: num(meta.credit_days),
    is_active: party.is_active ?? true,
  };
}

/**
 * The server names a party's state; the bill prints the label beside it. A row with
 * neither is answered by the store's own state, which is what a walk-in customer's
 * intra-state bill needs.
 */
function stateOf(row: Record<string, unknown>): string | null {
  return (
    stateCodeOf(text(row.gstin)) ??
    explicitStateCode(text(row.state_code)) ??
    explicitStateCode(companySettingsService.getSettings().state_code) ??
    "32"
  );
}

/** Score a customer against a typed term, the way a cashier expects to be answered. */
function scoreCustomer(customer: Customer, term: string, phoneTerm: string): number {
  const nameLower = (customer.name || "").toLowerCase();
  const codeLower = (customer.customer_code || "").toLowerCase();
  const gstinLower = (customer.gstin || "").toLowerCase();
  const phoneClean = normalizeIndianPhone(customer.phone || "");
  let score = 0;

  if (phoneTerm.length >= 3) {
    if (phoneClean === phoneTerm) score += 1000;
    else if (phoneClean.startsWith(phoneTerm)) score += 500;
    else if (phoneClean.includes(phoneTerm)) score += 200;
  }

  if (nameLower === term) score += 800;
  else if (nameLower.startsWith(term)) score += 400;
  else if (nameLower.includes(term)) score += 150;

  if (codeLower === term) score += 600;
  else if (codeLower.includes(term)) score += 250;

  if (gstinLower.includes(term)) score += 300;

  return score;
}

export class PartiesStore {
  /**
   * Cache write only: the party door (`serverMasters`) authored this row, and the
   * copy this device holds is made to agree with it. Screens must not call this to
   * save a party — it never reaches the server.
   */
  async upsertParty(party: PartyMaster): Promise<void> {
    mirrorHeldParty({
      id: party.id,
      type: party.type,
      name: party.name,
      phone: party.phone,
      gstin: party.gstin,
      address: party.address,
      state_code: party.state_code,
      credit_limit: party.credit_limit,
      default_discount_percent: party.default_discount_percent,
      opening_balance: party.opening_balance,
      current_balance: party.outstanding_balance,
      reg_no: party.medical_reg_no,
      is_active: party.is_active ?? true,
      meta: {
        credit_period_days: party.credit_period_days,
        clinic_name: party.clinic_name,
        age: party.age,
        gender: party.gender,
      },
    });
  }

  /**
   * Cache write only: a customer's own balance edit folds into the held list. The
   * row itself is authored by `quickCreateCustomer` or by the masters screen.
   */
  async upsertCustomer(customer: Customer): Promise<void> {
    await this.upsertParty({ ...customer, type: "customer" });
  }

  async getAllCustomers(force = false): Promise<Customer[]> {
    return (await listParties({ type: "customer", force })).map(toCustomer);
  }

  async getAllParties(force = false): Promise<PartyMaster[]> {
    return (await listParties({ force })).map(toParty);
  }

  /**
   * The directory a screen filters, read by kind. The door answers every type, so a
   * supplier picker and a patient picker ask the same question with a different
   * `type` and each keeps its own held copy.
   */
  async getPartiesByType(type: PartyMaster["type"]): Promise<PartyMaster[]> {
    return (await listParties({ type })).map(toParty);
  }

  async getCustomerById(id: string): Promise<Customer | null> {
    if (!id) return null;
    const strId = String(id);
    const listed = await this.getAllCustomers();
    const found = listed.find(
      (c) => String(c.id) === strId || String((c as unknown as Record<string, unknown>).external_id) === strId,
    );
    if (found) return found;

    // A catalogue of customers is paged, so an id the held page does not carry is
    // asked for by name rather than reported as missing.
    const raw = await fetchParty(id).catch(() => null);
    return raw ? toCustomer(raw) : null;
  }

  async findCustomerByPhone(phone: string): Promise<Customer | null> {
    const target = normalizeIndianPhone(phone);
    if (!target) return null;

    // The server indexes the phone column, so a scan is answered without paging the
    // whole book; the held list is only consulted for a row filed under another code.
    const narrowed = (await listParties({ type: "customer", q: target })).map(toCustomer);
    const direct = narrowed.find((c) => normalizeIndianPhone(c.phone) === target);
    if (direct) return direct;

    const all = await this.getAllCustomers();
    return all.find((c) => normalizeIndianPhone(c.phone) === target) ?? null;
  }

  /**
   * Type-ahead. The server narrows on a prefix of the indexed columns (ONL-006) and
   * the list this screen already holds is scanned for a term typed in the middle of
   * a name, which costs no request and is what a cashier does all day.
   */
  async searchCustomers(query: string, limit = 50): Promise<Customer[]> {
    const rawTerm = query.trim().toLowerCase();
    const phoneTerm = rawTerm.replace(/\D/g, "");

    if (!rawTerm) return this.getRecentOrFrequentCustomers(limit);

    const server = (await listParties({ type: "customer", q: rawTerm, page_size: limit }))
      .map(toCustomer)
      .filter((c) => c.is_active);

    const seen = new Set(server.map((c) => String(c.id)));
    const scored: { customer: Customer; score: number }[] = server.map((customer) => ({
      customer,
      score: scoreCustomer(customer, rawTerm, phoneTerm) + 50,
    }));

    for (const customer of (await this.getAllCustomers()).filter((c) => c.is_active)) {
      if (seen.has(String(customer.id))) continue;
      const score = scoreCustomer(customer, rawTerm, phoneTerm);
      if (score > 0) scored.push({ customer, score });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.customer.name.localeCompare(b.customer.name);
    });

    return scored.slice(0, limit).map((item) => item.customer);
  }

  /**
   * What an empty customer box shows. Habit lives in the invoices, which this device
   * no longer keeps, so the door ranks them (T3.1) and the till only orders what it
   * was answered with.
   */
  async getRecentOrFrequentCustomers(limit = 10): Promise<Customer[]> {
    const rows = (await listParties({ type: "customer", sort: "frequent", page_size: limit }))
      .map(toCustomer)
      .filter((c) => c.is_active);
    if (rows.length > 0) return rows.slice(0, limit);

    const all = await this.getAllCustomers();
    return all.filter((c) => c.is_active).sort((a, b) => a.name.localeCompare(b.name)).slice(0, limit);
  }

  async quickCreateCustomer(data: {
    name: string;
    phone?: string;
    gstin?: string;
    address?: string;
    state_code?: string;
    credit_limit?: number;
    default_discount_percent?: number;
  }): Promise<Customer> {
    const name = data.name.trim();
    if (!name) {
      throw new Error("Customer name is required");
    }

    const cleanPhone = data.phone ? normalizeIndianPhone(data.phone) : "";

    // A cashier retyping a regular's phone means the same person, and the directory is
    // the server's now, so the server is asked before a second row is authored.
    if (cleanPhone) {
      const existing = await this.findCustomerByPhone(cleanPhone);
      if (existing) return existing;
    }

    // GSTIN prefix wins, then an explicit choice, then the store's own state.
    const stateCode =
      stateCodeOf(data.gstin) ??
      explicitStateCode(data.state_code) ??
      explicitStateCode(companySettingsService.getSettings().state_code) ??
      "32";

    // ONL-001: the server authors the row. A duplicate phone comes back as the
    // existing customer, so the till adopts that identity instead of inventing one.
    const reply = await saveParty(
      {
        type: "customer",
        name,
        phone: cleanPhone || (data.phone ? data.phone.trim() : "") || undefined,
        gstin: data.gstin ? data.gstin.trim().toUpperCase() : undefined,
        address: data.address ? data.address.trim() : undefined,
        state_code: stateCode,
        credit_limit: data.credit_limit !== undefined ? Number(data.credit_limit) : undefined,
        default_discount_percent:
          data.default_discount_percent !== undefined ? Number(data.default_discount_percent) : undefined,
      },
      { key: masterWriteKey("party") },
    );

    const server = reply.raw ?? {};
    const savedState = stateOf(server);
    const saved: Customer = {
      id: String(reply.id),
      customer_code: text(server.reg_no),
      name: typeof server.name === "string" ? server.name : name,
      phone: typeof server.phone === "string" ? server.phone : cleanPhone || (data.phone ? data.phone.trim() : ""),
      gstin: typeof server.gstin === "string" ? server.gstin : data.gstin ? data.gstin.trim().toUpperCase() : undefined,
      address: typeof server.address === "string" ? server.address : data.address ? data.address.trim() : undefined,
      state_code: savedState ?? undefined,
      place_of_supply: stateLabel(savedState),
      credit_limit:
        server.credit_limit !== undefined && server.credit_limit !== null
          ? Number(server.credit_limit)
          : data.credit_limit !== undefined
            ? Number(data.credit_limit)
            : undefined,
      default_discount_percent:
        server.default_discount_percent !== undefined && server.default_discount_percent !== null
          ? Number(server.default_discount_percent)
          : data.default_discount_percent !== undefined
            ? Number(data.default_discount_percent)
            : undefined,
      outstanding_balance:
        server.current_balance !== undefined && server.current_balance !== null
          ? Number(server.current_balance)
          : server.outstanding_balance !== undefined && server.outstanding_balance !== null
            ? Number(server.outstanding_balance)
            : 0,
      is_active: server.is_active !== false,
      created_at: Date.now(),
      updated_at: Date.now(),
    };

    // The row the server authored, folded into the copy this till holds.
    mirrorHeldParty({ ...server, id: reply.id, type: "customer" });
    return saved;
  }

  /**
   * Warm the directory a screen is about to show. The store is the token's, so the
   * id a boot sequence passes changes nothing about the answer — it is there so a
   * caller can say which store it was standing in when it asked.
   */
  async ensurePartiesPopulated(force = false): Promise<{ count: number; source: string }> {
    const rows = await this.getAllParties(force);
    return { count: rows.length, source: "server" };
  }
}

export const partiesStore = new PartiesStore();
