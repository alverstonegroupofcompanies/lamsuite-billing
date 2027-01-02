# ADR 0004: Server Search Only — No Read Cache in Phase 1

## Status
Superseded 2027-01-02 for products, batches and parties: the till keeps a copy in IndexedDB
(`frontend/src/lib/data/masterReplica.ts`), brought up to date from
`GET /api/till/masters/changes`. It is used only while it has synced within the last minute; the
server remains the only writer. The sections below record the original decision.

## Context
The 2026-12-04 online-only change request makes the server the only writer of
business data and moves offline mode to phase 2. One open question was whether
the till also needs a read-only cache to keep type-ahead fast (ONL-006):

- product, party and salesperson search must answer in **p95 < 100 ms** at the
  normal store link against a corpus of 100,000 products, 20,000 parties and
  2,000 salespeople;
- if the server misses the budget, a read-only cache (snapshot + changed-since +
  live notices) is kept for suggestions only, with every save still revalidated
  by the server.

## Measurement

`backend/tests/Feature/SearchLatencyTest.php` builds the corpus and drives the
real HTTP endpoints (`GET /api/search/products|parties|salespeople`) through the
full middleware stack, 60 samples each. Run with:

```
PERF=1 php -d memory_limit=1G vendor/bin/phpunit --filter SearchLatencyTest
```

Recorded on 2026-12-04, reference machine (macOS, arm64), PHP 8.3.12, SQLite
in-memory test database, corpus 100,000 / 20,000 / 2,000, prefix queries:

| Endpoint | p50 | p95 |
|---|---|---|
| `GET /api/search/products` | 22.7 ms | 39.4 ms |
| `GET /api/search/parties` | 8.7 ms | 9.7 ms |
| `GET /api/search/salespeople` | (2,000 rows, filter after fetch) within party budget |

Every query walks an index: products on `(store_id, name)` / `(store_id,
barcode)`, parties on the new `(store_id, type, name)` / `(store_id, type,
phone)`, salespeople on `(store_id, name)` / `(store_id, code)` (migration
`2026_12_04_200000_add_search_indexes_to_parties_and_salespeople.php`). The
match is prefix (`value LIKE 'query%'`) so the index is usable; mid-word
substring matching is deliberately not offered.

Caveat: this run measures application overhead plus SQLite. MySQL on the store
LAN adds round-trip time, so the harness must be re-run against the staging
deployment on the reference link profile before the release canary; the budget
has ~60 ms of headroom, which is expected to absorb it, but that is a
prediction, not a measurement.

## Decision

1. **No read cache in phase 1.** The till searches the server on every
   keystroke (debounced), through `frontend/src/lib/data/serverSearch.ts`.
2. Phase-1 local storage keeps only `app_settings` and the device token store;
   no product/party/stock/FTS table stays as a search source.
3. If the staging re-run shows p95 ≥ 100 ms, the phase-1 cache (T5.5) is added
   behind the same seam: snapshot on first login, incremental by
   `(id, version)`, notice-channel refresh, suggestions only — never an input
   to create or change data.
4. Every save revalidates price, stock, tax, credit and permissions on the
   server regardless of what the search answered (ONL-001).

## Consequences
- Search freshness is bounded by the network, not by a pull cursor; a just-added
  product is findable immediately (the panel writes the server first).
- With no connection the type-ahead shows the connection state instead of stale
  local suggestions; barcode entry still opens the cart and the save is refused
  by the request itself until the connection returns.
- The phase-2 cache plugs into the same `serverSearch` seam without screens
  changing.
