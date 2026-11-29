# Verification Report — Waves 0 to 6

**Change request:** incremental (delta) sync and two-way change propagation
**Date:** 2026-11-29
**Scope:** W0 spikes (T0.2, T0.3), W1 (server-side change feed), W2 (cursor pull v2), W3 (till cache schema + delta apply + orchestrator), W4 (two-way push), W5 (conflict handling) and W6 (triggers/visibility — in progress)
**Outcome:** W0.2, W0.3, W1–W5 green; W6 partly landed (notice channel, triggers, runtime, status store) with app wiring and the Sync centre still open. **T3.7 (SQLCipher at rest) deferred — binary approval + disk needed.**

---

## 1. Wave 0 — spikes

| Task | Status | Evidence |
|---|---|---|
| T0.1 SQLCipher whole-DB encryption on the oldest Windows target | **Not started** | Blocked on two things, both outside code: (a) `rusqlite` is built with `bundled` SQLite, so adding SQLCipher means a third-party binary/feature change that needs explicit owner approval with source + SHA + layout proof; (b) disk is at 98 % (≈11 GiB free) with `frontend/src-tauri/target` already 10 GiB, and an interrupted build on a full disk has previously reported false success on this machine. |
| T0.2 `db_apply` one-transaction command | **Done** | `frontend/src-tauri/src/main.rs`: `db_apply(store_id, writes, deletes, cursors)` applies upserts, tombstones and per-type cursors (`_sync_cursors`, key `{store_id}:{entity_type}`) in a single SQLite transaction; any failure drops the transaction before commit. Registered in `invoke_handler`. |
| T0.3 Per-store `seq` allocation under concurrent writers | **Done** | `backend/tests/Feature/Sync/SequenceAllocationTest.php` (`#[Group('spike')]`): two forked processes × 100 `BEGIN IMMEDIATE` increments on one WAL file produce a gapless 1…200. |
| Perf harness skeleton | Not built | Deferred with W7; nothing in W1 depends on it. |

### Rust evidence

```
cargo test → test result: ok. 14 passed; 0 failed
  db_apply_tests::applies_rows_deletes_and_cursors_in_one_call ... ok
  db_apply_tests::rolls_back_every_write_when_a_later_op_fails .... ok
  db_apply_tests::a_write_without_a_table_or_id_is_rejected ....... ok
```

The rollback test writes two rows, deletes one, then hits a cursor validation failure; after dropping the transaction the store holds **zero** rows and zero cursors. The cursor key is store-scoped, so a till restored from another store's backup cannot inherit its cursor.

### Spike evidence

```
./vendor/bin/phpunit --group spike → OK (1 test, 4 assertions)
```

---

## 2. Wave 1 — server change feed

### 2.1 What landed

- **Schema** (`backend/database/migrations/2026_11_29_100000_create_sync_change_feed_tables.php`, `..._100100_add_version_to_synced_masters.php`): `store_sync_states` (one row per store: `last_seq`, `epoch`, `compacted_through_seq`), `change_log` (unique `store_id + seq`; `entity_type`, `entity_id`, `op`, `version`, `changed_fields`, `payload`, `occurred_at`, `actor_*`, `sync_epoch`), `sync_epochs`, `sync_entity_aliases`, and `version` on `master_lookups`, `price_lists`, `price_list_items`, `counter_sequences`.
- **Registry** (`backend/app/Services/Sync/SyncEntityRegistry.php`): seven synced types — product, product_batch, party, salesperson, lookup, price_list, price_list_item.
- **Writer** (`ChangeFeedWriter`): allocates `seq` by creating the store row with `INSERT OR IGNORE` then `increment('last_seq')` under the row lock; appends inside `DB::transaction`, so the feed row commits or disappears with the entity write. Payloads strip `pin`, `pin_hash`, `password`, `remember_token`; tombstones carry no payload; merges write `op=merged` with `merged_into` and an alias row.
- **Trait** (`EmitsSyncChange`, applied to all seven models): one row per create/update/archive/delete/merge, version incremented once per write (controller- or model-set versions do not double-bump), no-op saves append nothing, archive detected from `is_active → false`.
- **Bulk paths that bypass model events now feed the log too** — this was the main W1 defect found by tests:
  - `DELETE /api/admin/products/{id}` deletes each batch as a model, so every batch leaves a tombstone (was one `UPDATE/DELETE` query, silent).
  - `POST /api/admin/price-lists/{id}/assign` and `DELETE /api/admin/price-lists/{id}` log every customer whose `price_list_id` changed, with the version bump, inside one transaction.
  - `PUT /api/admin/price-lists/{id}/items` deletes removed items individually, so stale rates tombstone instead of vanishing.
  - Product merge already re-points batches and records `merged` + alias (from the earlier W1 pass).
- **Backfill** (`sync:backfill-feed {--store=} {--dry-run} {--chunk=500}`): writes one `op=snapshot` per existing row without touching `updated_at`; idempotent, skips types whose snapshot already exists, backfills missing versions to 1.

### 2.2 Test results

| Suite | Result |
|---|---|
| New sync tests (`tests/Feature/Sync`, `DeltaStoreIsolationTest`, `TombstonePayloadScanTest`) | **OK — 27 tests, 155 assertions** |
| Sequence spike | **OK — 1 test, 4 assertions** |
| Full backend suite | **OK — 1350 tests, 11,678 assertions (29 s)** |
| Rust crate | **OK — 14 tests** |
| Dev DB migrations | Applied cleanly (only the two new additive migrations were pending) |
| `php artisan sync:backfill-feed --dry-run` (dev DB) | `Would write 3457 snapshot change(s).` |

