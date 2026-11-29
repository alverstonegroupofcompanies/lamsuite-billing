# Task Delta — Incremental (delta) sync and two-way change propagation

**CR:** 2026-11-28 · **Baseline:** v2.3.2 · **Release:** 2.4.0 · **Status:** DRAFT, awaiting approval
**Rule for every task: the named test is written first and must fail for the right reason before the code change.**
**Siblings:** [impact-analysis.md](impact-analysis.md) · [spec-delta.md](spec-delta.md) · [plan-delta.md](plan-delta.md)

---

## 1. Waves

| Wave | Theme | Requirements | Ships |
|---|---|---|---|
| **W0** | Spikes and safety net | — | SQLCipher on oldest Windows; `db_apply` txn; seq allocation under concurrent writes; perf harness skeleton |
| **W1** | Server change feed | SYNC-101, 113; P-SYNC-DELTA R1–R5 | versions, registry, `change_log`, tombstones, backfill, isolation |
| **W2** | Cursor pull v2 | SYNC-102, 103; SYN-004 (data) | paged pull, epoch, resync-required, checksums endpoint |
| **W3** | Till cache | SYNC-104, 114, R6, R10 | v18 schema, cursors, atomic apply, encryption, boot pipeline (SYNC-105 partial) |
| **W4** | Two-way push | SYNC-106, 107, 108, R7, R8 | idempotency ledger, base versions, ordered queue, verdicts |
| **W5** | Conflicts | SYNC-109, R9 | field-level master merge, duplicate barcode, deleted-on-server |
| **W6** | Triggers and visibility | SYNC-105, 111; SYN-001–003 | orchestrator triggers, notice channel, status, Sync centre, admin health, owner policy |
| **W7** | Integrity and gate | SYNC-110, R11; SYN-004, 005 | drift/checksums, targeted repair, deep check, version gate, retention/epoch ops |
| **W8** | Performance, canary, close-out | SYNC-112; all | budgets, load, docs, traceability, verification report |

Waves W1–W3 are the minimum for goal 1; W4–W6 deliver goals 2–3; W7–W8 make it operable.

---

## 2. Tasks

Notation: **Test (first)** names the file that must exist and fail first. "Verify" is the evidence required to mark done.

### W0 — Spikes (timeboxed, throwaway allowed)

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T0.1 | SQLCipher bundled build + `sqlcipher_export` from an existing plaintext DB on the oldest supported Windows target | manual script + `frontend/src-tauri/tests/encryption_spike.rs` (ignored by default, run on CI matrix) | migration preserves row counts and a checksum; app opens with key; without key → clear error |
| T0.2 | `db_apply` one-transaction API | `frontend/src-tauri/tests/db_apply.rs::rolls_back_all_on_failure` | fail injection mid-write leaves zero rows and zero cursors |
| T0.3 | Per-store `seq` allocation under concurrency | `backend/tests/Feature/Sync/SequenceAllocationTest.php` (parallel transactions) | 10k concurrent appends → 10k distinct, gapless-ordered seqs |
| T0.4 | Perf harness: 100k products / 20k invoices seed | `backend/tests/Feature/Sync/SyncPerfPullTest.php` (skipped without `PERF=1`) | baseline bytes/pages recorded |

### W1 — Server change feed

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T1.1 | `SyncEntityRegistry` enumerating all synced types, version column, delete strategy | `backend/tests/Feature/Sync/EntityRegistryTest.php` | every synced table listed; no orphan table |
| T1.2 | Add `version`/`updated_at` to `master_lookups`, `price_lists`, `price_list_items`, counter sequences, documents missing it | `backend/tests/Feature/Sync/SyncEntityVersionTest.php` | R1 green; backfill `--dry-run` reports counts |
| T1.3 | `EmitsSyncChange` trait + `ChangeFeedWriter`; same-transaction append; seq allocation | `backend/tests/Feature/Sync/ChangeFeedCoverageTest.php` | panel product/party/batch/lookup/price-list/settings/profile create/update/archive → exactly one row each |
| T1.4 | Route all admin writers through the trait; convert remaining `DB::table` bulk paths | same coverage test + `BulkEditFeedTest.php`, `DataExchangeFeedTest.php` | coverage test fails for each un-migrated path |
| T1.5 | Tombstones: soft-delete product with and without history; batch/lookup/price-list/salesperson deletes | `backend/tests/Feature/Sync/TombstoneTest.php` | `op=deleted`, no payload, version bumped; till-side row removed |
| T1.6 | Merge writes `op=merged` + `sync_entity_aliases` | `backend/tests/Feature/Sync/MergeFeedTest.php` | loser alias recorded; queued doc references re-pointable |
| T1.7 | Feed isolation and tombstone payload scan | `backend/tests/Constitution/DeltaStoreIsolationTest.php`, `TombstonePayloadScanTest.php` | two stores, every type: zero cross rows; no payload on deletes |
| T1.8 | `sync:backfill-feed` command | `backend/tests/Feature/Sync/BackfillFeedTest.php` | resumable, idempotent, snapshot per row, version uniform |

