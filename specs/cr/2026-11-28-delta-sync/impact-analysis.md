# Impact Analysis — Incremental (delta) sync and two-way change propagation

**Change request date:** 2026-11-28
**Baseline:** `main` @ `956164a` (v2.3.2)
**Status:** DRAFT — no application code written. Awaiting owner approval.
**Siblings:** [spec-delta.md](spec-delta.md) · [plan-delta.md](plan-delta.md) · [task-delta.md](task-delta.md)

---

## 1. What the CR asks for, in one paragraph

The till stops re-reading the world. Every synced entity gets a server-maintained **version** and **updated time**, and every create/update/archive/delete appends one row to a **store-scoped, ordered change log**. A till keeps a **per-entity-type cursor** in its local database and pulls only newer changes — paged, compressed, atomically applied, resumable, and honest when the cursor is too old (`resync_required`, never a blind wipe). Writes go to the server first when online (idempotency key, base version, server-assigned number) and into a **durable, ordered queue** when offline; on reconnect the queue is pushed in order with a per-item verdict (accepted / duplicate / rejected / conflict), then deltas are pulled. Conflicts are field-level for masters and impossible-by-construction for append-only documents; the server remains the authority for numbers, stock, ledgers, tax and permissions. Counts and checksums detect drift per entity type and repair only that type. The whole thing is scoped to the counter's own store, encrypted at rest, visible in a Sync centre on the till and in a per-counter health view in the admin panel, and cheap: a start with nothing new is one small request.

---

## 2. Evidence basis

Read end-to-end or by section:

- [specs/constitution.md](../../constitution.md), [specs/02-plan.md](../../02-plan.md) (§3 local schema, §6 purchase aggregate), [specs/03-tasks.md](../../03-tasks.md), [specs/traceability.md](../../traceability.md), [specs/modules/sync-offline-lan.md](../../modules/sync-offline-lan.md), [specs/modules/master-data.md](../../modules/master-data.md), [specs/api/openapi.yaml](../../api/openapi.yaml), [docs/ONLINE_FIRST_SYNC_SPECIFICATION.md](../../../docs/ONLINE_FIRST_SYNC_SPECIFICATION.md).
- Server code: `backend/app/Http/Controllers/Api/SyncController.php` (3,872 lines; push at 187–305, `pullDeltas` 3617–3723, `streamSSE` 3728–3776, event/conflict writers 3481–3586), `AdminSyncController.php`, `AdminDeviceController.php:80–91`, `AdminMasterController.php` (product/party CRUD, delete 231–256, merge 1085–1150), `MasterSyncNotifier.php`, `AdminSettingController.php:580`, `CounterContextController.php`, `CounterSequenceService`, migrations `2026_10_01_000002`, `2026_10_01_000005`, `2026_11_17_000007`.
- Till code: `frontend/src/lib/sync/*` (`cloudDeltaSyncService.ts`, `remoteSyncManager.ts`, `syncQueueService.ts`, `invoicePullService.ts`, `masterDeltaFetch.ts`, `onlineTransactionService.ts`), `frontend/src/lib/db/sqliteStorage.ts`, `frontend/src-tauri/src/main.rs`, `frontend/src/lib/auth/offlineCapabilityGuard.ts`, `frontend/src/lib/auth/counterSessionService.ts`, `frontend/src/components/Layout.tsx`, `frontend/src/pages/PosBillingPage.tsx`.
- Admin panel: `admin-panel/src/pages/SyncCenterPage.tsx`, `CountersPage.tsx`.
- Tests that pin today's behaviour: `backend/tests/Feature/MasterChangeNoticeTest.php`, `AdminMasterCrudTest.php`, `Constitution/UnitStoreScopeTest.php`, `Constitution/ChargeHeadStoreScopeTest.php`; `frontend/src/lib/sync/*.test.ts`, `sqliteStorage.catalogPull.dom.test.ts`, `offlineCapabilityGuard` consumers.

---

## 3. Headline

**This is a re-architecture of the sync contract, not a feature patch.** The till already has the hard parts of *offline* persistence (a durable SQLite key-value store, an ordered-ish queue, a WAL for offline bills, number leasing, a status pill). What it does **not** have is a server change feed, a persisted cursor, atomic delta application, tombstones, base versions, per-item push verdicts, drift detection or local encryption. Those are precisely the CR.

