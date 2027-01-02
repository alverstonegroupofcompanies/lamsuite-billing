import type { ReplicaKind, Row } from "./masterReplica";

/** Where the till's copy of the masters outlives a restart: one IndexedDB per store. */

export interface ReplicaMeta {
  cursor: number;
  storeId: number;
  lastFullAt: number;
  /** Unit, charge-head and other short lists by type, and the server's mark for them. */
  lookups?: Record<string, Row[]>;
  lookupsVersion?: string;
}

export interface ReplicaDisk {
  load(): Promise<{ meta: ReplicaMeta; rows: Record<ReplicaKind, Row[]> } | null>;
  save(change: {
    meta: ReplicaMeta;
    replace?: boolean;
    put: Record<ReplicaKind, Map<string, Row>>;
    remove?: Record<ReplicaKind, string[]>;
  }): Promise<void>;
  remove(): Promise<void>;
}

const KINDS: ReplicaKind[] = ["product", "batch", "party"];

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export async function openReplicaDisk(scope: string): Promise<ReplicaDisk | null> {
  if (typeof indexedDB === "undefined") return null;
  const name = `lamsuite-masters:${scope}`;

  const opening = indexedDB.open(name, 1);
  opening.onupgradeneeded = () => {
    for (const store of [...KINDS, "meta"]) opening.result.createObjectStore(store);
  };
  const db = await done(opening);
  // Another window removing the store must not be held up by this one.
  db.onversionchange = () => db.close();

  return {
    async load() {
      const tx = db.transaction([...KINDS, "meta"], "readonly");
      const [meta, ...lists] = await Promise.all([
        done(tx.objectStore("meta").get("meta")),
        ...KINDS.map((kind) => done(tx.objectStore(kind).getAll())),
      ]);
      if (!meta) return null;
      const [product, batch, party] = lists as Row[][];
      return { meta: meta as ReplicaMeta, rows: { product, batch, party } };
    },

    // One transaction: the cursor never moves past rows that were not written.
    save({ meta, replace, put, remove }) {
      return new Promise((resolve, reject) => {
        const tx = db.transaction([...KINDS, "meta"], "readwrite");
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error);
        for (const kind of KINDS) {
          const store = tx.objectStore(kind);
          if (replace) store.clear();
          for (const [id, row] of put[kind]) store.put(row, id);
          for (const id of remove?.[kind] ?? []) store.delete(id);
        }
        tx.objectStore("meta").put(meta, "meta");
      });
    },

    async remove() {
      db.close();
      await done(indexedDB.deleteDatabase(name));
    },
  };
}