New tests: `EntityRegistryTest`, `ChangeFeedCoverageTest` (11 cases incl. the four bulk paths), `ChangeFeedSafetyTest` (gaplessness, per-store numbering, archive, batch tombstone, store-less lookup excluded), `MergeFeedTest`, `BackfillFeedTest`, `DeltaStoreIsolationTest`, `TombstonePayloadScanTest`. Names differ slightly from the spec-delta suggestions (`ChangeLogCoverageTest`, `ChangeSequenceMonotonicityTest`) because coverage and sequence live in separate fixtures; intent is unchanged.

Requirement coverage from P-SYNC-DELTA: **R1, R2, R3** fully; **R4** tombstones only (retention/compaction pending W4); **R5** isolation and payload scan; **R6** atomic apply side only (till cursor read path is W2/W3).

### 2.3 Not tested / open

- No MySQL run: every test used SQLite `:memory:`; `busy_timeout` was set for the file-backed dev DB only.
- No live till round-trip: no v2 endpoints exist yet (W2), so no application was exercised end-to-end; `db_apply` is proven only by Rust unit tests.
- No desktop/UI run for this wave (no UI surface changed).
- Backfill has **not** been executed for real — dry run only. Running it twice is safe by design but unproven against a live sync consumer.
- SQLCipher (T0.1) and Windows 7 target untested.
- Feed retention/compaction, `resync_required`, long-poll and admin SYN endpoints are later waves.

---

## 3. Wave 2 — cursor pull v2

### 3.1 What landed

- `GET /api/sync/pull` ([SyncPullController.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Http/Controllers/Api/SyncPullController.php)): per-type cursors, optional `types[]`, `limit` (default and max 500), 2 MiB byte cap, `has_more`, `next_cursor` = last **delivered** seq, `epoch`, `resync_required`, `server_time`.
- `GET /api/sync/checksums`: per type `count` + sha256 over sorted `(id,version)` pairs, `days` window default 30, store-scoped; shared lookups ride with the store's own.
- Route placement: inside the existing `counter.auth` + `counter.profile` group beside v1. Both routes were added to `CounterActionRegistry::UNGATED` — reading your own feed grants nothing, same reasoning as v1.
- Resync reasons implemented exactly as the contract names them: `cursor_below_compaction`, `epoch_mismatch`, `unknown_type`, `schema_change`. A cursor **ahead** of the server's `last_seq` is refused as `epoch_mismatch` (it can only come from another lineage); an empty page would otherwise silently skip everything before it.
- Compression left to the edge: the app never sets `Content-Encoding`.

### 3.2 Test results

| Suite | Result |
|---|---|
| W2 tests (`CursorPullTest`, `CursorPagingTest`, `CursorConcurrentWriteTest`, `ResyncRequiredTest`, `ZeroChangePullTest`, `ChecksumTest`, `SyncCompressionTest`) | **OK — 19 tests, 102 assertions** |
| Full backend suite (includes v1 pull/notice tests, T2.8) | **OK — 1369 tests, 11,780 assertions** |

Highlights: 1,001 changes arrive in exactly 3 pages (500/500/1) with none lost or repeated; the byte cap ends a page early on 60 × 40 KB rows; re-reading the same cursor returns an identical page; a zero-change pull for three types stays under 2 KB and runs exactly one `change_log` query per type; checksums change on a version bump but not on an unchanged re-read, and respect the day window; an unknown type, epoch mismatch, compacted cursor and unknown schema each produce only the exact reason and only for the affected/requested types.

### 3.3 Live evidence (dev stack)

Server on `:8145`, a temporary counter removed afterwards; token never printed:

- No token → **401**; bad token → **401**.
- Real device token: `GET /api/sync/pull?types[]=product&epoch=1&limit=5` → **200**, envelope keys `changes/epoch/resync_required/server_time`.
- Created a probe product, pulled → `op=created` with its payload; deleted it, pulled from `next_cursor` → `op=deleted`, **payload null**, version 2.
- `GET /api/sync/checksums?types[]=product` → **200**, count 48, 64-char hash.
- v1 `GET /api/sync/pull/deltas` → **200** beside v2.

### 3.4 Not tested / open

- No till client calls v2 yet — the TypeScript orchestrator, `syncCursorStore` and `deltaApply` are W3; only curl exercised the wire.
- `schema_version` is an optional query parameter; no client sends it until W3, and the value will be bumped when the till cache schema changes.
- Epoch rotation (restore) and compaction jobs are honored but not yet produced; until W7 the values stay at 1 / 0.
- No MySQL run; the paging test's 1,001 rows are in-memory SQLite.
- 100k-product perf baseline (T0.4) still not recorded.

---

## 4. Wave 3 — till cache schema, delta apply, orchestrator

### 4.1 What landed

