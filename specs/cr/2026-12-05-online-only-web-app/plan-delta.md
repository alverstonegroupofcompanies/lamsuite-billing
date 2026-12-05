# Plan Delta — Online-only, web-app model

**CR:** 2026-12-05 · **Status:** DRAFT, awaiting approval
**Siblings:** [impact-analysis.md](impact-analysis.md) · [removal-inventory.md](removal-inventory.md) ·
[spec-delta.md](spec-delta.md) · [task-delta.md](task-delta.md)

Changes to `specs/02-plan.md` (architecture §3, data §6, rollout §7) and the new phase-1 build prompt.

---

## 1. Target architecture

```
 Desktop shell (Tauri)             Browser (later: app.DOMAIN)
 ┌──────────────────────┐          ┌──────────────────────┐
 │ same React front end │          │ same React front end │
 │  screens             │          │  screens             │
 │  lib/data (seam) ────┼── HTTPS ─┼──────────────────────┼──► Laravel API (only source of data)
 │  memory TTL cache    │   + WSS  │  memory TTL cache    │      ├─ live doors (idempotent, numbered in txn)
 │  platform/tauri ─────┤          │  platform/browser    │      ├─ search (indexed)
 │   print, token vault,│          │   window.print,      │      ├─ drafts, held bills
 │   saveFile, scanner  │          │   download, memory   │      ├─ Reverb: private-store.{id}
 └──────────────────────┘          └──────────────────────┘      └─ MySQL (row-locked sequences)
   disk: prefs + device token only
```

Layers in the front end:

1. **Screens** call only `lib/data` repositories and `platform/*`. A lint rule (`no-restricted-imports`)
   forbids `@tauri-apps/api`, `invoke`, `localStorage`, `indexedDB` outside `platform/` and `lib/prefs/`.
2. **`lib/data`** — repositories (masters, search, documents, drafts, held bills, reports, settings),
   `commands.ts` (writes with idempotency keys), `writeResolver.ts` (uncertain outcome state machine),
   `connectionStore.ts` (heartbeat, slow/disconnected, backoff), `memoryCache.ts` (TTL + invalidation by
   live notice), `liveNotices.ts` (Reverb client).
3. **`platform/`** — `PlatformAdapter` interface; `tauriAdapter` and `browserAdapter`; picked once at boot.
4. **`lib/prefs`** — the only persistent store: preferences under `lamsuite_pref_*`.

Server additions: `BroadcastsStoreNotice` (after-commit events), `AppVersionGate` middleware, `SearchController`
with prefix indexes and narrow projection, `CounterHealthService` (heartbeat → latency, last error,
connection events), `ReconcileDailyCommand`, `numbering:gaps` with alert.

## 2. Performance design (PERF-001…004)

| Lever | Setting |
|---|---|
| Search | `GET /api/search`; prefix match on indexed `name_normalized`, exact on `barcode`/`code`; projection only; limit 20; no eager batches (batch list on selection) |
| Requests | debounce 120 ms; `AbortController` cancels the stale request; one in-flight search per field |
| Transport | HTTP keep-alive / HTTP/2 via Traefik; `Content-Encoding: br/gzip`; JSON without nulls |
| Caching | memory only: masters 60 s, stock/price 10 s, settings until `settings.changed` notice; any write invalidates the keys it touches |
| Lists | server pagination (cursor or page), 50 rows; skeleton states |
| Freshness | Reverb notice → invalidate → refetch visible list; budget ≤ 5 s end to end |
| Measurement | `PerfProbe` in the front end records p50/p95 per operation; server timing header `Server-Timing`; harness `tests/perf/` with 20 simulated counters and the 100k corpus (`perf:corpus`, WIP) |

## 3. Numbering design (DOC)

Already built in the WIP (`NumberAllocator`): `SELECT … FOR UPDATE` on the `(store, type, fy)` row inside
the document transaction, increment, insert `document_numbers` row, commit with the document. Remaining:
remove counter series paths, gap report + owner alert, reconciliation job, admin page, migration proof.

## 4. Rollout (replaces 12-04 §7)

| Step | What | Gate |
|---|---|---|
| 0 | Tag `pre-online-only` on `a9fe690`; full MySQL dump of production; commit WIP to `cr/online-only-web` | backup restore tested on staging |
| 1 | **Server 3.0.0** to staging: live doors, numbering, Reverb notices, version gate (minimum still 2.5.x), legacy push doors still on for flushing | all backend suites green incl. MySQL concurrency |
| 2 | `numbering:dry-run` on a production copy → duplicates report; fix data with owner; `numbering:migrate --prove` | proof report: no duplicates, next = highest+1 per series |
| 3 | **Server 3.0.0** to production; run `numbering:migrate` per store | proof stored in `test-reports/numbering/` |
| 4 | **Desktop 3.0.0** released through the updater; first start runs the upgrade check (UPG-001…003) | flush report per counter visible in admin |
| 5 | **Flush window: 14 days** (Q4). Admin "Upgrade status" lists counters not yet on 3.0.0 or with unsent items | per store: all counters flushed → that store may cut over early |
| 6 | Cutover: set minimum version 3.0.0 (old versions get 426 "Update required"); **Server 3.0.1** deletes legacy push doors, queue/flush code, drops the sync tables and `counter_sequences` | `no-offline-scan` green with zero allow-list for runtime code |
| 7 | Verification report | §6 of task delta |

**Rollback**

- Before step 6: roll the server back to the tag (migrations are reversible; numbering tables are
  additive; legacy counter series untouched until step 6). Old tills keep working on 2.5.x.
- After step 6: restore from the step-0 dump is the only full rollback; partial rollback = re-deploy
  3.0.0 (doors on) and lower the minimum version. Documented in `RELEASING.md`.

## 5. Upgrade of an existing install (UPG)

On first start of 3.0.0 the shell (Rust) opens the old SQLite file **read-only** — this is the only code
that still knows the old schema, and it lives in `upgrade/` and is deleted in 3.0.1.

1. Read queued items (`offline_durable_queue`, `sync_queue`), local held bills, purchase drafts.
2. Send each queued item to its **legacy push door with its original idempotency key** (so already-received
   items replay, not duplicate); held bills → `/api/held-bills`; purchase drafts → `/api/drafts`.
3. Show the report (sent / already on server / failed with reason).
4. Any failure → app stays blocked on the report screen with "Export for support" (writes a file the
   owner hands to support) and "Retry"; nothing is deleted.
5. All clean → overwrite-and-delete the DB files and WebView business keys (`lamsuite_tbl_*`, watermarks,
   vault fallbacks), keep `lamsuite_pref_*` and the secure-storage token; record `upgrade_completed_at`
   on the server for the counter.

## 6. Build prompt

`docs/ONLINE_FIRST_SYNC_SPECIFICATION.md` is replaced by `docs/ONLINE_ONLY_BUILD_PROMPT.md`: architecture
above, the three constitution sections, the API contract rules, the performance budgets, and the
forbidden list the CI scan enforces.
