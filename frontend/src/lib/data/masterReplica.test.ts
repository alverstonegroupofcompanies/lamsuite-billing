import { afterEach, describe, expect, it, vi } from "vitest";
import { MasterReplica, TRUSTED_FOR_MS, type ReplicaKind, type ReplicaOptions, type Row } from "./masterReplica";
import { memoryCache } from "./memoryCache";
import type { ReplicaDisk } from "./replicaDisk";
import { ServerRefusal } from "./transport";

/** A server small enough to change under the till, and a disk that outlives it. */
function world() {
  const server: Record<ReplicaKind, Row[]> = {
    product: [
      { id: 1, name: "Dolo 650", barcode: "890001", secondary_barcodes: ["111"] },
      { id: 2, name: "Calpol", generic_name: "paracetamol dolo", barcode: "890002" },
    ],
    batch: [{ id: 10, product_id: 1, batch_no: "B1", stock_qty: "5.00", expiry_date: "2027-05-01" }],
    party: [{ id: 20, name: "Asha", type: "customer", phone: "999" }],
  };
  const moved: Record<ReplicaKind, Row[]> = { product: [], batch: [], party: [] };
  const state = { time: 1_000_000, down: false, status: 0, scope: "api|1", fullReads: 0 };
  const held = new Map<string, Awaited<ReturnType<ReplicaDisk["load"]>>>();

  const disk = async (scope: string): Promise<ReplicaDisk> => ({
    load: async () => held.get(scope) ?? null,
    save: async ({ meta, replace, put, remove }) => {
      const before = replace ? null : held.get(scope);
      const rows = { product: [] as Row[], batch: [] as Row[], party: [] as Row[] };
      for (const kind of Object.keys(rows) as ReplicaKind[]) {
        const byId = new Map((before?.rows[kind] ?? []).map((row) => [String(row.id), row]));
        for (const [id, row] of put[kind]) byId.set(id, row);
        for (const id of remove?.[kind] ?? []) byId.delete(id);
        rows[kind] = [...byId.values()];
      }
      held.set(scope, { meta, rows });
    },
    remove: async () => void held.delete(scope),
  });

  const options: ReplicaOptions = {
    scope: () => state.scope,
    disk,
    now: () => state.time,
    fetchList: async (kind) => {
      if (kind === "product") state.fullReads += 1;
      return server[kind].map((row) => ({ ...row }));
    },
    fetchChanges: vi.fn(async (query) => {
      if (state.down) throw new Error("offline");
      if (state.status) throw new ServerRefusal("NO", "no", state.status, null);
      return {
        cursor: Math.floor(state.time / 1000),
        store_id: 1,
        counts: { product: server.product.length, batch: server.batch.length, party: server.party.length },
        ...(query.since ? { products: moved.product, batches: moved.batch, parties: moved.party } : {}),
        ...(query.ids
          ? { ids: Object.fromEntries(String(query.ids).split(",").map((k) => [k, server[k as ReplicaKind].map((r) => r.id as number)])) }
          : {}),
      };
    }),
  };
  return { server, moved, state, held, options };
}

const replicas: MasterReplica[] = [];
const started = (options: ReplicaOptions) => {
  const replica = new MasterReplica();
  replica.start(options);
  replicas.push(replica);
  return replica;
};
const names = (rows: Row[] | null) => rows?.map((row) => row.name);

afterEach(() => replicas.splice(0).forEach((replica) => replica.stop()));

