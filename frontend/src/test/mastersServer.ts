import { vi } from "vitest";

/**
 * T3.1 — the store server a masters test talks to.
 *
 * The till's master screens used to be testable against the device database: the
 * test wrote a row and the screen read that row back. Once the server owns the
 * rows (ONL-001) a test has to answer the same way, so this is a fake of
 * `/api/till/masters/*` and the product doors that behaves like
 * `TillMasterController` / `ProductController`: prefix narrowing on the indexed
 * columns, an exact barcode match including the extra codes, paging, and a reply
 * that carries the server's own id.
 *
 * Every call is recorded, because what a masters test usually needs to prove is
 * not that a value appeared but that the till *asked the server* for it — and
 * that a write carried an idempotency key.
 */

export type ListEntity = "products" | "batches" | "parties" | "salespeople" | "lookups";

/** The ledger door's answer for one party: the statement the store keeps, not one the till builds. */
export interface PartyLedgerFixture {
  opening_balance?: number;
  current_balance?: number;
  rows?: {
    date: string;
    type: string;
    doc_number: string;
    debit: number | string;
    credit: number | string;
    running_balance: number | string;
  }[];
}

export interface MastersRows {
  products?: Record<string, unknown>[];
  batches?: Record<string, unknown>[];
  parties?: Record<string, unknown>[];
  salespeople?: Record<string, unknown>[];
  lookups?: Record<string, unknown>[];
  /**
   * A party's statement as the store's own ledger door runs it, keyed by the party's row id. The
   * figures are written here rather than derived so a test proves the till renders the store's book
   * instead of working a balance out for itself.
   */
  ledgers?: Record<string, PartyLedgerFixture>;
  /** The store will not say what a party's account looks like right now. */
  refuseLedger?: { message: string; status?: number };
  /** What the delete guard answers with: the rows that block it and the replacements. */
  references?: { references: unknown[]; candidates: unknown[] };
  /** How many rows the server says it moved onto the replacement unit. */
  reassigned?: number;
  /** The summary a reset returns, from the server's own comparison. */
  reset?: { seeded: string[]; removed: string[]; kept: string[] };
  /** Rows the server refuses to delete because documents still name them. */
  refuseDelete?: { message: string; references?: unknown[]; candidates?: unknown[] };
  /** A party type the store's kind forbids, answered the way the panel's rule does. */
  refuseParty?: { message: string; status?: number };
  /** A master row the server declines to store, on the door's own grounds. */
  refuseLookup?: { message: string; status?: number };
}

export interface RecordedCall {
  method: string;
  path: string;
  query: Record<string, string>;
  body: Record<string, unknown> | null;
  idempotencyKey: string | null;
}

export interface MastersServer {
  /** Pass to `fetchFn`, or install with `install()`. */
  fetch: ReturnType<typeof vi.fn>;
  calls: RecordedCall[];
  rows: MastersRows;
  /** What the doors answer, changed mid-test (a panel edit reaching a bill). */
  set(entity: ListEntity, rows: Record<string, unknown>[]): void;
  install(): ReturnType<typeof vi.fn>;
  restore(): void;
}

const PREFIXED: Record<string, string[]> = {
  products: ["name", "generic_name", "print_name", "barcode"],
  parties: ["name", "phone", "gstin", "reg_no"],
  salespeople: ["name", "code", "phone"],
  lookups: ["name", "code"],
  batches: ["batch_no"],
};

function beginsWith(row: Record<string, unknown>, term: string, columns: string[]): boolean {
  const needle = term.toLowerCase();
  return columns.some((column) => String(row[column] ?? "").toLowerCase().startsWith(needle));
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "X-Search-Time-Ms": "3" },
  });
}

function nextId(rows: { id?: unknown }[]): number {
  return rows.reduce((high, row) => Math.max(high, Number(row.id) || 0), 0) + 1;
}