| CR part | Existing today | Must be built | Verdict |
|---|---|---|---|
| A Server change feed | ~15 %: `sync_events` is an **event/notice** table written by some writers, not a complete change log; no per-entity version contract; pull is by wall-clock timestamp | versioned entities, transactional change log, tombstones, per-type cursor contract, paging/compression, resync-required | **Greenfield** |
| B Local cache | ~55 %: fast local reads and durable queue exist; cursor is **in memory**, delta apply is not atomic, DB is plaintext | persisted per-type cursor + epoch, atomic page apply, resumable, encryption, store-only rows | **Rework** |
| C Launch & triggers | ~35 %: boot from local data, 5 s queue flush, 10 s poll, online/offline events, status pill | ordered phase pipeline, focus trigger, live notice, jitter/backoff, progress first-run, history window | **Rework** |
| D Two-way propagation | ~45 %: idempotent upserts by `external_id`, renumbering, queue durability | explicit idempotency ledger, base versions, per-item verdicts, ordered push, server-first local update | **Extend** |
| E Conflicts | ~15 %: a conflict row + coarse `keep_cloud/keep_local/merge` resolver; product/party push is last-writer-wins | append-only merge rules, field-level optimistic merge, duplicate-barcode merge, logical ordering | **Mostly greenfield** |
| F Integrity | ~5 %: none; diagnostics reports a **random** latency | checksums per type, targeted repair, daily deep check, schema/app negotiation | **Greenfield** |
| G Visibility | ~40 %: till pill + admin `SyncCenterPage`; counters show last sync and unsynced count | till Sync centre (queue/failures/conflicts/results/Sync now), admin per-counter health + targeted resync, owner policy settings | **Extend** |
| H Efficiency | ~10 %: one endpoint returns everything unbounded; no gzip; no paging | zero-change check is one tiny call, KB-scale days, paged 100k first load, jittered retries | **Greenfield** |

---

## 4. Current state in detail

### 4.1 The server pull (the root cause of "it downloads everything")

