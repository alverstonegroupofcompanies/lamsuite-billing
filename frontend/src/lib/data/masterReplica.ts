import { memoryCache } from "./memoryCache";
import { openReplicaDisk, type ReplicaDisk } from "./replicaDisk";
import { apiRequest, ServerRefusal } from "./transport";

/**
 * The till's own copy of the store's products, batches and parties (supersedes
 * ADR 0004's "no cache"). Screens and the type-ahead read it; the server stays
 * the only writer, and `/api/till/masters/changes` keeps the copy current.
 *
 * It answers only while it can be trusted: loaded for the active store, and
 * brought up to date within `TRUSTED_FOR_MS`. Otherwise `answer` says null and
 * the caller asks the server, as it did before there was a copy. A server
 * without the changes door leaves the till on that path for good.
 */

export type ReplicaKind = "product" | "batch" | "party";
export type Row = Record<string, unknown>;

export const SYNC_EVERY_MS = 15_000;
export const TRUSTED_FOR_MS = 60_000;
const FULL_EVERY_MS = 24 * 60 * 60_000;
/** How long a screen waits for a catch-up before asking the server itself. */
const WAIT_MS = 2_500;
/** A copy that still disagrees after a full read is not re-read on every tick. */
const REPAIR_EVERY_MS = 5 * 60_000;
const UNSUPPORTED_RETRY_MS = 10 * 60_000;
const PAGE = 2000;

const KINDS: ReplicaKind[] = ["product", "batch", "party"];
const COLLECTION: Record<ReplicaKind, string> = { product: "products", batch: "batches", party: "parties" };
const STALE_TAGS = new Set(["masters", "stock", "product", "batch", "party"]);

export interface ReplicaQuery {
  q?: string;
  match?: "contains";
  barcode?: string;
  type?: string;
  sort?: string;
  productId?: number | string;
  page?: number;
  page_size?: number;
  force?: boolean;
  /** Only for `batch`: carry each row's `product_name`. */
  names?: boolean;
}

interface ChangesBody {
  cursor: number;
  store_id: number;
  full?: boolean;
  counts: Record<ReplicaKind, number>;
  lookups_version?: string;
  products?: Row[];
  batches?: Row[];
  parties?: Row[];
  ids?: Partial<Record<ReplicaKind, Array<number | string>>>;
}

export interface ReplicaOptions {
  /** Names the store whose copy this is; null while no store is claimed. */
  scope: () => string | null;
  disk?: (scope: string) => Promise<ReplicaDisk | null>;
  fetchChanges?: (query: Record<string, string | number>) => Promise<ChangesBody>;
  fetchList?: (kind: ReplicaKind) => Promise<Row[]>;
  fetchLookups?: (type: string) => Promise<Row[]>;
  now?: () => number;
}

const emptyRows = (): Record<ReplicaKind, Map<string, Row>> => ({
  product: new Map(),
  batch: new Map(),
  party: new Map(),
});

export class MasterReplica {
  private options: ReplicaOptions | null = null;
  private scope: string | null = null;
  private disk: ReplicaDisk | null = null;
  private rows = emptyRows();
  private lookupLists: Record<string, Row[]> = {};
  private lookupsVersion: string | undefined;
  private cursor: number | null = null;
  private storeId: number | null = null;
  private lastSyncAt = 0;
  private lastFullAt = 0;
  private lastRepairAt = 0;
  private unsupportedUntil = 0;
  private distrusted = false;
  private dirtySeq = 0;
  private syncedSeq = 0;
  private generation = 0;
  private opening: Promise<void> | null = null;
  private running: { seq: number; promise: Promise<boolean> } | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private kick: ReturnType<typeof setTimeout> | null = null;
  private detach: Array<() => void> = [];
  private sorted = new Map<ReplicaKind, Row[]>();