describe("masterReplica", () => {
  it("answers lists, searches and scans from the copy the way the server orders them", async () => {
    const { options } = world();
    const replica = started(options);

    expect(names(await replica.answer("product"))).toEqual(["Calpol", "Dolo 650"]);
    expect(names(await replica.answer("product", { q: "dolo", match: "contains" }))).toEqual(["Dolo 650", "Calpol"]);
    expect(names(await replica.answer("product", { barcode: "111" }))).toEqual(["Dolo 650"]);
    expect(await replica.answer("batch", { productId: 1 })).toHaveLength(1);
    expect((await replica.product(1))?.batches).toHaveLength(1);
    expect(await replica.page("product", { page: 2, page_size: 1 })).toMatchObject({ total: 2 });
  });

  it("leaves an unmatched search and a ranked list to the server", async () => {
    const { options } = world();
    const replica = started(options);
    await replica.answer("product");

    expect(await replica.answer("product", { q: "zzz" })).toBeNull();
    expect(await replica.answer("party", { sort: "frequent" })).toBeNull();
  });

  it("catches up on changes and deletions after a write, without reading everything again", async () => {
    const { server, moved, state, options, held } = world();
    const replica = started(options);
    await replica.answer("product");

    const edited = { id: 1, name: "Dolo 500", barcode: "890001" };
    server.product = [edited];
    moved.product = [edited];
    memoryCache.dropTag("masters");

    expect(names(await replica.answer("product"))).toEqual(["Dolo 500"]);
    expect(state.fullReads).toBe(1);
    expect(held.get("api|1")?.rows.product).toEqual([edited]);
  });

  it("opens from disk after a restart by asking only for changes", async () => {
    const { state, options } = world();
    await started(options).answer("product");
    replicas.splice(0).forEach((replica) => replica.stop());

    expect(await started(options).answer("product")).toHaveLength(2);
    expect(state.fullReads).toBe(1);
  });

  it("stops answering once it has not heard from the server, and for another store's copy", async () => {
    const { state, options } = world();
    const replica = started(options);
    await replica.answer("product");

    state.down = true;
    state.time += TRUSTED_FOR_MS + 1;
    expect(await replica.answer("product")).toBeNull();

    state.down = false;
    state.scope = "api|2";
    expect(await replica.answer("product")).toBeNull();
  });

  it("asks the server for good when there is no changes door", async () => {
    const { state, options } = world();
    state.status = 404;
    const replica = started(options);

    expect(await replica.answer("product")).toBeNull();
    expect(await replica.answer("product")).toBeNull();
    expect(state.fullReads).toBe(0);
  });

  it("keeps the stored copy when a request is refused before the till has signed in", async () => {
    const { state, options, held } = world();
    await started(options).answer("product");
    replicas.splice(0).forEach((replica) => replica.stop());

    state.status = 401;
    const replica = started(options);
    expect(await replica.answer("product")).toBeNull();
    expect(held.size).toBe(1);

    state.status = 0;
    expect(await replica.answer("product")).toHaveLength(2);
    expect(state.fullReads).toBe(1);
  });

  it("pages batches by part of the number, naming their products", async () => {
    const { options } = world();
    const replica = started(options);
    await replica.answer("product");

    const page = await replica.page("batch", { q: "1", match: "contains", page: 1, page_size: 10, names: true });
    expect(page).toMatchObject({ total: 1, rows: [{ batch_no: "B1", product_name: "Dolo 650" }] });
  });

  it("holds a lookup list until the server's mark for them moves", async () => {
    const { state, options } = world();
    let version = "1:a";
    let unit = "Strip";
    const inner = options.fetchChanges!;
    options.fetchChanges = async (query) => ({ ...(await inner(query)), lookups_version: version });
    options.fetchLookups = vi.fn(async () => [{ id: 1, name: unit }]);
    const replica = started(options);
    await replica.answer("product");

    expect(await replica.lookups("unit")).toMatchObject([{ name: "Strip" }]);
    await replica.lookups("unit");
    expect(options.fetchLookups).toHaveBeenCalledTimes(1);

    unit = "Box";
    version = "1:b";
    state.time += TRUSTED_FOR_MS + 1;
    expect(await replica.answer("product")).toHaveLength(2);
    expect(await replica.lookups("unit")).toMatchObject([{ name: "Box" }]);
  });

  it("drops the stored copy when a working till is refused", async () => {
    const { state, options, held } = world();
    const replica = started(options);
    await replica.answer("product");

    state.status = 401;
    state.time += TRUSTED_FOR_MS + 1;
    expect(await replica.answer("product")).toBeNull();
    expect(held.size).toBe(0);
  });
});