`pullDeltas` ([SyncController.php:3617](../../../backend/app/Http/Controllers/Api/SyncController.php#L3617)) accepts `since_watermark` as epoch **milliseconds**, converts it to a SQL datetime, and selects `where('updated_at', '>=', $sinceDate)` for products, batches, parties, salespeople and lookups, plus the **whole settings payload on every call** ([3651–3683](../../../backend/app/Http/Controllers/Api/SyncController.php#L3651)). It returns the `watermark` as `microtime(true) * 1000` **before** the query executes ([3709](../../../backend/app/Http/Controllers/Api/SyncController.php#L3709)).

Consequences, each independently disqualifying for the CR:

1. **The client never persists the watermark.** `cloudDeltaSyncService.lastWatermark` starts at `0` on every process start ([cloudDeltaSyncService.ts:29](../../../frontend/src/lib/sync/cloudDeltaSyncService.ts#L29)) and is only assigned in memory ([189](../../../frontend/src/lib/sync/cloudDeltaSyncService.ts#L189)). Every app start is therefore a **full catalog re-download** — goal 1's exact failure.
2. **Missed updates.** The returned watermark is "now" at the start of the request; a row committed while the query runs is invisible to this response and is older than the cursor the client stores → lost until that row changes again.
3. **Clock is the authority.** Timezone/clock skew between PHP and MySQL or a server restore can move `updated_at` or the watermark, permanently skipping rows. The CR forbids clocks deciding anything.
4. **No per-entity cursor.** One timestamp serves every type. A batch storm re-reads products too; one large type cannot be paged independently.
5. **No paging, no compression, no `has_more`.** A 100,000-product first sync is one unbounded JSON response; no progress and no early billing.
6. **No tombstones.** A product with history is archived (`is_active=false`, [AdminMasterController.php:240](../../../backend/app/Http/Controllers/Api/AdminMasterController.php#L240)) so it does arrive as inactive — but a product without history is **hard-deleted with its batches** ([250–251](../../../backend/app/Http/Controllers/Api/AdminMasterController.php#L250)). A till can never learn that row is gone; it keeps selling a deleted product. Deleted batches, lookups, price-list items and salespeople have the same hole.
7. **`updated_at >=` re-sends unchanged rows** that share the boundary second, and sends the entire settings document every poll (which also masks the missing settings notice).
8. **The invoice path has a second, separate watermark.** `lamsuite_invoice_poll_watermark` lives in browser `localStorage`, defaults to seven days, and pages `/api/invoices?updated_since=…` ([remoteSyncManager.ts:382–416](../../../frontend/src/lib/sync/remoteSyncManager.ts#L382), [invoicePullService.ts:342–398](../../../frontend/src/lib/sync/invoicePullService.ts#L342)). It is best-effort, uses `updated_at` (same flaws), and is not covered by the queue's durability or the store registry.

### 4.2 The server push

`pushBatch` ([187–305](../../../backend/app/Http/Controllers/Api/SyncController.php#L187)) loops items, dispatches by `entity_type`, and answers `processed_ids` + string `errors`; `pushInvoices` has its own loop. What exists and is worth keeping:

- Idempotent document upserts keyed on `(store_id, external_id)` with in-store fallbacks; renumbering (`CNT-014`) through `renumbered[]`; server-side re-pricing (SYNC-007); stock netting on revised lines; tender settlement; conflict rows for day-close refusals.
- `idempotency_key` is injected into every queued payload ([syncQueueService.ts:306–312](../../../frontend/src/lib/sync/syncQueueService.ts#L306)) but the **server almost never reads it** — de-duplication is a side effect of `external_id` per entity type.

What is missing:

- **No idempotency ledger.** Two identical items delivered twice are de-duplicated only where the entity happens to have a unique `external_id`; generic entities fall into `recordSyncEvent` and duplicate rows.
- **No base version on master pushes.** `upsertSingleProduct` writes the payload's `version` and every field unconditionally ([1852–1877](../../../backend/app/Http/Controllers/Api/SyncController.php#L1852)); `upsertSingleParty` does the same ([1969–1989](../../../backend/app/Http/Controllers/Api/SyncController.php#L1969)). An offline stale edit overwrites a newer panel edit — the opposite of CR rule E.
- **No per-item verdict vocabulary.** "Rejected" and "conflict" and "duplicate" are all a string in `errors[]`; nothing carries the server version, the conflicting fields, or a duplicate's surviving record.
- **Order is batch order, not durable order.** The queue sorts by `created_at` + id and sends one batch; a rejected item is retried later **behind** later items, so a document can overtake a master it depends on. Transport failures are handled well (`rescheduleWholeQueue`, [623–639](../../../frontend/src/lib/sync/syncQueueService.ts#L623)); per-item dependency ordering is not.

### 4.3 Live notices are not live

`streamSSE` ([3728–3776](../../../backend/app/Http/Controllers/Api/SyncController.php#L3728)) sends a `connected` packet, dumps the **last five** `sync_events` rows, one ping, and **ends the response**. `EventSource` reconnects, and each reconnect re-sends the same five rows; the client ignores `latest_event_id` and sends no `Last-Event-ID`. There is no tail loop, no per-store fan-out on write, and no ordering by entity. `MasterSyncNotifier` ([MasterSyncNotifier.php:20](../../../backend/app/Services/Masters/MasterSyncNotifier.php#L20)) is the right seed — but it is called only from some admin writers (products, batches, parties, merges, profile saves, some purchases/cancellations) and its rows are mixed into the same table used for **conflicts** and the admin queue view.

### 4.4 Versions exist, but not as a contract

`version` columns exist on `products`, `product_batches`, `parties`, `salespeople`, `stores`, `permission_profile_templates`, and `counters.permission_profile_version`; admin edits bump many of them (e.g. [AdminMasterController.php:200, 240, 317, 352, 464, 1012](../../../backend/app/Http/Controllers/Api/AdminMasterController.php#L200), [AdminSettingController.php:580](../../../backend/app/Http/Controllers/Api/AdminSettingController.php#L580)). But:

- `master_lookups`, `price_lists`, `price_list_items`, counter sequences and documents have **no version at all**.
- The pull does not expose a uniform `(version, deleted)` contract; the till stores no version for master rows.
- `stores.version` is returned as `store_version` ([3712](../../../backend/app/Http/Controllers/Api/SyncController.php#L3712)) and **no till code reads it** (grep: zero hits in `frontend/src`). That is the known "feature config freshness" gap: the owner saves a policy, `stores.version` moves, and the till never asks about it. Settings only arrive because they are re-sent in full every pull.

### 4.5 The local store

- Physical storage is a single `kv_store(table_name, id, data JSON)` table in plain SQLite ([main.rs:22](../../../frontend/src-tauri/src/main.rs#L22)), with only `idx_kv_table` on `table_name`. Every logical "table" is rows in that one table; `MIGRATIONS` in `sqliteStorage.ts` declares relational DDL that is largely vestigial.
- **No cursor table, no epoch, no per-row sync version.** `lastWatermark` is a class field; the invoice watermark is `localStorage`.
- **Delta application is not atomic.** `cloudDeltaSyncService.applyDelta` writes products in one `insertBatch`, then batches in another, then parties one-by-one, then settings, then the watermark in memory ([103–189](../../../frontend/src/lib/sync/cloudDeltaSyncService.ts#L103)). A crash halfway leaves a half-applied catalog and no durable cursor. The Rust `db_insert_batch` *is* transactional ([main.rs:67–91](../../../frontend/src-tauri/src/main.rs#L67)) — the atomicity the CR needs is available, but a page spans several calls and the cursor.
- **No encryption at rest.** The database is opened with plain `Connection::open` ([main.rs:845](../../../frontend/src-tauri/src/main.rs#L845), [993](../../../frontend/src-tauri/src/main.rs#L993)); only the credential vault (`.lamsuite_secure_vault.dat`) is encrypted. Rule B ("local data is encrypted") is unmet.
- **Performance ceiling.** Reads use `db:findAll(table)`, which returns every row of the logical table; adding paging or drift checks at scale needs indexed columns (`store_id`, `sync_version`, `updated_ms`) on `kv_store`, not JSON scans.

### 4.6 The queue and offline policy

Good bones:

- `sync_queue` rows are durable in SQLite before UI success; offline bills also write `offline_durable_queue` first, then the local document ([onlineTransactionService.ts:663–681](../../../frontend/src/lib/sync/onlineTransactionService.ts#L663)).
- Ordering by `created_at` then id ([syncQueueService.ts:344–359](../../../frontend/src/lib/sync/syncQueueService.ts#L344)); whole-queue retry scheduling on transport failure; exponential backoff 2 s→60 s; auto-flush every 5 s; immediate flush on `online`.
- A device-auth refusal pauses the queue and diverts to the retired-workstation door; orphan requeue exists.

Gaps against the CR:

- No `base_version`, no `changed_fields`, no durable per-store sequence number, no dependency links between queue items, no `accepted/duplicate/rejected/conflict` state machine (only pending/failed/synced), no conflict payload.
- Allowed/blocked offline operations are a hard-coded default set with an optional per-role override read from settings ([offlineCapabilityGuard.ts:26–85](../../../frontend/src/lib/auth/offlineCapabilityGuard.ts#L26)); the owner cannot set a grace period or document-retention window as policy, and the guard's reason text is not driven by cached policy.
- No durable push ledger means a crash after the server accepted but before local `synced` marking relies entirely on entity-level idempotency.

### 4.7 Launch, triggers and visibility

- Boot renders from local SQLite, then fires `ensureCatalogReady` and the pollers in the background — good. But there is **no ordered pipeline** (critical profile → push → masters → documents → derived); master pull, invoice pull and queue flush are independent timers.
- Triggers: start, `online`, and two intervals (5 s queue, 10 s poll). **No window-focus trigger**, no live notice, no jitter, no manual "Sync now" beyond clicking the queue pill.
- Visibility: `Layout.tsx` shows offline/syncing/pending counts ([437–500](../../../frontend/src/components/Layout.tsx#L437)); there is no till Sync centre (failures, conflicts, last results per type), no last-sync timestamp/age, no "needs attention" state.

### 4.8 Admin visibility

- `SyncCenterPage` lists `sync_events` (queue/conflicts tabs), resolves conflicts coarsely (keep cloud / keep local / whole-entity merge) and retries; `diagnostics` returns `cloud_sync_latency_ms` as **`rand(45,120)`** ([AdminSyncController.php:148](../../../backend/app/Http/Controllers/Api/AdminSyncController.php#L148)).
- `CountersPage` already displays `last_sync_at` and `unsynced_items_count` ([CountersPage.tsx:37, 50, 589](../../../admin-panel/src/pages/CountersPage.tsx#L589)).
- `forceResync` targets the legacy **device** table ([AdminDeviceController.php:80–91](../../../backend/app/Http/Controllers/Api/AdminDeviceController.php#L80)); no client path reads `force_resync`, and there is no per-entity resync. There is no cursor lag, offline period, failure or conflict count per counter.

### 4.9 Isolation

Store scoping is genuinely strong at the API boundary: `RequestTenant::requireStoreId`, `counter.auth` on pull/push, `(store_id, external_id)` keys, `ProductQueryScopeTest`, `SyncPushStoreScopeTest`, per-store unit/charge-head deltas. The CR must preserve this **inside the change feed**: a change-log query is a new place where a missing `store_id` filter would leak another tenant's catalog and deletion ids. This gets its own constitution rule and CI test.

---

## 5. Defect register

| # | Defect | Evidence | CR rule broken |
|---|---|---|---|
| D1 | Every start re-downloads all masters (cursor not persisted) | `cloudDeltaSyncService.ts:29,189` | Goal 1, H |
| D2 | Timestamp watermark computed before the query; updates during a pull are lost | `SyncController.php:3651,3709` | A, E (clock authority) |
| D3 | No per-entity cursor; one timestamp for all types | `SyncController.php:3619–3671` | A |
| D4 | Hard deletes are invisible to tills; no tombstones | `AdminMasterController.php:250–251` | A, E |
| D5 | No paging, compression or `has_more`; 100k rows in one response | `SyncController.php:3651–3722` | A, H |
| D6 | Delta apply is not atomic and the cursor is not durable | `cloudDeltaSyncService.ts:103–189` | B |
| D7 | Local database is not encrypted | `main.rs:845,993` | B |
| D8 | Push has no idempotency ledger; duplicate-vs-rejected is a string | `SyncController.php:285–297` | D |
| D9 | Master push has no base version; stale offline edit overwrites newer server row | `SyncController.php:1852–1877,1969–1989` | D, E |
| D10 | Conflict handling is whole-entity, not field-level; many writers never create a conflict row | `AdminSyncController.php:45–106` | E |
| D11 | SSE streams the last five events then ends; re-delivers on every reconnect; no event ids | `SyncController.php:3728–3776` | C, D |
| D12 | No focus trigger; fixed 5 s/10 s intervals; no jitter | `remoteSyncManager.ts:330–349`, `syncQueueService.ts:559–573` | C, H |
| D13 | No drift detection; diagnostics latency is random | `AdminSyncController.php:148` | F |
| D14 | No per-counter cursor lag, offline periods or targeted resync | `CountersPage.tsx:37–50`; no API | G |
| D15 | Settings/salespeople/lookups/documents have no uniform version contract; `store_version` ignored by the till | `SyncController.php:3708–3722`; zero frontend reads | A, C |
| D16 | No schema/app negotiation or read-only mode | none | F |
| D17 | `sync_events` is simultaneously notice feed, conflict inbox and admin queue; cannot be compacted or ordered per entity | migration `2026_10_01_000005`; `MasterSyncNotifier` | A |
| D18 | Per-item push ordering is best-effort; later items overtake a rejected item | `syncQueueService.ts:702–721` | D |
| D19 | Two independent document watermarks (master pull and invoice poll) with different storage and TTL | `remoteSyncManager.ts:389`; `cloudDeltaSyncService.ts:29` | A, B |
| D20 | `offline_durable_queue` is written but not declared in migrations; no lifecycle/pruning | `onlineTransactionService.ts:664`; `sqliteStorage.ts` MIGRATIONS end at v17 | B |

---

## 6. What can be kept

| Asset | Why it matters |
|---|---|
| `(store_id, external_id)` upserts and in-store fallbacks | The server's entity identity already survives retries; the new idempotency ledger formalises it. |
| `renumbered[]` and counter number leasing | Server authority for numbers is already real (CNT-014); the change feed must not disturb it. |
| Server re-pricing, stock netting, tender settlement (SYNC-007) | Ingest correctness is a separate, working concern; v2 push reuses the same per-entity functions. |
| `RequestTenant` / `counter.auth` / `ProductQueryScopeTest` | Isolation is already a tested invariant; the change log inherits it. |
| Durable `kv_store` queue, WAL, backoff, retired-device path | The queue is crash-safe today; v2 adds fields and verdicts, not a second queue. |
| `MasterSyncNotifier` call sites | They become change-log write hooks; the writer coverage gap is enumerated rather than starting from zero. |
| `counterSessionService` profile-version heartbeat, `GET /api/counter/context` | The critical phase's "is this counter still valid?" already has a fast path. |
| `Layout` sync pill, `SyncCenterPage`, `CountersPage` sync columns | UI starts from a real surface, not a blank page. |
| `invoicePullService` on-demand history pulls | Becomes the "older history on demand" path instead of a second delta mechanism. |
| Admin merge (`AdminMasterController:1085+`) | Reused for the duplicate-barcode merge flow; needs an alias/re-point story for queued docs. |

---

## 7. Blast radius

### Server (Laravel)

- New: `App\Models\ChangeLog`, `App\Services\Sync\ChangeFeedWriter`, `SyncEntityRegistry`, `CursorPullService`, `SnapshotService`, `PushIngestService` (per-item verdicts), `IdempotencyLedger`, `ConflictMerger`, `ChecksumService`, `SyncEpochService`, `SyncRetentionService`, admin sync health/resync controllers.
- Changed: `SyncController` (v2 pull/push/notice beside v1), all admin writers (trait/observer writes), hard-delete paths, bulk edit, data-exchange import, settings/profile/sequence writers, `AdminSyncController`, counters API (health columns), routes, `openapi.yaml`.
- New migrations: `change_log`, `counter_sync_cursors`, `counter_sync_runs`, `sync_idempotency_keys`, `sync_entity_aliases`, `sync_epochs`, add `version` to `master_lookups`, `price_lists`, `price_list_items`, counter sequences and document tables; indexes.
- Jobs/commands: change-log retention/compaction, epoch bump on restore, checksum snapshot, daily deep check, backfill of `version`.

### Till (React + Tauri/Rust)

- New: `syncCursorStore`, `deltaApply` (atomic multi-table + cursor via one Rust command), `syncOrchestrator` (phases/triggers), `syncConflictStore`, `syncDriftService`, `SyncCentrePage`, capability/version negotiation.
- Changed: `cloudDeltaSyncService` (cursor-based), `remoteSyncManager` (notice + focus + jitter), `syncQueueService` (durable sequence, base version, verdicts), `sqliteStorage` (kv_store indexes/columns, new logical tables, migration), Rust `main.rs` (atomic apply command, SQLCipher), `offlineCapabilityGuard` (policy-driven), `Layout`, `PosBillingPage` (blocking prompts for stale price/policy), masters stores (versioned reads).
- Retired: in-memory `lastWatermark`, `lamsuite_invoice_poll_watermark`, last-five SSE client assumption, client-side `rand`-like last-sync placeholders.

### Admin panel

- `SyncCenterPage`: per-counter health, cursor lag, offline periods, failures, conflicts, targeted resync, real diagnostics.
- `CountersPage`: live sync columns (last pull age, lag per type, waiting, attention).
- Settings: new sync/offline policy block.

### Tests and docs

Every `SYNC-*` row in [traceability.md](../../traceability.md) changes status; `SYNC-003`'s test (`syncLanBackup.test.ts`) is rewritten. Existing suites that assert `since_watermark` shapes (`MasterChangeNoticeTest`, `AdminMasterCrudTest`, constitution pull tests) must keep passing on v1 and gain v2 twins. New failure-injection harness needed (kill mid-pull/mid-push, two counters offline, restore-from-backup, 100k load).

---

## 8. Isolation and security review

- **Tenant boundary in the feed.** Every `change_log` read is `where store_id = :tenant` (global reference rows, if any, are explicitly `store_id IS NULL` and only for non-store-scoped lookup types). A device token pinned by `RequestTenant` is the only source of the tenant. New CI test: `DeltaStoreIsolationTest` (two stores, every type).
- **Tombstones leak only an opaque id + type + version**; they never carry the deleted row's payload.
- **Cursor is not authority.** A forged cursor can cause a `resync_required`, never a cross-store read.
- **At-rest encryption.** The DB key must not live next to the DB. Reuse `credential_vault.rs`; define rotation and recovery (lost key = guided resync, pending queue is exported encrypted? — decision needed).
- **Compression.** gzip is per-response and unauthenticated-data-free; it is not a shared secret context. No compression oracle concern for this payload.
- **Admin resync is audited** (`audit_logs`), store-scoped, and cannot name another store's counter.
- **No credential in the change log.** The existing `PinSecrecyScanTest` rule extends to change-log payloads (no token, no PIN, no password hash).

---

## 9. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| Change-log write coverage is incomplete (raw queries, imports, bulk jobs) | High | One trait + explicit registry; a coverage test that fails when a synced table is written outside the trait; backfill command; nightly reconciliation. |
| SQLCipher migration on existing Windows installs (Win 7/8 support per ADR-0001) | Medium | Spike first; `sqlcipher_export` migration; validate bundled build on the oldest supported target; fallback decision in Q2. |
| Live notices tie up PHP workers (if SSE/SSE-like long connections) | Medium | Q3 default: tiny max-seq poll + long-poll fallback; rebuild SSE only if needed; Octane sizing if WebSocket/SSE chosen. |
| 100k first load on `kv_store` (JSON rows, no indexes) | High | Add `store_id`, `sync_version`, `updated_ms` columns + indexes; page 500–1000; progress and early billing. |
| Two counters create the same barcode offline | High | Duplicate verdict + merge/rename flow with alias mapping for queued documents; existing admin merge reused. |
| Old tills keep calling v1 | Certain | v2 beside v1 until a minimum app version; capability flag in counter context; v1 pull fixed minimally (no regressions) during the window. |
| Field-level merge surprises users | Medium | Default rule from CR E; never auto-merge a field changed on both sides; side-by-side resolver + audit; documents/stock never conflict. |
| Drift check itself is expensive | Medium | Counts + sampled/hash per type with `(id,version)` sorted hash; off-peak deep check; repair per type. |
| Clock/region differences | Low after change | Sequence + version decide; timestamps are display-only. |
| Queue growth over long offline periods | Medium | Retention/pruning rules; blocked operations fail early; disk guard and warning. |

---

## 10. Non-goals

- No change to the **LAN hub** model (SYNC-005) beyond making it consume the same change feed when the WAN is down; no new peer protocol.
- No change to pricing/tax/renumbering semantics (SYNC-007, CNT-014) except that they now travel with verdicts.
- No CRDTs, no operational transform, no conflict-free replicated stock. Stock remains the sum of append-only ledger entries.
- No cross-store catalogue, publish flow, or shared masters (P-STORE-SCOPE unchanged).
- No real-time collaborative editing of the same bill; the existing lock endpoint stays.
- No historical point-in-time snapshot service; "snapshot" means a consistent current-state reload for one entity type.

---

## 11. Decisions needed (assumed defaults)

The full list, with recommended defaults, is in [spec-delta.md §10](spec-delta.md#10-open-questions-and-assumed-defaults). The four that change architecture are asked in the batch that follows this document:

1. **Feed/cursor model** — one store-scoped sequence with a per-type cursor map (recommended) vs one log per type vs timestamp+overlap.
2. **Local encryption** — SQLCipher whole-database with the key in the OS vault (recommended) vs sensitive-field-only vs defer.
3. **Live notice transport** — jittered tiny poll + long-poll fallback (recommended) vs rebuilt SSE tail vs WebSocket broker.
4. **Rollout compatibility** — v2 beside v1 behind a per-counter capability flag for two releases (recommended) vs hard cutover at a minimum app version.

Everything else in this CR proceeds on the defaults written in the spec delta unless the owner overrides them.

---

## 12. Verdict

The CR is approved **as a re-architecture in four shippable waves**, not a single drop:

1. **Server feed** — versions, change log, tombstones, cursor pull v2, resync-required.
2. **Till cache** — durable cursors, atomic apply, indexes, encryption, boot pipeline.
3. **Two-way** — idempotency ledger, base versions, verdicts, conflicts, Sync centre.
4. **Integrity & operations** — checksums/drift, deep check, admin health/resync, owner policy, performance gates.

Each wave is test-first, keeps v1 alive until the window closes, and leaves the store-scope constitution true. The single largest engineering risk is not the protocol; it is **write coverage** (every server path that mutates a synced row must append a change row) and **the local migration to an encrypted, cursor-bearing store**. Both get dedicated tests and a rollback story before any UI work.