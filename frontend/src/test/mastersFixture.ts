const fixtureTables = new Map<string, Map<string, Record<string, unknown>>>();
const memStorage = {
  async findAll<T>(table: string): Promise<T[]> {
    return Array.from((fixtureTables.get(table)?.values()) ?? []) as T[];
  },
  async findById<T>(table: string, id: string): Promise<T | null> {
    return (fixtureTables.get(table)?.get(String(id)) ?? null) as T | null;
  },
  async insertRecord(table: string, id: string, record: Record<string, unknown>): Promise<void> {
    if (!fixtureTables.has(table)) fixtureTables.set(table, new Map());
    fixtureTables.get(table)!.set(String(id), { ...record, id });
  },
  clear() { fixtureTables.clear(); },
};
import { DEFAULT_CHARGE_HEADS } from "../lib/masters/chargeHeadsStore";
import { DEFAULT_UNITS } from "../lib/masters/unitsStore";

/**
 * T3.1 test bridge — the till master doors answered from the fixture database.
 *
 * The master read-models moved to the server (`lib/data`), but most of the suites
 * under `lib/billing`, `lib/purchases` and `lib/stock` still set up the world by
 * writing rows into the device database, because the modules they exercise have
 * their own W3 task ahead of them. This keeps those suites honest about *their*
 * module while answering a master read from the same fixture they seeded, instead
 * of failing on the network guard in `setup.ts`.
 *
 * It is a test fixture, not production behavior, and it dies with `lib/db` at
 * T4.2: the task that rewrites each module replaces its seeding with
 * `mastersServer`, which fakes the doors from rows the test names.
 */

const MASTER_DOOR = /^\/api\/till\/masters\/(products|batches|parties|salespeople|lookups)$/;

const PREFIXED: Record<string, string[]> = {
  products: ["name", "generic_name", "print_name", "barcode"],
  parties: ["name", "phone", "gstin", "reg_no"],
  salespeople: ["name", "code", "phone"],
  lookups: ["name", "code"],
  batches: ["batch_no"],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "X-Search-Time-Ms": "1" },
  });
}

function beginsWith(row: Record<string, unknown>, term: string, columns: string[]): boolean {
  const needle = term.toLowerCase();
  return columns.some((column) => String(row[column] ?? "").toLowerCase().startsWith(needle));
}

/** The device keeps one table per party kind; the server's door has one `parties` table. */
async function fixtureRows(door: string): Promise<Record<string, unknown>[]> {
  if (door === "products") return (await memStorage.findAll("products")) as Record<string, unknown>[];
  if (door === "batches") return (await memStorage.findAll("product_batches")) as Record<string, unknown>[];
  if (door === "salespeople") return (await memStorage.findAll("salespeople")) as Record<string, unknown>[];
  if (door === "lookups") return (await memStorage.findAll("master_lookups")) as Record<string, unknown>[];

  const rows: Record<string, unknown>[] = [];
  for (const kind of ["customers", "suppliers", "doctors", "patients"] as const) {
    const found = (await memStorage.findAll(kind)) as Record<string, unknown>[];
    rows.push(...found.map((row) => ({ ...row, type: kind === "customers" ? "customer" : kind.slice(0, -1) })));
  }
  return rows;
}

/**
 * A store with no charge heads or units is seeded by the read that finds them
 * missing (`ChargeHeadDefaultsService` / `UnitDefaultsService`). The fixture
 * reproduces that so a suite which never wrote a lookup row still bills.
 */
async function seededLookups(type: string): Promise<Record<string, unknown>[]> {
  if (type === "charge_head") {
    return DEFAULT_CHARGE_HEADS.map((head, index) => ({
      id: 500 + index,
      type: "charge_head",
      name: head.name,
      code: head.code,
      is_active: head.is_active,
      config: { ...head },
    }));
  }

  return DEFAULT_UNITS.map((unit, index) => ({
    id: 100 + index,
    type: "unit",
    name: unit.name,
    code: unit.symbol,
    is_active: unit.is_active,
    config: { precision: unit.precision },
  }));
}

function nextId(rows: Record<string, unknown>[]): number {
  return rows.reduce((high, row) => Math.max(high, Number(row.id) || 0), 0) + 1;
}

const WRITE_TABLE: Record<string, string> = {
  "/api/products": "products",
  "/api/customers": "customers",
  "/api/till/masters/lookups": "master_lookups",
};

/** The server's one `parties` table is the fixture's four kind tables. */
const PARTY_TABLE: Record<string, string> = {
  customer: "customers",
  supplier: "suppliers",
  doctor: "doctors",
  patient: "patients",
};

/**
 * Answers one request from the fixture, or returns null when this is not a master
 * door — the caller then falls through to the test's own mock or the network guard.
 */