### W2 — Cursor pull v2

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T2.1 | `GET /api/sync/pull` envelope, per-type cursors, `next_cursor` = last included | `backend/tests/Feature/Sync/CursorPullTest.php` | only requested types; no settings unless changed |
| T2.2 | Row and byte caps, `has_more`, no advance past an unreceived page | `backend/tests/Feature/Sync/CursorPagingTest.php` | 1,001 changes → 3 pages, none lost, none duplicated |
| T2.3 | Concurrent-write safety: write during read lands on the next call | `CursorConcurrentWriteTest.php` | change never lost, never assumed delivered |
| T2.4 | `resync_required` for compacted cursor, epoch mismatch, unknown type, schema change; other types unaffected | `backend/tests/Feature/Sync/ResyncRequiredTest.php` | reason codes exact |
| T2.5 | Zero-change pull ≤ 2 KB, one query per requested type | `backend/tests/Feature/Sync/ZeroChangePullTest.php` | body size asserted |
| T2.6 | `GET /api/sync/checksums` counts + `(id,version)` hash; documents windowed | `ChecksumTest.php` | deterministic hash; window respected |
| T2.7 | Compression at edge (gzip/brotli) | `SyncCompressionTest.php` (header contract) | content-encoding negotiated, not app-level |
| T2.8 | v1 endpoints untouched | re-run `MasterChangeNoticeTest`, `AdminMasterCrudTest` | all v1 tests green |

### W3 — Till cache

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T3.1 | Schema v18 migration (cursors, versions, conflicts, runs, queue columns, kv_store columns/indexes, `offline_durable_queue`) | `frontend/src/lib/db/sqliteStorage.v18.test.ts` | idempotent on reopen; existing queue rows get ids/sequences |
| T3.2 | `syncCursorStore` per store+type+epoch; clear on store switch | `syncCursorStore.test.ts` | store A cursors never used for store B |
| T3.3 | `db_apply` integration: rows + tombstones + versions + cursors in one txn | `frontend/src/lib/sync/deltaApply.test.ts` (mock `invoke`) + `db_apply.rs::applies_atomically` | injected failure → zero changes, cursor unchanged |
| T3.4 | Crash/resume: kill between pages and after commit | `deltaApply.resume.test.ts` | no re-download, no double apply |
| T3.5 | Boot pipeline phases and ordering, early billing | `syncOrchestrator.test.ts::phaseOrder`, `firstSyncProgress.test.ts` | phase 1 gates billing; others background |
| T3.6 | Reads always local | `readFromLocal.test.ts` | a pull response not yet applied is never read by POS |
| T3.7 | SQLCipher migration + key vault + lost-key path | `frontend/src-tauri/tests/encryption_migration.rs`, `localEncryption.test.ts` | plaintext→cipher preserves data; missing key → guided resync, not plaintext |
| T3.8 | Pending-write guard: server row vs queued local edit | `pendingWriteGuard.test.ts` | local fields preserved; no clobber |

### W4 — Two-way push

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T4.1 | `sync_idempotency_keys` ledger + replay | `backend/tests/Feature/Sync/IdempotencyReplayTest.php` | same key twice → one record, identical body; different body → 409 |
| T4.2 | Base version on master push; field-level three-way merge; conflict verdict | `backend/tests/Feature/Sync/BaseVersionConflictTest.php` | untouched-field rules exact; both-changed → conflict + diff |
| T4.3 | Per-item verdict vocabulary + reason codes | `backend/tests/Feature/Sync/PushVerdictTest.php` | accepted/duplicate/rejected/conflict only |
| T4.4 | `POST /api/sync/push` v2, `X-Idempotency-Key`, one item per request | `SyncPushV2Test.php` | v1 push still green |
| T4.5 | True duplicate delivery (same request twice, same item twice) | `DuplicateDeliveryTest.php` | one invoice, one stock movement, one payment |
| T4.6 | Queue v2: `queue_id`, `store_seq`, `base_version`, ordered drain, dependency wait | `syncQueueService.v2.test.ts` | 1,000 items in creation order; later item waits on rejected master |
| T4.7 | Offline durability: kill mid-enqueue, restart | `queueDurability.test.ts` | no lost item, no duplicate; markers restored |
| T4.8 | Transport failure reschedules whole batch; 401/403 pauses; retired-device path | `queueAuthRefusal.test.ts`, re-run retired-device tests | no partial verdicts on network error |
| T4.9 | Server-first online write: success only after reply; local from reply | `serverFirstWrite.test.ts` | timeout → no "saved" toast, retry replays idempotently |