- **Migration 18** ([sqliteStorage.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/db/sqliteStorage.ts)): `kv_store` gains `store_id`, `sync_version`, `updated_ms` (plus indexes on store and version); new tables `sync_cursors` (PK `store_id + entity_type`), `sync_versions` (PK `store_id + entity_type + entity_id`), `sync_conflicts`, `sync_runs`; `sync_queue` gains `queue_id`, `store_seq`, `base_version`, `changed_fields`, `next_retry_at`, `stranded_refused`, `conflict_state`, `server_response`; new `offline_durable_queue`. Existing rows are backfilled in the same migration — `queue_id` as random v4-shaped UUID text, `store_seq` via `ROW_NUMBER() OVER (PARTITION BY store_id ORDER BY created_at, id)`, `updated_at` for every KV row. `db_version`/`db_migrate` report 18; `migrate_kv_store` in Rust is PRAGMA-guarded so re-running it on an already-migrated DB is a no-op.
- **Rust** ([main.rs](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src-tauri/src/main.rs)): `db_apply` command registered beside `db_insert_batch`; `apply_sync_batch` upserts KV rows (recording the server version), applies tombstone deletes, and writes per-type cursors to `_sync_cursors` under key `{store_id}:{type}` — all in one transaction. Cursor key is store-scoped, so a restored backup cannot inherit another store's cursor.
- **Cursor store** ([syncCursorStore.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/syncCursorStore.ts)): get/all/set/clear/clearType against `sync_cursors`, keyed `${storeId}:${type}`.
- **Delta apply** ([deltaApply.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/deltaApply.ts)): maps each synced type to its local tables (party fans out to customers/suppliers/doctors/patients; tombstone deletes hit all four), converts a page into **one** `db:apply` invoke, and skips rows with pending local writes via `buildPendingWriteGuard()` (built from `sync_queue` items whose status is not `synced`). Returns `{written, deleted, cursors, has_more}`.
- **Pull loop** ([deltaPullService.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/deltaPullService.ts)): `pullAndApply` reads all cursors, calls `GET /api/sync/pull` until `has_more` is false, and on `resync_required` clears only the affected type's cursor (targeted resync) so the next pass re-reads that type from zero.
- **Orchestrator** ([syncOrchestrator.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/syncOrchestrator.ts)): phase order `critical → push → masters → documents → derived`, single-flight with coalescing (a trigger during a run queues exactly one follow-up), `billingReady()` resolves once `critical` completes, and per-run failures are collected rather than thrown.
- **Mock bridge**: `db:apply` mock validates the whole batch before writing and persists writes/deletes/cursors, so the TS layer is testable without Tauri.

### 4.2 Test results

| Suite | Result |
|---|---|
| Migration 18 (`sqliteStorage.v18.test.ts`; existing `sqliteStorage.test.ts` still 15/15) | **OK — 6 tests** |
| New sync modules (`syncCursorStore`, `deltaApply`, `deltaPullService`, `pendingWriteGuard`, `syncOrchestrator`) | **OK — 18 tests** |
| Frontend sweep `src/lib/sync src/lib/db src/lib/masters` | **OK — 35 files, 191 tests** |
| Backend sync suite (`tests/Feature/Sync`) | **OK — 43 tests, 242 assertions** |
| Rust crate | **OK — 15 tests** (incl. `db_apply` upsert/tombstone/cursor, rollback, rejection, migrate idempotence) |

Highlights: a page of mixed writes and tombstones lands in a single `db:apply`; a failing row aborts the whole page in SQLite (nothing half-applied); a pending local write wins over the incoming row; `pullAndApply` pages to completion and keeps the last delivered cursor; a `resync_required` clears only that type and leaves the others intact; a second orchestrator trigger during a run does not start a second pass; `migrate_kv_store` run twice leaves the schema and row counts unchanged.

The earlier "9 files failed / 53 tests failed" sweep was a wrong-directory artifact — it ran the repo-root vitest (4.1.12, no frontend config). Re-run from `frontend/`, the same sweep is 191/191.

### 4.3 Not tested / open

- **T3.7 SQLCipher: not started.** `kv_store` on disk is still plaintext. Needs (a) explicit owner approval to swap the `rusqlite` `bundled` SQLite for the SQLCipher build (source + SHA + layout proof), and (b) ≈3–5 GiB free during the spike build; disk is at 98 %.
- `sync_runs` is created but nothing writes to it yet — run logging belongs with the long-poll scheduler (W5).
- `sync_conflicts` is created but unused; the verdict/conflict flow is W4.
- No live till run: the orchestrator is not yet called from app boot, so no real client has spoken v2; the modules are proven by mocks and `db_apply` by Rust unit tests.
- No Windows 7 target run; no MySQL run (unchanged from W1/W2).
- Perf baseline (T0.4) still not recorded; migration 18 on a large production KV store has been tested only on fixtures.

---

## 5. Wave 4 — two-way push

### 5.1 What landed

