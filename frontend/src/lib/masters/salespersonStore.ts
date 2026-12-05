import { listSalespeople } from "../data/serverMasters";
import { counterSessionService } from "../auth/counterSessionService";

/**
 * GAP-01 / SPR-010 / T3.1 — the people this counter may put on a bill, read from
 * the server.
 *
 * The answer is the eligible door's, because that is where the server already
 * decides the three things a till must not decide for itself: which people work
 * at this counter, whether a pharmacist's registration still stands, and whether
 * the store requires a name on the bill at all. The copy is held in `memoryCache`
 * for the length of a screen's work, never on the device.
 */
export interface SalespersonMaster {
  id: string;
  store_id?: string;
  name: string;
  code?: string | null;
  phone?: string | null;
  counter_ids?: (string | number)[] | null;
  has_pin?: boolean;
  is_active?: boolean;
  archived_at?: number | string | null;
  is_pharmacist?: boolean;
  reg_no?: string | null;
  registration_valid?: boolean | null;
  registration_refusal?: string | null;
  /** Whether the store makes a salesperson mandatory, carried on the same read. */
  salesperson_required?: boolean;
}

/** SQLite hands back 0 and 1 where the master wrote false and true. */
function flag(value: unknown, whenMissing = true): boolean {
  if (value === undefined || value === null) return whenMissing;
  if (typeof value === "string") return value !== "" && value !== "0";
  return Boolean(value);
}

export class SalespersonStore {
  async getAll(force = false): Promise<SalespersonMaster[]> {
    const rows = await listSalespeople({ force });
    return rows.map((row) => this.normalize(row as Record<string, unknown>));
  }

  /** A person with no counter list may be carried by every counter of the store. */
  mayBeSelectedAt(salesperson: SalespersonMaster, counterId: string | null): boolean {
    const allowed = Array.isArray(salesperson.counter_ids) ? salesperson.counter_ids.map(String) : [];
    if (allowed.length === 0) return true;
    if (counterId === null) return true;
    return allowed.includes(String(counterId));
  }

  async selectableForCounter(counterId: string | null, force = false): Promise<SalespersonMaster[]> {
    const rows = await this.getAll(force);
    return rows
      .filter((row) => row.is_active !== false && !row.archived_at)
      .filter((row) => this.mayBeSelectedAt(row, counterId))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Type-ahead: the server narrows on a prefix of name, code or phone, and the till
   * ranks what comes back — exact before prefix before substring, the order a
   * cashier typing "rin" or "SP-01" expects.
   */
  async search(term: string, limit = 20): Promise<SalespersonMaster[]> {
    const clean = term.trim().toLowerCase();
    const counterId = counterSessionService.state().counterId;
    // A search is asked per keystroke; holding one term's answer would be a cache
    // of the type-ahead, which ADR 0004 says the till does not have.
    const pool = clean
      ? (await listSalespeople({ q: clean, ttlMs: 0 })).map((row) => this.normalize(row as Record<string, unknown>))
          .filter((row) => this.mayBeSelectedAt(row, counterId))
      : await this.selectableForCounter(counterId);

    if (pool.length === 0) return [];
    if (!clean) return pool.slice(0, limit);

    const digits = clean.replace(/\D/g, "");
    const scored: { row: SalespersonMaster; score: number }[] = [];

    for (const row of pool) {
      const name = (row.name || "").toLowerCase();
      const code = (row.code || "").toLowerCase();
      const phone = (row.phone || "").replace(/\D/g, "");

      let score = 0;
      if (name === clean) score += 100;
      else if (name.startsWith(clean)) score += 60;
      else if (name.includes(clean)) score += 20;

      if (code === clean) score += 80;
      else if (code.startsWith(clean)) score += 40;

      if (digits.length >= 2 && phone) {
        if (phone === digits) score += 100;
        else if (phone.startsWith(digits)) score += 50;
      }

      if (score > 0) scored.push({ row, score });
    }

    return scored
      .sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name))
      .slice(0, limit)
      .map((entry) => entry.row);
  }

  /** Warm the held list — what a screen does so the first keystroke is not slow. */
  async ensureSalespeoplePopulated(force = false): Promise<{ count: number; source: string }> {
    const rows = await this.getAll(force);
    return { count: rows.length, source: "server" };
  }

  /**
   * PHR-004 — who may vouch for a restricted drug. A registration belongs to
   * the store, not to a counter, so the counter list that limits who a till may
   * bill as says nothing here; and a row the server never judged
   * (registration_valid missing) is left to the server to refuse.
   */
  async pharmacists(storeId?: string): Promise<SalespersonMaster[]> {
    const rows = await this.getAll();
    return rows
      .filter((row) => flag(row.is_pharmacist, false))
      .filter((row) => flag(row.is_active))
      .filter((row) => !row.archived_at)
      .filter((row) => row.registration_valid !== false)
      .filter((row) => (storeId ? String(row.store_id ?? storeId) === String(storeId) : true))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private normalize(row: Record<string, unknown>): SalespersonMaster {
    return {
      id: String(row.id),
      store_id: row.store_id === undefined || row.store_id === null ? undefined : String(row.store_id),
      name: String(row.name ?? ""),
      code: (row.code ?? null) as string | null,
      phone: (row.phone ?? null) as string | null,
      counter_ids: (Array.isArray(row.counter_ids) ? row.counter_ids : null) as (string | number)[] | null,
      has_pin: Boolean(row.has_pin),
      is_active: row.is_active === undefined ? true : Boolean(row.is_active),
      archived_at: (row.archived_at ?? null) as string | null,
      is_pharmacist: Boolean(row.is_pharmacist),
      reg_no: (row.reg_no ?? null) as string | null,
      registration_valid:
        row.registration_valid === undefined ? null : Boolean(row.registration_valid),
      registration_refusal: (row.registration_refusal ?? null) as string | null,
    };
  }
}

export const salespersonStore = new SalespersonStore();