### W5 — Conflicts

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T5.1 | Master edited on both sides, same field → conflict; different fields → auto-merge | `backend/tests/Feature/Sync/MasterBothSidesTest.php` | per-field outcome; no clock decision |
| T5.2 | Same barcode offline on two counters → duplicate + merge offer; queued docs re-pointed | `DuplicateBarcodeMergeTest.php` | one product after merge; aliases; documents intact |
| T5.3 | Deleted-on-server edited offline → rejected with restore option | `DeletedOnServerTest.php` | not resurrected silently |
| T5.4 | Stock events from both counters sum; append-only documents never conflict | `StockSumInvariantTest.php`, `AppendOnlyMergeTest.php` | ledger sum equals batch qty |
| T5.5 | Till conflict store + side-by-side resolver + retry | `syncConflictStore.test.ts`, `conflictResolver.test.tsx` | neither value applied before resolve |
| T5.6 | Clock skew never changes the winner | `ClockNeverWinsTest.php` | ±1 day skew → same result |

### W6 — Triggers and visibility

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T6.1 | Notice channel (max-seq jittered poll + long-poll fallback); no storm | `frontend/src/lib/sync/noticeChannel.test.ts` | admin edit visible ≤ seconds; N counters do not sync-storm (jitter asserted) |
| T6.2 | Focus-after-idle, safety interval, manual Sync now; coalescing/single-flight | `syncOrchestrator.triggers.test.ts` | no duplicate concurrent pull per type |
| T6.3 | Four-state indicator + per-type last result/age | `Layout.syncState.test.tsx` | never "synced" while waiting/stale |
| T6.4 | Sync centre: queue, failures, conflicts, cursor age, Sync now | `SyncCentrePage.test.tsx` | actions call the orchestrator; reasons visible |
| T6.5 | Offline policy from cached settings; owner settings propagate without restart | `offlineCapabilityGuard.policy.test.ts`, `featureConfigFreshness.test.ts` | policy change reaches guard on next pull (fixes open defect) |
| T6.6 | Admin per-counter health | `backend/tests/Feature/Admin/AdminCounterSyncHealthTest.php`, `admin-panel` component test | last pull/push age, lag, pending, failures, conflicts, offline periods |
| T6.7 | Targeted resync API + audit + delivery via heartbeat | `SyncResyncAuditTest.php`, `counterResyncDeliveryTest.ts` | one type only; audit row; ack start/finish |
| T6.8 | Owner sync/offline settings | `AdminSyncSettingsTest.php` | bounds enforced; rides the feed |

### W7 — Integrity and gate

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T7.1 | Post-pull count/checksum compare per type; targeted repair only | `frontend/src/lib/sync/syncDriftService.test.ts`, `backend/tests/Feature/Sync/DriftRepairTest.php` | corrupt one product → only products repaired; queue untouched |
| T7.2 | Daily deep check → admin health | `DeepCheckTest.php` | mismatch reported, no auto-wipe |
| T7.3 | Targeted snapshot reload, interrupted and resumed | `resyncReload.test.ts`, `db_apply_snapshot.rs` | old rows usable until swap; no half catalogue |
| T7.4 | Retention + compaction + cursor reset rule | `backend/tests/Feature/Sync/RetentionCompactionTest.php` | never compact past an active cursor; marks resync instead |
| T7.5 | Restore-from-backup → epoch bump → devices resync | `EpochRestoreTest.php` | epoch increments; old epoch → resync_required |
| T7.6 | Schema/app version gate, read-only, no partial apply | `SchemaGateTest.php`, `readOnlyMode.test.ts` | 426 + prompt; page refused whole |
| T7.7 | Isolation re-check under resync/checksum/tombstone paths | `DeltaStoreIsolationTest.php` expanded | zero cross-store data |