export async function serveMastersFromFixture(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response | null> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
  let parsed: URL;
  try {
    parsed = new URL(url, "http://localhost");
  } catch {
    return null;
  }
  const path = parsed.pathname;
  const method = String(init.method ?? "GET").toUpperCase();
  const query = Object.fromEntries(parsed.searchParams.entries());

  const door = path.match(MASTER_DOOR)?.[1];
  if (door && method === "GET") {
    let list = await fixtureRows(door);
    const type = query.type ?? "";
    if (type) {
      const ofType = list.filter((row) => String(row.type ?? "") === type);
      list = ofType.length > 0 || door !== "lookups" ? ofType : await seededLookups(type);
    }
    if (query.product_id) list = list.filter((row) => String(row.product_id) === query.product_id);
    if (query.barcode) {
      list = list.filter(
        (row) =>
          String(row.barcode ?? "") === query.barcode ||
          (Array.isArray(row.secondary_barcodes) &&
            (row.secondary_barcodes as unknown[]).map(String).includes(query.barcode)),
      );
    } else if (query.q) {
      list = list.filter((row) => beginsWith(row, query.q, PREFIXED[door]));
    }

    const pageSize = Number(query.page_size ?? query.limit ?? 1000) || 1000;
    const page = Number(query.page ?? 1) || 1;

    return json({
      success: true,
      [door]: list.slice((page - 1) * pageSize, page * pageSize),
      total_count: list.length,
      page,
      page_size: pageSize,
      took_ms: 1,
    });
  }

  if (path.match(/^\/api\/till\/masters\/lookups\/\d+\/references$/) && method === "GET") {
    return json({ success: true, references: [], candidates: [] });
  }

  if (path.match(/^\/api\/till\/masters\/lookups\/reset-(units|charge-heads)$/) && method === "POST") {
    return json({ success: true, seeded: [], removed: [], kept: [] });
  }

  const single = path.match(/^\/api\/(products|customers)\/([^/]+)$/);
  if (single && method === "GET") {
    const table = WRITE_TABLE[`/api/${single[1]}`];
    const row = (await memStorage.findById<Record<string, unknown>>(table, single[2])) as Record<string, unknown> | null;
    return row ? json({ [single[1] === "products" ? "product" : "customer"]: row }) : json({ message: "Not found" }, 404);
  }

  if (path === "/api/till/masters/parties" && method === "POST") {
    const body = (typeof init.body === "string" ? JSON.parse(init.body) : {}) as Record<string, unknown>;
    const table = PARTY_TABLE[String(body.type ?? "customer")] ?? "customers";
    const id = nextId((await memStorage.findAll(table)) as Record<string, unknown>[]);
    const row = { ...body, id };
    await memStorage.insertRecord(table, String(id), row);
    return json(row, 201);
  }

  const partyEdit = path.match(/^\/api\/till\/masters\/parties\/([^/]+)$/);
  if (partyEdit && (method === "PUT" || method === "DELETE")) {
    const body = (typeof init.body === "string" ? JSON.parse(init.body) : {}) as Record<string, unknown>;
    const kind = String(body.type ?? "customer");
    const candidates = [PARTY_TABLE[kind] ?? "customers", "customers", "suppliers", "doctors", "patients"];
    for (const table of candidates) {
      const existing = (await memStorage.findById<Record<string, unknown>>(table, partyEdit[1])) as Record<string, unknown> | null;
      if (!existing) continue;
      const row = method === "DELETE" ? { ...existing, is_active: false } : { ...existing, ...body };
      await memStorage.insertRecord(table, partyEdit[1], row);
      return json(row);
    }
    return json({ message: "Not found" }, 404);
  }

  const collection = WRITE_TABLE[path];
  if (collection) {
    const body = (typeof init.body === "string" ? JSON.parse(init.body) : {}) as Record<string, unknown>;
    const idFromCall = path.match(/^\/api\/(?:products|customers|till\/masters\/lookups)\/([^/]+)$/)?.[1];

    if (method === "POST") {
      const id = nextId((await memStorage.findAll(collection)) as Record<string, unknown>[]);
      const row = { ...body, id: Number.isFinite(Number(id)) ? id : String(id) };
      await memStorage.insertRecord(collection, String(id), row);
      return json(row, 201);
    }

    if (method === "PUT" && idFromCall) {
      const existing = ((await memStorage.findById<Record<string, unknown>>(collection, idFromCall)) ?? { id: idFromCall }) as Record<string, unknown>;
      const row = { ...existing, ...body };
      await memStorage.insertRecord(collection, idFromCall, row);
      return json(row);
    }

    if (method === "DELETE" && idFromCall) {
      const existing = ((await memStorage.findById<Record<string, unknown>>(collection, idFromCall)) ?? { id: idFromCall }) as Record<string, unknown>;
      await memStorage.insertRecord(collection, idFromCall, { ...existing, is_active: false });
      return json({ success: true, reassigned_count: 0 });
    }
  }

  return null;
}

/**
 * Wraps a test's own fetch mock so the master doors still answer while the suite
 * controls everything else — for the suites that stub `fetch` themselves.
 */
export function withMasters(other: typeof fetch): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) =>
    (await serveMastersFromFixture(input, init)) ?? other(input, init);
}
