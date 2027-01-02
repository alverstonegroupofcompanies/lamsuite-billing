/**
 * T2.3 / ONL-013 — the only place a server answer is kept.
 *
 * The till is online, so a cached product list is a courtesy to the network, not a
 * fallback: it must die young and it must never survive the thing that makes it
 * wrong. Two things make that enforceable rather than a code-review hope. Every
 * entry is read under a scope whose age limit the cache owns — a screen cannot ask
 * to hold masters for a day — and every entry carries tags naming what it is about,
 * so a live notice ("batch 12 moved") drops batch rows and nothing else.
 *
 * Nothing here is written to the device. `clear()` is what a store switch or a
 * sign-out calls, and it also retires answers still in flight: a slow response from
 * the old store must not land on the new one's counter.
 */

export type CacheScope = "masters" | "stock" | "price" | "lists";

/** ONL-013: masters ≤ 60 s, anything about stock or price ≤ 10 s. */
export const TTL_CAPS: Record<CacheScope, number> = {
  masters: 60_000,
  stock: 10_000,
  price: 10_000,
  lists: 15_000,
};

/** The fields a store notice carries (see App\Events\StoreNotice). */
export interface NoticeShape {
  kind: string;
  entity: string;
  id: number;
  number: string | null;
  at: string;
}

export interface LoadOptions {
  scope?: CacheScope;
  ttlMs?: number;
  tags?: string[];
  /** Ignore what is held and go to the server — what a screen does after it saves. */
  force?: boolean;
}

interface Entry {
  value: unknown;
  expiresAt: number;
  tags: string[];
}

export interface MemoryCacheOptions {
  now?: () => number;
}

export class MemoryCache {
  private entries = new Map<string, Entry>();
  private inFlight = new Map<string, { request: Promise<unknown>; tags: string[] }>();
  /** Bumped by clear(); an answer older than the current generation is thrown away. */
  private generation = 0;
  private hits = 0;
  private misses = 0;
  private drops = 0;
  private readonly now: () => number;

  /** Told of every drop that says held data is wrong; `null` means all of it. */
  private listeners = new Set<(tag: string | null) => void>();

  onInvalidate(listener: (tag: string | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  constructor(options: MemoryCacheOptions = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  async load<T>(key: string, loader: () => Promise<T>, options: LoadOptions = {}): Promise<T> {
    const held = this.entries.get(key);
    if (held && !options.force && held.expiresAt > this.now()) {
      this.hits += 1;
      return held.value as T;
    }

    this.entries.delete(key);
    const running = this.inFlight.get(key);
    if (running) return running.request as Promise<T>;

    const startedIn = this.generation;
    const mine: { request?: Promise<unknown>; tags: string[] } = { tags: options.tags ?? tagsOfKey(key) };
    const request = (async () => {
      try {
        const value = await loader();
        // A store switch, a sign-out or a write while this was in flight makes the
        // answer stale, so it is returned to this caller but never held.
        if (this.generation === startedIn && this.inFlight.get(key) === mine) {
          this.prime(key, value, options);
        }
        return value;
      } finally {
        if (this.inFlight.get(key) === mine) this.inFlight.delete(key);
      }
    })();

    mine.request = request;
    this.inFlight.set(key, mine as { request: Promise<unknown>; tags: string[] });
    this.misses += 1;
    return request;
  }

  /** What is held right now, expired or not — a screen uses this to avoid a flash. */
  peek<T>(key: string): T | undefined {
    const held = this.entries.get(key);
    if (!held) return undefined;
    if (held.expiresAt <= this.now()) {
      this.forget(key);
      return undefined;
    }
    return held.value as T;
  }

  prime(key: string, value: unknown, options: Omit<LoadOptions, "force"> = {}): void {
    this.entries.set(key, {
      value,
      expiresAt: this.now() + this.ttlFor(options),
      tags: options.tags ?? tagsOfKey(key),
    });
  }

  /**
   * Update a held answer in place, keeping the age it already had. A till that
   * wrote one row through the server may fold it into the list it holds; what it
   * must not do is buy that list a second life, which is how a courtesy cache
   * quietly becomes a database. A key nobody holds is left unheld — the next read
   * asks the server, and gets the answer that includes the row.
   */
  replace(key: string, value: unknown): boolean {
    const held = this.entries.get(key);
    if (!held || held.expiresAt <= this.now()) return false;
    this.entries.set(key, { value, expiresAt: held.expiresAt, tags: held.tags });
    return true;
  }

  drop(key: string): boolean {
    return this.forget(key);
  }

  dropTag(tag: string, options: { silent?: boolean } = {}): number {
    if (!options.silent) for (const listener of this.listeners) listener(tag);
    // A read still on its way was asked before the change: later callers ask again.
    for (const [key, running] of [...this.inFlight]) {
      if (running.tags.includes(tag)) this.inFlight.delete(key);
    }
    let dropped = 0;
    for (const [key, entry] of [...this.entries]) {
      if (entry.tags.includes(tag) && this.forget(key)) dropped += 1;
    }
    return dropped;
  }

  /**
   * Everything a notice makes wrong: the entity it names, and the kind of change,
   * which covers the lists that show that kind of document.
   */
  dropNotice(notice: NoticeShape): number {
    return this.dropTag(notice.entity) + this.dropTag(notice.kind);
  }

  clear(): void {
    for (const listener of this.listeners) listener(null);
    this.generation += 1;
    this.entries.clear();
    this.inFlight.clear();
  }

  size(): number {
    for (const [key, entry] of [...this.entries]) {
      if (entry.expiresAt <= this.now()) this.forget(key);
    }
    return this.entries.size;
  }

  expiresAt(key: string): number | null {
    return this.entries.get(key)?.expiresAt ?? null;
  }

  stats(): { hits: number; misses: number; drops: number } {
    return { hits: this.hits, misses: this.misses, drops: this.drops };
  }

  private ttlFor(options: LoadOptions): number {
    const cap = TTL_CAPS[options.scope ?? "lists"];
    const asked = options.ttlMs ?? cap;
    return Math.min(Math.max(0, asked), cap);
  }

  private forget(key: string): boolean {
    if (!this.entries.delete(key)) return false;
    this.drops += 1;
    return true;
  }
}

/** `stock:batch:12` is about stock and about a batch. */
function tagsOfKey(key: string): string[] {
  return key.split(":").filter((part, index) => index < 2 && !/^\d+$/.test(part));
}

export const memoryCache = new MemoryCache();