### W8 — Performance, canary, close-out

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T8.1 | 1,000-change apply and 100,000-change first sync within budgets | `SyncPerfPullTest.php` (`PERF=1`), `syncEfficiency.test.ts` | bytes/pages/time recorded vs plan §10 |
| T8.2 | Typical-day byte budget | `syncEfficiency.test.ts::typicalDay` | ≤ 50 KB |
| T8.3 | Rate limits + jittered retry, no storms | `SyncRateLimitTest.php` | 429 honored, jitter within bounds |
| T8.4 | Canary one store; fallback to v1 kill switch | manual + `protocolFallback.test.ts` | v1 path works when v2 disabled |
| T8.5 | Docs: constitution, sync module, admin-sync module, plan, data model, openapi, traceability | doc diff | every changed ID listed in spec-delta §5 present |
| T8.6 | Verification report | this file §4 | live UI + API + DB evidence; untested items listed |

---

## 3. Required-test coverage map (CR §Tests)

| CR test | Task |
|---|---|
| No-change start | T2.5, T8.2 |
| Admin change arrives without restart | T1.3, T6.1, T6.5 |
| App-online change reaches server + admin + second counter in seconds | T4.9, T6.1, T6.6 |
| Offline bill/return/payment/quick-add survive restart, reconnect once, in order, correct numbers/stock, no duplicates | T4.6–T4.9, T5.4 |
| Kill mid-pull / mid-push → no half-applied, correct resume | T0.2, T3.3–T3.4, T4.7 |
| Duplicate delivery → one record | T4.1, T4.5 |
| Two counters, same batch, one offline | T5.4 |
| Master edited both sides | T5.1 |
| Same barcode offline on two counters | T5.2 |
| Deleted-on-server edited offline | T5.3 |
| Cursor too old | T2.4 |
| Restore from backup | T7.5 |
| Schema change | T7.6 |
| Days-long offline | T4.7, T6.5 |
| Large first sync with early billing | T3.5, T8.1 |
| Isolation | T1.7, T7.7 |
| Drift (corrupt row and count) | T7.1 |
| Performance 1,000 / 100,000 | T8.1 |

---

## 4. Verification report template

Produced at the end of each wave and at close-out. Per memory `feedback-verify-effects`, claims need live evidence.

```markdown
# Verification — <wave> / <date> / <commit>

## Scope
Requirements: <IDs>. Tasks: <IDs>.

## Automated
- <suite> — <passed/failed> (<n> tests), command: <command>
- New tests first-failed evidence: <commit shas or log excerpt>

## Live evidence
| Check | How | Result |
|---|---|---|
| Admin edits price → till reflects ≤ N s (no restart) | step-by-step | screenshot/log |
| Till sells offline → server bill + admin + counter 2 | ids, numbers | query results |
| Kill -9 mid-pull → reopen → resumes | log | cursor before/after |
| Duplicate push | ids | one row in DB |
| Isolation | two stores | 0 cross rows |
| Drift | corrupt row | repaired only that type |
| Zero-change start | network log | 1 request, <bytes> |

## DB evidence
<queries and results: sync_cursors, change_log range, sync_queue counts, verdicts>

## Performance
<measured vs budget table>

## Not tested / known gaps
- <explicit list>

## Sign-off
Owner: ______  Date: ______
```

---

## 5. Dependencies and ordering

- W1 blocks W2 (feed → pull); W2 blocks W3 (contract → client); W4 depends on W1 version bumps and W3 queue migration; W5 depends on W4 verdicts; W6 depends on W2/W3; W7 depends on W2 checksums and W3 cursor store; W8 last.
- T0.1 (encryption spike) must conclude before W3 starts; if SQLCipher is not viable on the oldest target, the owner decision at Q2 changes W3 scope (field-level encryption path).
- T1.2 version columns and T1.3 coverage are the highest-risk tasks; they gate every later wave.

---

## 6. Definition of done (whole CR)

1. Every requirement SYNC-101…114, SYN-001…005 and P-SYNC-DELTA R1–R11 has a passing automated test named above (failure-injection included).
2. v1 tests still pass through the compatibility window.
3. Live verification (till A, till B, admin panel, server DB) recorded for each scenario in §3.
4. Performance budgets in plan §10 measured and met on the reference machine.
5. Traceability updated with all IDs, statuses and test links; constitution and module specs merged.
6. Verification report signed; untested items listed honestly.
7. No application code merged before this CR is approved.