  start(options: ReplicaOptions): void {
    this.stop();
    this.options = options;
    this.detach.push(memoryCache.onInvalidate((tag) => {
      // This till edited a unit or the like: what it holds of them is wrong now.
      if (tag === "lookup") this.lookupLists = {};
      if (tag === null || STALE_TAGS.has(tag) || tag === "lookup") this.markStale();
    }));
    if (typeof window !== "undefined") {
      const wake = () => void this.tick();
      window.addEventListener("focus", wake);
      window.addEventListener("online", wake);
      this.detach.push(() => {
        window.removeEventListener("focus", wake);
        window.removeEventListener("online", wake);
      });
    }
    this.timer = setInterval(() => void this.tick(), SYNC_EVERY_MS);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.kick) clearTimeout(this.kick);
    this.timer = this.kick = null;
    this.detach.splice(0).forEach((off) => off());
    this.discard();
    this.scope = null;
    this.options = null;
  }

  /** Something was written or announced: the next read waits for a catch-up. */
  markStale(): void {
    if (!this.options) return;
    this.dirtySeq += 1;
    if (this.kick) return;
    this.kick = setTimeout(() => {
      this.kick = null;
      void this.tick();
    }, 50);
  }

  /** "Refresh data": drop the copy's word for everything and read it all again. */
  async refresh(): Promise<boolean> {
    if (!this.options) return false;
    this.unsupportedUntil = 0;
    await this.open();
    const ok = await this.sync(true);
    memoryCache.clear();
    return ok;
  }

  /** A store this workstation let go of leaves nothing behind on it. */
  async forget(scope: string): Promise<void> {
    if (!this.options) return;
    if (scope === this.scope) {
      const disk = this.disk;
      this.discard();
      this.scope = null;
      await disk?.remove();
      return;
    }
    await (await this.openDisk(scope))?.remove();
  }

  /** The rows a master read would have been answered with, or null to ask the server. */
  async answer(kind: ReplicaKind, query: ReplicaQuery = {}): Promise<Row[] | null> {
    const page = await this.page(kind, query);
    if (!page) return null;
    // Nothing matched what was typed or scanned: it may be newer than the copy.
    if ((query.q || query.barcode) && page.total === 0) return null;
    return page.rows;
  }

  async page(kind: ReplicaKind, query: ReplicaQuery = {}): Promise<{ rows: Row[]; total: number } | null> {
    if (query.sort) return null;
    const wholeList = !query.q && !query.barcode;
    if (!(await this.ready(wholeList, Boolean(query.force)))) return null;

    const matched = this.select(kind, query);
    let rows = matched;
    if (query.page !== undefined || query.page_size !== undefined) {
      const size = Math.min(PAGE, Math.max(1, query.page_size ?? 1000));
      const from = (Math.max(1, query.page ?? 1) - 1) * size;
      rows = matched.slice(from, from + size);
    }
    if (query.names) {
      rows = rows.map((row) => ({ ...row, product_name: this.rows.product.get(String(row.product_id))?.name }));
    }
    return { rows, total: matched.length };
  }

  /** A unit, charge-head or similar list: read from the server once, then held until it changes. */
  async lookups(type: string): Promise<Row[] | null> {
    if (!(await this.ready(false, false))) return null;
    const held = this.lookupLists[type];
    if (held) return [...held];

    const generation = this.generation;
    const version = this.lookupsVersion;
    const rows = await (this.options?.fetchLookups ?? fetchLookups)(type).catch(() => null);
    if (!rows || this.moved(generation)) return null;
    if (version === this.lookupsVersion) {
      this.lookupLists[type] = rows;
      await this.persist({ put: emptyRows() });
    }
    return [...rows];
  }

  /** One product with its batches, as `/api/products/{id}` answers it. */
  async product(id: string | number): Promise<Row | null> {
    if (!(await this.ready(false, false))) return null;
    const row = this.rows.product.get(String(id));
    if (!row) return null;
    return { ...row, batches: this.select("batch", { productId: id }) };
  }

  private async ready(wholeList: boolean, force: boolean): Promise<boolean> {
    if (!this.options) return false;
    const opened = this.open();
    // A search never waits for a first load; a whole list would only load it twice.
    if (this.cursor === null) {
      if (!wholeList) {
        void opened.then(() => this.tick());
        return false;
      }
      await opened;
      if (this.cursor === null) return this.within(this.sync());
    }
    const age = this.now() - this.lastSyncAt;
    if (force || this.dirtySeq > this.syncedSeq || age > TRUSTED_FOR_MS) {
      return (await this.within(this.sync())) && !this.distrusted;
    }
    if (age > SYNC_EVERY_MS) void this.sync();
    return !this.distrusted;
  }

  /** A first load is waited for in full; a catch-up only briefly. */
  private within(work: Promise<boolean>): Promise<boolean> {
    if (this.cursor === null) return work;
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), WAIT_MS);
      void work.then((ok) => {
        clearTimeout(timer);
        resolve(ok);
      });
    });
  }

  private async tick(): Promise<void> {
    if (!this.options) return;
    await this.open();
    const dueFull = this.cursor !== null && this.now() - this.lastFullAt > FULL_EVERY_MS;
    await this.sync(dueFull);
  }

  /** Follows a store switch and reads what this device already holds for it. */
  private open(): Promise<void> {
    const scope = this.options?.scope() ?? null;
    if (scope === this.scope) return this.opening ?? Promise.resolve();

    this.discard();
    this.scope = scope;
    if (scope === null) return Promise.resolve();

    const generation = this.generation;
    this.opening = (async () => {
      const disk = await this.openDisk(scope);
      const held = await disk?.load().catch(() => null);
      if (generation !== this.generation) return;
      this.disk = disk;
      if (!held) return;
      for (const kind of KINDS) this.rows[kind] = new Map(held.rows[kind].map((row) => [String(row.id), row]));
      this.cursor = held.meta.cursor;
      this.storeId = held.meta.storeId;
      this.lastFullAt = held.meta.lastFullAt;
      this.lookupLists = held.meta.lookups ?? {};
      this.lookupsVersion = held.meta.lookupsVersion;
      // Held rows are shown only after the server has said what moved since.
      this.lastSyncAt = 0;
    })().catch(() => {});
    return this.opening;
  }

  private sync(full = false): Promise<boolean> {
    const seq = this.dirtySeq;
    if (!full && this.running && this.running.seq >= seq) return this.running.promise;

    const before = this.running?.promise ?? Promise.resolve(true);
    const mine = { seq, promise: before.then(() => this.run(full)) };
    this.running = mine;
    void mine.promise.then(() => {
      if (this.running === mine) this.running = null;
    });
    return mine.promise;
  }

  private async run(full: boolean): Promise<boolean> {
    await this.open();
    if (this.scope === null || this.now() < this.unsupportedUntil) return false;
    const generation = this.generation;
    const seq = this.dirtySeq;
    try {
      if (full || this.cursor === null) await this.readAll(generation);
      else await this.readChanges(generation);
      if (this.moved(generation)) return false;
      this.syncedSeq = seq;
      this.lastSyncAt = this.now();
      return true;
    } catch (error) {
      const status = error instanceof ServerRefusal ? error.status : 0;
      if (status === 404) this.unsupportedUntil = this.now() + UNSUPPORTED_RETRY_MS;
      // Refused: nothing held is served. The stored copy goes only if this session's
      // credential had worked, which means it was revoked; a refusal at start-up can
      // simply be a request that left before the credential was in place.
      if (status === 401 || status === 403) {
        const disk = this.lastSyncAt > 0 ? this.disk : null;
        this.discard();
        this.scope = null;
        await disk?.remove().catch(() => {});
      }
      return false;
    }
  }

  private async readAll(generation: number): Promise<void> {
    // The cursor is taken first, so a write during the read is asked for again.
    const head = await this.changes({});
    this.expectStore(head);
    const lists = await Promise.all(KINDS.map((kind) => this.list(kind)));
    if (this.moved(generation)) return;

    KINDS.forEach((kind, at) => {
      this.rows[kind] = new Map(lists[at].map((row) => [String(row.id), row]));
    });
    this.sorted.clear();
    this.cursor = head.cursor;
    this.storeId = head.store_id;
    this.lookupLists = {};
    this.lookupsVersion = head.lookups_version;
    this.lastFullAt = this.now();
    this.distrusted = false;
    this.publish();
    await this.persist({ replace: true, put: this.rows });
  }

  private async readChanges(generation: number): Promise<void> {
    const body = await this.changes({ since: this.cursor as number });
    if (this.moved(generation)) return;
    this.expectStore(body);
    if (body.full || body.store_id !== this.storeId) return this.readAll(generation);

    const put = emptyRows();
    const remove: Record<ReplicaKind, string[]> = { product: [], batch: [], party: [] };
    const sent: Record<ReplicaKind, Row[]> = {
      product: body.products ?? [],
      batch: body.batches ?? [],
      party: body.parties ?? [],
    };
    for (const kind of KINDS) {
      for (const row of sent[kind]) {
        const id = String(row.id);
        // The overlap re-sends recent rows; an identical one is not a change.
        if (JSON.stringify(this.rows[kind].get(id)) === JSON.stringify(row)) continue;
        this.rows[kind].set(id, row);
        put[kind].set(id, row);
      }
    }

    // More rows here than the store holds: something was deleted.
    const over = KINDS.filter((kind) => this.rows[kind].size > body.counts[kind]);
    if (over.length > 0) {
      const answer = await this.changes({ ids: over.join(",") });
      if (generation !== this.generation) return;
      for (const kind of over) {
        const kept = new Set((answer.ids?.[kind] ?? []).map(String));
        for (const id of [...this.rows[kind].keys()]) {
          if (kept.has(id)) continue;
          this.rows[kind].delete(id);
          put[kind].delete(id);
          remove[kind].push(id);
        }
      }
    }

    // Fewer rows than the store holds: something was missed.
    if (KINDS.some((kind) => this.rows[kind].size < body.counts[kind])) {
      if (this.now() - this.lastRepairAt > REPAIR_EVERY_MS) {
        this.lastRepairAt = this.now();
        return this.readAll(generation);
      }
      this.distrusted = true;
    }

    this.cursor = body.cursor;
    if (body.lookups_version !== this.lookupsVersion) {
      this.lookupsVersion = body.lookups_version;
      this.lookupLists = {};
      memoryCache.dropTag("lookup", { silent: true });
    }
    const changed = KINDS.some((kind) => put[kind].size > 0 || remove[kind].length > 0);
    if (changed) {
      this.sorted.clear();
      this.publish();
    }
    await this.persist({ put, remove });
  }

  /** The copy, or the store it is for, changed while a read was on its way. */
  private moved(generation: number): boolean {
    return generation !== this.generation || (this.options?.scope() ?? null) !== this.scope;
  }

  /** Mid-switch a read can carry the other store's credential; it must not be filed here. */
  private expectStore(body: ChangesBody): void {
    const named = Number(this.scope?.split("|").pop());
    if (Number.isInteger(named) && named > 0 && body.store_id !== named) {
      throw new Error("The server answered for another store than the one this copy is of.");
    }
  }

  /** Lists already handed out are old now; dropped quietly so this is not read as a write. */
  private publish(): void {
    memoryCache.dropTag("masters", { silent: true });
    memoryCache.dropTag("stock", { silent: true });
  }

  private async persist(change: {
    replace?: boolean;
    put: Record<ReplicaKind, Map<string, Row>>;
    remove?: Record<ReplicaKind, string[]>;
  }): Promise<void> {
    if (!this.disk || this.cursor === null || this.storeId === null) return;
    const meta = {
      cursor: this.cursor,
      storeId: this.storeId,
      lastFullAt: this.lastFullAt,
      lookups: this.lookupLists,
      lookupsVersion: this.lookupsVersion,
    };
    // A device that will not write keeps its copy in memory for this session.
    await this.disk.save({ ...change, meta }).catch(() => {});
  }

  private select(kind: ReplicaKind, query: ReplicaQuery): Row[] {
    let rows = this.ordered(kind);
    if (kind === "batch" && query.q && query.match === "contains") {
      const part = query.q.trim().toLowerCase();
      if (query.productId !== undefined) {
        const id = String(Number(query.productId));
        rows = rows.filter((row) => String(row.product_id) === id);
      }
      return rows.filter((row) => lower(row.batch_no).includes(part));
    }
    if (kind === "batch" && query.productId !== undefined) {
      const id = String(Number(query.productId));
      rows = rows.filter((row) => String(row.product_id) === id);
    }
    if (kind === "party" && query.type) rows = rows.filter((row) => row.type === query.type);
    if (kind === "product" && query.barcode) {
      const code = query.barcode.trim().toLowerCase();
      rows = rows.filter((row) => lower(row.barcode) === code || extraCodes(row).includes(code));
    }

    const term = (query.q ?? "").trim().toLowerCase();
    if (!term) return [...rows];

    if (kind === "product" && query.match === "contains") {
      const digits = /^\d+$/.test(term);
      const first: Row[] = [];
      const rest: Row[] = [];
      for (const row of rows) {
        if (lower(row.name).startsWith(term)) first.push(row);
        else if (
          ["name", "generic_name", "print_name", "barcode", "hsn_sac_code"].some((f) => lower(row[f]).includes(term)) ||
          (digits && extraCodes(row).some((code) => code.includes(term)))
        ) rest.push(row);
      }
      return first.concat(rest);
    }

    const fields =
      kind === "product" ? ["barcode", "name", "generic_name", "print_name"]
      : kind === "batch" ? ["batch_no"]
      : ["name", "phone", "gstin", "reg_no"];
    return rows.filter((row) => fields.some((field) => lower(row[field]).startsWith(term)));
  }

  /** In the server's order: names then id, batches by expiry then id. */
  private ordered(kind: ReplicaKind): Row[] {
    let rows = this.sorted.get(kind);
    if (!rows) {
      const field = kind === "batch" ? "expiry_date" : "name";
      const compare = new Intl.Collator(undefined, { sensitivity: "base" }).compare;
      rows = [...this.rows[kind].values()].sort(
        (a, b) => compare(String(a[field] ?? ""), String(b[field] ?? "")) || Number(a.id) - Number(b.id),
      );
      this.sorted.set(kind, rows);
    }
    return rows;
  }

  private discard(): void {
    this.generation += 1;
    this.rows = emptyRows();
    this.lookupLists = {};
    this.lookupsVersion = undefined;
    this.sorted.clear();
    this.cursor = this.storeId = this.disk = this.opening = null;
    this.lastSyncAt = this.lastFullAt = this.lastRepairAt = this.unsupportedUntil = 0;
    this.distrusted = false;
  }

  private now(): number {
    return (this.options?.now ?? Date.now)();
  }

  private openDisk(scope: string): Promise<ReplicaDisk | null> {
    return (this.options?.disk ?? openReplicaDisk)(scope).catch(() => null);
  }

  private async changes(query: Record<string, string | number>): Promise<ChangesBody> {
    const body = await (this.options?.fetchChanges ?? fetchChanges)(query);
    if (!body || !body.counts || typeof body.cursor !== "number") {
      throw new Error("The server answered the changes without a cursor in it.");
    }
    return body;
  }

  private list(kind: ReplicaKind): Promise<Row[]> {
    return (this.options?.fetchList ?? fetchList)(kind);
  }
}