- **Idempotency ledger** ([IdempotencyLedger.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Services/Sync/IdempotencyLedger.php), migration `2026_11_29_100200`): `sync_idempotency_keys` keyed `(store_id, key)` with a canonical sha256 of the request. Same key + same body replays the stored response byte-for-byte; same key + different body is **409 IDEMPOTENCY_KEY_REUSED**; a key that is still filing is **409 IDEMPOTENCY_IN_PROGRESS**. A fault before a verdict deletes the reservation so the retry can file.
- **Master three-way merge** ([MasterMergeService.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Services/Sync/MasterMergeService.php)): reads the server's own changes from `change_log` (`version > base_version`, `changed_fields`). Fields only the till touched take the till's value; fields only the server touched keep the server's; a field both changed to different values is a **conflict** with a local/server diff, and nothing is written. The server hands out the version — a stale client version cannot rewind it.
- **`POST /api/sync/push` v2** ([SyncPushV2Controller.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Http/Controllers/Api/SyncPushV2Controller.php)): one item per request, `X-Idempotency-Key` required, returns exactly one of `accepted | duplicate | rejected | conflict` plus `server_version`, `merged_fields`, `renumbered` or `diff`. Duplicate detection covers invoice (external id / number), purchase, payment, stock events, and any master that already exists on a `create`.
- **Shared ingest**: the v1 batch switch was extracted to `SyncController::applySyncedItem()`; v1 and v2 file the same types through the same code. Renumberings are consumable (`takeRenumberings()`).
- **Payment dedupe**: `customer_payments.idempotency_key` (unique per store) is checked before creating, so a re-delivered receipt (new request key, same payment) settles once. Stock-ledger idempotency now also matches on `store_id`.
- **Client queue v2** ([queueV2.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/queueV2.ts), [queueV2Drain.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/queueV2Drain.ts), [pushV2Client.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/pushV2Client.ts)): stable `queue_id`/`store_seq` per write, `base_version` + `changed_fields` for masters, drain in store order, and a barrier: once a master is refused, the documents behind it wait for a person instead of being skipped. Verdicts file as synced / duplicate / rejected (`stranded_refused`) / conflict (`sync_conflicts`, no auto-retry). A transport fault writes no verdicts; a refused credential pauses. `recoverAfterRestart()` returns killed in-flight rows to pending with payload and place intact.
- **Enqueue hardening**: a retried write that arrives with a fresh local row id is matched by its payload idempotency key, so one write stays one queue row; pending order now follows `store_seq`.

### 5.2 Test results

| Suite | Result |
|---|---|
| New push tests (`IdempotencyReplayTest`, `BaseVersionConflictTest`, `PushVerdictTest`, `SyncPushV2Test`, `DuplicateDeliveryTest`) | **OK — 22 tests** |
| Full backend suite | **OK — 1,391 tests, 11,915 assertions (33 s)** |
| New till tests (`syncQueueService.v2`, `queueV2Drain`, `queueAuthRefusal`, `queueDurability`, `serverFirstWrite`) | **OK — 15 tests** |
| Frontend sweep `src/lib/sync src/lib/db src/lib/masters` | **OK — 40 files, 206 tests** |
| Full frontend suite | **1,386/1,388 pass** — the two failures are `autoUpdateService` (fails alone, untouched by W4; date-dependent) and one DOM flake that passed on re-run |
| Rust crate | **OK — 15 tests** |

### 5.3 Live evidence (dev stack, temporary store #14 torn down)

Server on `:8145`; token written to a 0600 temp file and never printed; every probe row deleted afterwards.

- `POST /api/sync/push` product create, key `w4-key-1` → `accepted`, `server_version 1`.
- Same key, same body → **byte-identical response**; one product row.
- Same key, different name → **409 IDEMPOTENCY_KEY_REUSED**.
- New key, same create → `duplicate`, `duplicate_of.id` 1903; still one row.
- Server edit (sel_rate 50 → version 2), then till push `base_version 1` changing only `name` → `accepted`, `merged_fields ["name"]`, `server_version 3`; DB: name `W4 Renamed`, sel_rate **50**, version 3.
- Same base, till changes `sel_rate 30` → `conflict`, diff `{local:30, server:50}`; DB unchanged.
- v1 `POST /api/sync/push/batch` → 200, processed 1, beside v2.
- Teardown: products 0, stores 0, devices 0 for the probe store; temp files removed.

### 5.4 Not tested / open

- **The v2 drainer is not yet wired into app boot.** `syncQueueService.processQueue` still flushes through the v1 batch door; `QueueV2Drainer` is complete and tested but the orchestrator's `push` phase will call it in W6. Until then the running app uses v1 push.
- No conflict resolver UI (W5); a conflict currently lands in `sync_conflicts` + `conflict_state=open` and waits.
- A 409 from the v2 door is treated as a transport-style stop (no verdict) rather than retried in place; the queue does not yet rotate its key on 409 (client keys are per queue row, so this should not occur outside a bug).
- Deleted-on-server masters are still accepted (W5.3); stock/append-only documents have no special conflict rule yet (W5.4).
- No MySQL run (all tests SQLite); no Windows target; SQLCipher still pending; T0.4 baseline still unrecorded.

---

## 6. Wave 5 — conflicts

### 6.1 What landed

- **Per-field merge and conflict** ([MasterMergeService.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Services/Sync/MasterMergeService.php)): a field both sides changed to different values writes nothing and comes back as `conflict` with a `diff` naming each side; fields only one side touched merge. A value both sides reached independently is not a conflict. T5.1.
- **Deleted-on-server** (same file, [SyncPushV2Controller.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Http/Controllers/Api/SyncPushV2Controller.php)): an update whose row is gone (a base version was sent and nothing matches) is `rejected / deleted_on_server` with `restore_available: true` instead of silently recreating the row. A create with no base version is unaffected. T5.3.
- **Barcode clash** (controller `duplicateFor`): a product create whose barcode already belongs to another product answers `duplicate` with `duplicate_of` (id, external_id, barcode) and `merge_offer: true`; no twin row is written. T5.2 server half.
- **Stock is a ledger** (test-only): movements from two counters both land and sum; a repeated append-only invoice is a duplicate, never a conflict, even with a stale base version and clock. T5.4.
- **No clock decides** (test-only): the verdict for the same edits is identical with the till clock a day ahead or a day behind; an old clock does not block a field only the till touched. T5.6.
- **Till conflict store** ([syncConflictStore.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/syncConflictStore.ts)): `listOpen()` (conflicts and merge offers), `listRefused()` (rejections, with `restoreOffer` for deleted rows), and `resolve(queueId, choice)` with:
  - `keep_local` — re-queued against the server version the diff showed, then drained;
  - `keep_server` — item settled without re-sending;
  - `restore` — only for `deleted_on_server`; re-queued as a create with no base version;
  - `merge_into_server` — only for a barcode clash; re-points every queued payload's `product_id`/`productId` from the twin to the surviving product, removes the local twin product and its batches, and settles the product item.