export function mastersServer(rows: MastersRows = {}): MastersServer {
  // The rules a test names (a refusal, a delete guard, a reset summary) travel with the rows: the
  // doors below read them off `held`, so an option dropped here would silently never apply.
  const held: MastersRows = {
    ...rows,
    products: rows.products ?? [],
    batches: rows.batches ?? [],
    parties: rows.parties ?? [],
    salespeople: rows.salespeople ?? [],
    lookups: rows.lookups ?? [],
    ledgers: rows.ledgers ?? {},
  };
  const calls: RecordedCall[] = [];

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    const parsed = new URL(url, "http://localhost");
    const path = parsed.pathname;
    const method = String(init.method ?? "GET").toUpperCase();
    const query = Object.fromEntries(parsed.searchParams.entries());
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({
      method,
      path,
      query,
      body,
      idempotencyKey: (init.headers as Record<string, string> | undefined)?.["X-Idempotency-Key"] ?? null,
    });

    const entity = (["products", "batches", "parties", "salespeople", "lookups"] as const).find((name) =>
      path.endsWith(`/api/till/masters/${name}`),
    );

    if (entity && method === "GET") {
      let list = [...(held[entity] ?? [])];
      if (query.type) list = list.filter((row) => String(row.type) === query.type);
      if (query.product_id) list = list.filter((row) => String(row.product_id) === query.product_id);
      if (query.barcode) {
        list = list.filter(
          (row) =>
            String(row.barcode ?? "") === query.barcode ||
            (Array.isArray(row.secondary_barcodes) &&
              (row.secondary_barcodes as unknown[]).map(String).includes(query.barcode)),
        );
      } else if (query.q) {
        const needle = query.q.toLowerCase();
        list = list.filter((row) =>
          query.match === "contains"
            ? [...PREFIXED[entity], "hsn_sac_code"].some((c) => String(row[c] ?? "").toLowerCase().includes(needle))
            : beginsWith(row, query.q, PREFIXED[entity]),
        );
      }
      const pageSize = Number(query.page_size ?? query.limit ?? 1000) || 1000;
      const page = Number(query.page ?? 1) || 1;
      // The parties door answers by name, or by how often the store bills them when
      // the till asks for its habit list (T3.1).
      if (entity === "parties") {
        list =
          query.sort === "frequent"
            ? [...list].sort(
                (a, b) =>
                  Number(b.invoice_count ?? 0) - Number(a.invoice_count ?? 0) ||
                  String(a.name ?? "").localeCompare(String(b.name ?? "")),
              )
            : [...list].sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")));
      }
      const sliced = list.slice((page - 1) * pageSize, page * pageSize);

      const extra =
        entity === "salespeople"
          ? { salesperson_on_bill: "optional", salesperson_required: false }
          : {};
      return json({ success: true, [entity]: sliced, total_count: list.length, page, page_size: pageSize, took_ms: 3, ...extra });
    }

    if (path.match(/^\/api\/till\/masters\/lookups\/\d+\/references$/) && method === "GET") {
      return json({
        success: true,
        type: "unit",
        references: held.references?.references ?? [],
        candidates: held.references?.candidates ?? [],
      });
    }

    if (path.match(/^\/api\/till\/masters\/lookups\/reset-(units|charge-heads)$/) && method === "POST") {
      return json({ success: true, ...(held.reset ?? { seeded: [], removed: [], kept: [] }) });
    }

    if (path === "/api/till/masters/lookups" && method === "POST") {
      if (held.refuseLookup) return json({ message: held.refuseLookup.message }, held.refuseLookup.status ?? 422);
      const row = { ...(body ?? {}), id: nextId(held.lookups ?? []) };
      held.lookups = [...(held.lookups ?? []), row];
      return json({ success: true, ...row }, 201);
    }

    if (path.match(/^\/api\/till\/masters\/lookups\/\d+$/) && method === "PUT") {
      if (held.refuseLookup) return json({ message: held.refuseLookup.message }, held.refuseLookup.status ?? 422);
      const id = path.split("/").pop();
      held.lookups = (held.lookups ?? []).map((row) => (String(row.id) === id ? { ...row, ...(body ?? {}) } : row));
      return json({ success: true, id, ...(body ?? {}) });
    }

    if (path.match(/^\/api\/till\/masters\/lookups\/\d+$/) && method === "DELETE") {
      if (held.refuseDelete) {
        return json(
          {
            success: false,
            code: "LOOKUP_IN_USE",
            message: held.refuseDelete.message,
            reassignment_required: true,
            references: held.refuseDelete.references ?? [],
            candidates: held.refuseDelete.candidates ?? [],
          },
          409,
        );
      }
      const id = path.split("/").pop();
      held.lookups = (held.lookups ?? []).filter((row) => String(row.id) !== id);
      return json({ success: true, reassigned_count: held.reassigned ?? 0 });
    }

    // The party doors the till writes through (T3.1): the server authors the row and
    // answers with it, and the store's rules — a non-pharmacy store has no doctors —
    // are part of the answer rather than something the till decides.
    if (path === "/api/till/masters/parties" && method === "POST") {
      if (held.refuseParty) return json({ message: held.refuseParty.message }, held.refuseParty.status ?? 422);
      const row = { ...(body ?? {}), id: nextId(held.parties ?? []) };
      held.parties = [...(held.parties ?? []), row];
      return json(row, 201);
    }

    // The party's statement, as the store's own ledger door answers it: the party is named by the id
    // or the external key the till holds, and a party the store does not have has no ledger.
    const partyLedger = path.match(/^\/api\/till\/masters\/parties\/([^/]+)\/ledger$/);
    if (partyLedger && method === "GET") {
      if (held.refuseLedger) {
        return json({ success: false, message: held.refuseLedger.message }, held.refuseLedger.status ?? 503);
      }
      const key = decodeURIComponent(partyLedger[1]);
      const party = (held.parties ?? []).find(
        (row) => String(row.id) === key || String(row.external_id ?? "") === key,
      );
      if (!party) {
        return json(
          { success: false, error: "PARTY_NOT_FOUND", message: `This store has no party "${key}" to keep a ledger for.` },
          404,
        );
      }
      const statement = held.ledgers?.[String(party.id)];
      const rows = statement?.rows ?? [];
      const opening = Number(statement?.opening_balance ?? party.opening_balance ?? 0) || 0;
      // The panel keeps a supplier's credit period in the party's own `meta`; unset stays unset.
      const creditDays = (party.meta as Record<string, unknown> | undefined)?.credit_period_days;

      return json({
        success: true,
        party: {
          id: Number(party.id),
          external_id: party.external_id ?? null,
          name: party.name,
          type: party.type ?? "customer",
          phone: party.phone ?? null,
          gstin: party.gstin ?? null,
          opening_balance: opening,
          current_balance: Number(statement?.current_balance ?? party.current_balance ?? 0) || 0,
          credit_period_days: creditDays === undefined || creditDays === null ? null : Number(creditDays),
        },
        opening_balance: opening,
        closing_balance: rows.length ? Number(rows[rows.length - 1].running_balance) : opening,
        rows,
      });
    }

    const partyEdit = path.match(/^\/api\/till\/masters\/parties\/([^/]+)$/);
    if (partyEdit && method === "PUT") {
      const id = partyEdit[1];
      const existing = (held.parties ?? []).find((row) => String(row.id) === id);
      if (!existing) return json({ message: "Not found" }, 404);
      const row = { ...existing, ...(body ?? {}) };
      held.parties = (held.parties ?? []).map((entry) => (String(entry.id) === id ? row : entry));
      return json(row);
    }

    if (partyEdit && method === "DELETE") {
      const id = partyEdit[1];
      const existing = (held.parties ?? []).find((row) => String(row.id) === id);
      if (!existing) return json({ message: "Not found" }, 404);
      const carriedBills = existing.invoice_count !== undefined && Number(existing.invoice_count) > 0;
      if (carriedBills) {
        held.parties = (held.parties ?? []).map((row) =>
          String(row.id) === id ? { ...row, is_active: false } : row,
        );
        return json({ success: true, deactivated: true });
      }
      held.parties = (held.parties ?? []).filter((row) => String(row.id) !== id);
      return json({ success: true });
    }

    // The customer door a bill line asks through when the held page lacks the id.
    const partyRead = path.match(/^\/api\/customers\/([^/]+)$/);
    if (partyRead && method === "GET") {
      const row = (held.parties ?? []).find(
        (entry) => String(entry.id) === partyRead[1] && String(entry.type ?? "customer") === "customer",
      );
      return row ? json(row) : json({ message: "Not found" }, 404);
    }

    if (path === "/api/products" && method === "POST") {
      const row = { ...(body ?? {}), id: nextId(held.products ?? []) };
      held.products = [...(held.products ?? []), row];
      return json(row, 201);
    }

    if (path.match(/^\/api\/products\/[^/]+$/) && method === "PUT") {
      const id = path.split("/").pop();
      const existing = (held.products ?? []).find((row) => String(row.id) === id) ?? { id };
      const row = { ...existing, ...(body ?? {}) };
      held.products = (held.products ?? []).map((entry) => (String(entry.id) === id ? row : entry));
      return json(row);
    }

    if (path.match(/^\/api\/products\/[^/]+$/) && method === "DELETE") {
      const id = path.split("/").pop();
      held.products = (held.products ?? []).map((row) =>
        String(row.id) === id ? { ...row, is_active: false } : row,
      );
      return json({ success: true });
    }

    if (path.match(/^\/api\/products\/[^/]+$/) && method === "GET") {
      const row = (held.products ?? []).find((entry) => String(entry.id) === path.split("/").pop());
      return row ? json(row) : json({ message: "Not found" }, 404);
    }

    if (path.match(/^\/api\/products\/\d+\/batches$/) && method === "POST") {
      const productId = path.split("/")[2];
      const row = { ...(body ?? {}), id: nextId(held.batches ?? []), product_id: Number(productId) };
      held.batches = [...(held.batches ?? []), row];
      return json(row, 201);
    }

    return json({ message: `Unhandled test door: ${method} ${path}` }, 500);
  });

  return {
    fetch: fetchMock as unknown as MastersServer["fetch"],
    calls,
    rows: held,
    set(entity, list) {
      held[entity] = list;
    },
    install() {
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock as unknown as ReturnType<typeof vi.fn>;
    },
    restore() {
      vi.unstubAllGlobals();
    },
  };
}