const lower = (value: unknown): string => String(value ?? "").toLowerCase();

function extraCodes(row: Row): string[] {
  const list = row.secondary_barcodes;
  if (!Array.isArray(list)) return [];
  return list.map((entry) => lower(typeof entry === "object" && entry ? (entry as Row).code : entry));
}

async function fetchChanges(query: Record<string, string | number>): Promise<ChangesBody> {
  const response = await apiRequest<ChangesBody>({ method: "GET", path: "/api/till/masters/changes", query });
  return response.body as ChangesBody;
}

async function fetchLookups(type: string): Promise<Row[]> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/till/masters/lookups",
    query: { type },
  });
  const rows = response.body?.lookups ?? response.body?.data;
  if (!Array.isArray(rows)) throw new Error("The server answered the lookup list without a list in it.");
  return rows as Row[];
}

async function fetchList(kind: ReplicaKind): Promise<Row[]> {
  const read = async (page: number): Promise<{ rows: Row[]; total: number }> => {
    const response = await apiRequest<Record<string, unknown>>({
      method: "GET",
      path: `/api/till/masters/${COLLECTION[kind]}`,
      query: { page, page_size: PAGE },
      timeoutMs: 60_000,
    });
    const rows = response.body?.[COLLECTION[kind]];
    if (!Array.isArray(rows)) throw new Error(`The server answered the ${kind} list without a list in it.`);
    return { rows: rows as Row[], total: Number(response.body?.total_count) };
  };

  try {
    const first = await read(1);
    const all = [...first.rows];
    // A few pages at a time, so a long catalogue does not crowd out billing.
    const pages = first.rows.length > 0 && first.total > first.rows.length ? Math.ceil(first.total / first.rows.length) : 1;
    for (let next = 2; next <= pages; next += 3) {
      const batch = [next, next + 1, next + 2].filter((page) => page <= pages);
      for (const answer of await Promise.all(batch.map(read))) all.push(...answer.rows);
    }
    return all;
  } catch (error) {
    // A counter that may not see customers simply holds none.
    if (kind === "party" && error instanceof ServerRefusal && error.status === 403) return [];
    throw error;
  }
}

export const replicaScope = (apiBase: string, storeId: string | number): string => `${apiBase}|${storeId}`;

export const masterReplica = new MasterReplica();