- **Drainer** ([queueV2Drain.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/queueV2Drain.ts), [queueV2.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/queueV2.ts)): a duplicate carrying a merge offer is parked as `conflict_state=merge_offer` (not counted as sent), and the drain stops there — documents naming the twin wait behind it, same as behind a refused master.
- **Resolver UI** ([ConflictResolverPanel.tsx](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/components/sync/ConflictResolverPanel.tsx)): a "Changes needing a decision" card in Settings → Offline Database Sync, showing each field as the till and the server have it, with Keep till / Keep server buttons; merge offers show the surviving barcode with a merge button; refused deleted rows show a restore button. Hidden when there is nothing to decide. T5.5.

### 6.2 Test results

| Suite | Result |
|---|---|
| New backend W5 tests (`MasterBothSidesTest`, `DeletedOnServerTest`, `DuplicateBarcodeMergeTest`, `StockSumInvariantTest`, `ClockNeverWinsTest`) | **OK — 16 tests, 70 assertions** |
| All sync feature tests | **OK — 81 tests, 407 assertions** |
| Full backend suite | **OK — 1,407 tests, 12,033 assertions** |
| New till tests (`syncConflictStore` 7, `queueV2Drain` +1 barcode case, `ConflictResolverPanel` 5) | **OK** |
| Sync-focused frontend run (`src/lib/sync`, `src/components/sync`) | **OK — 26 files, 123 tests** |
| `tsc --noEmit` | **clean** |
| Full frontend suite | **1,400/1,401 pass** — the one failure is the pre-existing date-dependent `autoUpdateService` test (also failed in W4, untouched here) |

### 6.3 Not tested / open

- **No live API probe for W5.** The endpoint and auth path were probed live in W4; W5 changes are exercised by the feature suite against a real SQLite database but were not re-probed on a running server, and the resolver card was not driven in the desktop UI (component tests only).
- Merge re-pointing covers queued `sync_queue` payloads. Bills already marked synced, and `offline_durable_queue` rows not yet promoted into `sync_queue`, are not re-pointed.
- `keep_server` settles the queue item; the till's master row is corrected by the next delta pull rather than synchronously.
- Duplicate detection is barcode-only for products; parties/suppliers have no duplicate offer yet.
- Stock ledger events update the batch but not `products.current_stock` on the server path (observed while writing T5.4); unchanged by W5, recorded here.
- No MySQL run; no Windows target; SQLCipher still pending; T0.4 baseline still unrecorded.

---

## 7. Wave 6 — triggers and visibility (complete except T3.7)

### 7.1 Landed so far

- **Notice door** (`GET /api/sync/notice`, ungated beside pull/checksums; [SyncPullController.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Http/Controllers/Api/SyncPullController.php)): returns `{epoch, seq, server_time}` from one `store_sync_states` row. With `since_seq`/`epoch` it long-polls in 250 ms steps up to `wait` seconds (max 25) and answers as soon as the sequence or epoch moves. Backed by `SyncNoticeTest` (4 tests).
- **Notice channel** ([noticeChannel.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/noticeChannel.ts)): first poll sets a baseline without announcing, later polls announce once per moved seq/epoch, concurrent polls share one request, spacing is jittered ±25 % around a base interval, long-poll mode checks again 250 ms after an answer. `noticeChannel.test.ts` (6 tests).
- **Triggers** ([syncTriggers.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/syncTriggers.ts)): focus-after-idle (default 60 s hidden), online, safety interval (default 5 min) and manual Sync now; a second ask during a run rides the same run. `syncTriggers.test.ts` (5 tests).
- **Runtime composition** ([syncRuntime.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/syncRuntime.ts), [counterSyncRuntime.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/counterSyncRuntime.ts)): `SyncRuntime` builds the orchestrator with real phases — critical master pull (product, batch, price list, items, lookup) → v2 queue drain → remaining masters (party, salesperson) → optional document pull — plus `BackendPullClient` and `BackendNoticeClient` using the same device/store headers as push. A push transport fault is recorded as a push-phase failure and later phases still run. `counterSyncRuntime` mounts one runtime per open store from `App`, subscribes the queue to the status store, and re-asks on `online` and on `visibilitychange`; a 60 s safety tick asks for the interval run. `syncRuntime.test.ts` (5 tests).
- **Four-state status** ([syncStatusStore.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/syncStatusStore.ts)): `offline / syncing / waiting / stale / synced`, with per-type `lastPulledAt` and last error; "synced" is withheld while waiting, processing, offline, after a failure, or when the newest pull is older than the window. `syncStatusStore.test.ts` (8 tests).

### 7.2 Test results

| Suite | Result |
|---|---|
| Backend sync feature suite (incl. `SyncNoticeTest`) | **OK — 85 tests, 421 assertions** |
| Frontend `src/lib/sync` | **OK — 29 files, 142 tests** |
| `tsc --noEmit` | **clean** |

### 7.3 Completed in W6

- **Four-state badge** ([SyncStatusBadge.tsx](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/components/sync/SyncStatusBadge.tsx)): the Layout header now reads `syncStatusStore` instead of a private queue state. It shows Synced / Out of date / Syncing… / Waiting to send (n) / Offline (n), refuses "Synced" while waiting, after a failed run or when the newest pull is older than the window, ages itself every 30 s, and its click goes through `currentSyncRuntime().triggers.syncNow()` with the queue as fallback. `syncStatusStore` is fed by the runtime's `onRun` (failures name the phase). T6.4.
- **Sync centre page** ([SyncCentrePage.tsx](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/pages/SyncCentrePage.tsx), route `/sync`, linked from Settings → Offline Database Sync): waiting/failed/needs-decision counts, last pull age and last error, the per-type cursor table (type, cursor, epoch, last received, last result), the owed-to-server list with failure reasons, the existing conflict resolver, and a Sync now button routed through the runtime. `SyncCentrePage.test.tsx` (4 tests).
- **Settings freshness** ([companySettingsService.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/settings/companySettingsService.ts), [syncRuntime.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/syncRuntime.ts)): the runtime re-reads `/api/settings` on boot and manual runs and once per 60 s window during the masters phase, so an owner's switches reach a running till. The offline guard now honours `allow_offline_billing` and per-role `offline_permissions` from the cached document live. T6.5; closes the open "feature config freshness" defect.
- **Per-counter sync health** ([syncHealthReport.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/syncHealthReport.ts), [deviceSessionService.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/devices/deviceSessionService.ts), [DeviceSessionController.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Http/Controllers/Api/DeviceSessionController.php), [AdminCounterSyncHealthTest.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/tests/Feature/Admin/AdminCounterSyncHealthTest.php)): each heartbeat carries `sync {pull_seq, ages, pending, failures, conflicts}`; the server stores it on the device session, clamps it, and `/api/admin/counters` reports it with store lag (`store.last_seq − pull_seq`, null when never reported). The panel's Sync Centre gained a **Counter Sync Health** tab ([CounterSyncHealthTable.tsx](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/admin-panel/src/components/CounterSyncHealthTable.tsx)) showing reach, last pull/push age, lag, waiting, failed, decisions and dark-since per counter. T6.6.
- **Targeted resync with audit** ([AdminCounterSyncController.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Http/Controllers/Api/AdminCounterSyncController.php), [CounterSyncCommand.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Models/CounterSyncCommand.php), [counterResyncDelivery.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/counterResyncDelivery.ts)): `POST /api/admin/counters/{id}/resync` accepts one registry type, or `{all:true, confirm:true}` for a full reload; unknown types, an unconfirmed full reload and another store's counter are refused. The request writes a `counter_sync_commands` row and an `sync.resync_requested` audit row. The counter's next heartbeat carries `sync_commands`; the till clears only the named cursor (or all), re-pulls (or pulls everything), and acks `started`/`finished` (+outcome) on subsequent beats, which the server records with an `sync.resync_finished` audit row. One failed command never blocks the next. The panel's health tab exposes a Resync dialog (type picker + confirmed full reload). T6.7.
- **Owner sync/offline settings** ([AdminSettingController.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Http/Controllers/Api/AdminSettingController.php)): `/api/admin/settings` accepts `sync.retention_days` (7–90, refused outside the bound with `SYNC_RETENTION_OUT_OF_BOUNDS`) and `sync.offline_permissions` (role → list of operations, refused when a role's value is not a list). Both are stored under the `sync` setting key and ride the `/api/settings` document the till polls, top-level `offline_permissions` plus `sync.*`; `allow_offline_billing` continues to ride `feature_flags`. A save bumps `stores.version`. T6.8.

### 7.4 Test results after W6

| Suite | Result |
|---|---|
| Backend `tests/Feature/Sync` + `tests/Feature/Admin` | **OK — 98 tests, 502 assertions** |
| New W6 backend tests (`AdminCounterSyncHealthTest` 3, `SyncResyncAuditTest` 6, `AdminSyncSettingsTest` 4) | **OK** |
| Frontend `src/lib/sync`, `src/components/sync`, offline policy | **OK — 35 files, 170 tests** |
| New W6 till tests (badge 5, Sync centre 4, settings freshness 4, offline policy 6, health report 3, resync delivery 4, orchestrator +1) | **OK** |
| Admin panel (`SyncCenterPage` counters tab 2, `CounterSyncHealthTable` 3) | **OK** |
| `tsc --noEmit` (frontend and admin panel) | **clean** |

### 7.5 Not tested / open in W6

- **No live UI/API probe of the badge, Sync centre, health tab or resync flow.** All W6 changes are exercised by component/feature tests against a real SQLite database and mocked transports; none was driven against a running server or the desktop app in this wave.
- `syncRuntime`'s `documents` and `derived` phases are still empty (`pullDocuments` unwired); document pull remains on its separate poller.
- T3.7 (SQLCipher at rest) is still blocked on binary approval and 3–5 GiB free disk; the till database is plaintext at rest until it lands.
- No MySQL/Windows run; T0.4 baseline still unrecorded.

---

## 8. Wave 7 — repair, retention, restore, version gates, isolation

### 8.1 What landed

- **Drift detect + targeted repair** ([syncDriftService.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/syncDriftService.ts), [counterSyncRuntime.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/counterSyncRuntime.ts), [SyncChecksumService.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Services/Sync/SyncChecksumService.php)): the till digests each type (`count` + sha256 of sorted `id:version`, window 30 days), skips types with queued writes, compares against `/api/sync/checksums`, and repairs only the drifted types with a cursor reset + pull. Runs fire-and-forget on boot/manual runs, throttled to 6 h. T7.1.
- **Daily deep check + owner health** ([SyncDeepCheckCommand.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Console/Commands/SyncDeepCheckCommand.php), [AdminSyncController.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Http/Controllers/Api/AdminSyncController.php)): `sync:deep-check` records each store's checksum reference in `company_settings` (`sync_deep_check`), scheduled daily at 02:20 without overlap; `GET /api/admin/sync/health` reports `last_seq`, `epoch`, `compacted_through_seq` and the reference. It never writes or repairs rows itself. T7.2.
- **Atomic snapshot reload** ([resyncReload.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/resyncReload.ts), [counterResyncDelivery.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/counterResyncDelivery.ts)): a one-type resync now buffers every page from cursor zero and hands the whole type to the native `db:apply` in a single swap. The cursor only moves when the swap commits, so an interrupted reload leaves the old catalogue usable and the retry starts from zero. A runaway snapshot (> 200 pages) is refused rather than applied partially. Full reload still resets every cursor and re-pulls. T7.3.
- **Retention + compaction rule** ([SyncRetentionService.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Services/Sync/SyncRetentionService.php), [SyncCompactCommand.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Console/Commands/SyncCompactCommand.php)): nightly `sync:compact` (02:40) deletes feed rows older than the owner's `sync.retention_days` (7–90, default 30) down to a floor that never passes the lowest `sync_pull_seq` reported inside the window; the floor never moves backwards. Counters silent beyond the window no longer hold the feed and are counted as `resync_marked`; their next pull is answered `cursor_below_compaction`. T7.4.
- **Restore bumps the epoch** ([SyncEpochService.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Services/Sync/SyncEpochService.php), [AdminBackupController.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Http/Controllers/Api/AdminBackupController.php)): a completed restore increments every store's epoch, writes a `sync_epochs` row (`reason=restore`, actor), clears the compaction floor and returns `sync_epochs` in the response and audit row. A failed restore changes nothing. The till now sends its cursors' epoch on every pull and, on `epoch_mismatch`/`cursor_below_compaction`, drops those cursors and re-pulls from zero **inside the same run** ([deltaPullService.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/deltaPullService.ts)). T7.5.
- **Version gates** ([SyncVersionGate.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/app/Services/Sync/SyncVersionGate.php), [readOnlyMode.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/readOnlyMode.ts), [posCartService.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/billing/posCartService.ts)): pull sends `schema_version` and `X-App-Version`; an unknown schema still asks a resync. A push from a build below the owner's store-scoped `min_required_desktop_version` is refused whole with **426 `APP_VERSION_UNSUPPORTED`** before the idempotency ledger. The heartbeat answers `app {version, min_version, read_only_billing, reason}`; the till applies it and `finalizeInvoice` refuses a new bill (before numbering) while read-only, with the update message. Reading, printing and syncing stay open. T7.6.
- **Isolation re-check** ([DeltaStoreIsolationTest.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/tests/Feature/Sync/DeltaStoreIsolationTest.php)): checksums count only the caller's store, a full resync serves only the caller's rows (including an empty party page), and a tombstone stays in its own store's feed. T7.7.

### 8.2 Test results after W7

| Suite | Result |
|---|---|
| Backend `tests/Feature/Sync` + `tests/Feature/Admin` + `BackupRestoreTest` | **OK — 131 tests, 649 assertions** |
| Other heartbeat suites (`PosStoreKeyCompatibilityTest`, `LoggedInDevicesTest`, `CounterActivityListTest`) | **OK — 34 tests, 185 assertions** |
| New W7 backend tests: `DriftRepairTest` 3, `DeepCheckTest` 3, `RetentionCompactionTest` 6, `EpochRestoreTest` 4, `SchemaGateTest` 5, `DeltaStoreIsolationTest` 4 | **OK — 25 tests** |
| Frontend `src/lib/sync` | **OK — 35 files, 171 tests** (incl. new `syncDriftService` 5, `resyncReload` 4, resync delivery 5, `deltaPullService` +1, `readOnlyMode` 6) |
| Frontend `src/lib/billing` + `src/lib/devices` | **OK — 26 files, 229 tests** (incl. POS read-only refusal) |
| `tsc --noEmit` | **clean** |

### 8.3 Not tested / open in W7

- **No live UI/API probe of W7 surfaces.** The deep-check command, compaction command, restore hook, 426 refusal and read-only banner were verified by feature/unit tests against SQLite and mocks only; none was run against the dev server or the desktop app.
- The restore hook is proven with a fake backup service; a real snapshot restore on SQLite was not executed.
- Compaction relies on counters reporting `sync_pull_seq` by heartbeat; a till that pulls but never beats is invisible to the floor rule (no server-side cursor registry yet).
- The read-only gate covers new sales (`finalizeInvoice`); purchases, returns, credit/debit notes and admin-panel writes are not gated yet.
- Legacy `force_resync` remains set by the admin but read by nothing; not retired in this wave.
- No MySQL/Windows run; T3.7 still blocked; `documents`/`derived` phases still empty.

---

## 9. Wave 8 — rate limits, protocol rollback, efficiency, docs

### 9.1 What landed

- **Per-door rate limits and jittered retry** ([api.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/routes/api.php), [syncBackoff.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/syncBackoff.ts)): pull 600/min, notice 120/min, checksums 60/min, push 300/min, batch 60/min, each its own named throttle so one door cannot exhaust another. The till honors `Retry-After` (5 s default) with ±20% jitter, floor 250 ms, and retries once; the pull cap was raised to 600/min after the 100k perf run proved 120/min throttled a legitimate first sync. T8.3.
- **Protocol flag and v1 fallback** ([SyncProtocolFlagTest.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/tests/Feature/Sync/SyncProtocolFlagTest.php), [syncProtocol.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/syncProtocol.ts), [syncRuntime.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/syncRuntime.ts), [counterSessionService.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/auth/counterSessionService.ts)): `sync_protocol_v2` is a store feature flag, default **on**; `/api/counter/context` carries `capabilities.sync_protocol_v2`, and the till resolves it on every context read (claim, boot, watermark refresh). Only an explicit `false` sends a store back to the kept v1 master-delta pull; an absent or garbled value stays on v2. Verified by tests, **not** by flipping the flag on a live store. T8.4.
- **Efficiency budget** ([syncEfficiency.test.ts](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/frontend/src/lib/sync/syncEfficiency.test.ts)): a typical day (50 bills + 200 edits) stays ≤ 50 KB; an idle multi-type answer ≤ 2 KB; 1,000 rows apply in under 2 s. T8.2.
- **First-sync performance harness** ([SyncPerfPullTest.php](file:///Users/anshad/.gemini/antigravity/scratch/lamsuite-billing/backend/tests/Feature/Sync/SyncPerfPullTest.php)): skipped unless `PERF=1`; seeds 100,000 products plus feed rows and walks every page. Measured: **100,000 rows, 200 pages, 20,796.5 KB, 2.30 s**, resuming cleanly from row 50,000; every page ≤ 500 rows / ≤ 2 MB, cursors monotonic, no duplicates, ends at `last_seq`. T8.1.
- **Docs and traceability** (T8.5): `constitution.md` gains P-SYNC-DELTA R1–R11 (R10 marked open); `modules/sync-offline-lan.md` gains SYNC-101…114 and amendment notes on 001/002/003/004/005/006; new `modules/admin-sync.md` carries SYN-001…005; `modules`/`02-plan.md` (new §7), `docs/ONLINE_FIRST_SYNC_SPECIFICATION.md` (§6), `api/openapi.yaml` (pull/notice/checksums/push, counter context, admin health/resync/diagnostics; version 2.4.0) and `traceability.md` (new delta-sync block, SYNC-001/002/003/004/006 re-statused) are updated. Every ID in spec-delta §5 is present.

### 9.2 Test results after W8

| Suite | Result |
|---|---|
| Backend `tests/Feature/Sync` + `tests/Feature/Admin` | **OK — 127 tests, 681 assertions, 1 skipped** (the PERF harness, by design) |
| `SyncRateLimitTest` | **OK — 2 tests** (61st checksums request → 429 with `Retry-After`, pull door still 200) |
| `SyncProtocolFlagTest` | **OK — 2 tests** (default on; owner false reaches the context) |
| `SyncPerfPullTest` (`PERF=1`) | **OK — 100,000 rows / 200 pages / 20,796.5 KB / 2.30 s** |
| `syncEfficiency.test.ts` | **OK — 3 tests** (day ≤ 50 KB, idle ≤ 2 KB, 1,000-row apply < 2 s) |
| `syncBackoff.test.ts` | **OK — 5 tests** (Retry-After honored, ±20% jitter bounds, single retry) |
| `protocolFallback.test.ts` | **OK — 2 tests** (v1 boot calls only `pullMasterDelta`; v2 takes the cursor path) |
| Frontend `src/lib/sync` + `src/lib/billing` + `src/lib/devices` | **OK — 64 files, 410 tests** |
| `tsc --noEmit` (frontend and admin panel) | **clean** |
| Full release baseline — backend | **OK — 1,453 tests, 12,427 assertions, 1 skipped** (needs `php -d memory_limit=1G`; the default 128 MB exhausts on the suite) |
| Full release baseline — till frontend | **OK — 218 files, 1,483 tests** |
| Full release baseline — admin panel | **OK — 30 files, 132 tests** |
| Full release baseline — mcp-server | **OK — 13 files, 70 tests** |

### 9.3 Not tested / open in W8

- **No live verification of any surface across W1–W8.** No admin-panel session, no desktop-app run, no HTTP probe against the dev server and no database inspection were performed for this CR; every result above is an automated test against SQLite/mocks. This is the single biggest gap in the release evidence.
- The canary step was not executed: `sync_protocol_v2` was never flipped off on a real store and the v1 path was not observed live; only the unit fallback test covers it.
- `PERF=1` measures the dev SQLite database, not production MySQL, and was run once.
- The restore/epoch hook is proven with a fake backup service; compaction relies on heartbeat `sync_pull_seq` (no server-side cursor registry).
- T3.7 / SYNC-114 / P-SYNC-DELTA R10 (encryption at rest) remains blocked on third-party binary approval and disk headroom — not shipped in 2.4.0.
- `documents`/`derived` sync phases are still empty; document pull runs on its separate poller.
- The read-only gate covers `finalizeInvoice` only; purchases, returns and panel writes are not gated.
- Legacy `force_resync` is still written by the admin and read by nothing.
- No MySQL or Windows run.

---

## 10. Decision needed

T0.1/T3.7 requires (a) your approval to add the SQLCipher-backed `rusqlite` feature/binary and (b) roughly 3–5 GiB of temporary disk for the spike build. Wave 4 delivers idempotent, versioned two-way push without it, but **the till database is still plaintext at rest** until this lands. W5 (conflicts) does not depend on SQLCipher and can start immediately.