# Spec Delta — Incremental (delta) sync and two-way change propagation

**CR:** 2026-11-28 · **Baseline:** v2.3.2 · **Status:** DRAFT, awaiting approval
**Decisions locked 2026-11-29:** D1 one store-wide sequence · D11 SQLCipher whole-DB · D12 jittered max-seq poll + long-poll · D4 v2 beside v1 for two releases. All other defaults in §10 stand.
**Siblings:** [impact-analysis.md](impact-analysis.md) · [plan-delta.md](plan-delta.md) · [task-delta.md](task-delta.md)

---

## 1. Taxonomy and placement

| Concern | Today | Delta |
|---|---|---|
| Constitution | `P-STORE-SCOPE` only | **new `P-SYNC-DELTA`** section (10 rules + CI guards) |
| Protocol spec | `specs/modules/sync-offline-lan.md` SYNC-001…007 | amended 001/002/003/004/006; **new SYNC-101…114** in the same module |
| Central admin spec (SYN module) | does not exist | **new `specs/modules/admin-sync.md` SYN-001…005** |
| Plan | `specs/02-plan.md` §3 local schema | data-model delta + endpoint delta + encryption/version-gate policy |
| API contract | `specs/api/openapi.yaml` v1 sync | v2 pull/push/check/checksum/resync + admin health (v1 retained) |
| Traceability | SYNC-001…007 rows | every row re-statused; SYNC-101…114 and SYN-001…005 added |

**ID rules.** `SYNC-1xx` is protocol/till behaviour (continues the existing family without renumbering). `SYN-0xx` is the admin-panel surface for those requirements. No number is reused. Every requirement below names the test that proves it (task delta wave).

---

## 2. Constitution delta — `P-SYNC-DELTA`

Insert after `P-STORE-SCOPE`. These are graded invariants, not guidelines.

| Rule | Statement | CI guard |
|---|---|---|
| **R1** | Every synced entity carries a server-maintained `version` (monotonic per row) and `updated_at`; no synced entity is written without one. | `SyncEntityVersionTest` — enumerates every synced table/model from `SyncEntityRegistry`, asserts `version` column + model increment. |
| **R2** | Every create, update, archive, delete and merge of a synced entity appends exactly one `change_log` row inside the same transaction as the entity write. | `ChangeLogCoverageTest` — reflection over admin/sync writers + a forced-write test per entity; fails if a synced table is mutated without a log row. |
| **R3** | `change_log.seq` is a single, strictly increasing sequence per store. It never decreases, never repeats, survives restore, and is the only cursor authority — wall-clock time is never used to decide what a device has missed. | `ChangeSequenceMonotonicityTest` (concurrent writes, restored backup), `CursorNotClockTest`. |
| **R4** | Deletes are tombstones (`op=deleted`, row id + type + version, no payload). Tombstones are retained ≥ the configured window and compacted only when every active cursor is past them; otherwise the affected type is marked `resync_required` — never silently skipped. | `TombstoneRetentionTest`, `CompactionCursorResetTest`. |
| **R5** | Every change-log read is tenant-scoped to the authenticated counter's store (or explicit global reference type). A cursor can trigger a resync, never a cross-store read or a deleted row's payload. | `DeltaStoreIsolationTest` (two stores, every type), `TombstonePayloadScanTest`. |
| **R6** | A delta page applies atomically with its cursor: all rows and the new cursor commit together or not at all. Reads always come from the local DB, never from a network response directly. | `DeltaApplyAtomicityTest` (Rust), `ReadFromLocalTest`. |
| **R7** | Online writes are server-first and carry an `Idempotency-Key`; the same key replays the original verdict and never creates a second record. Success is reported to the operator only after the server confirms. | `IdempotencyReplayTest`, `ServerFirstWriteTest`. |
| **R8** | Offline writes are durable before UI success and are pushed in original creation order; a per-item verdict is `accepted | duplicate | rejected | conflict`, and no item is ever silently dropped. | `QueueDurabilityTest` (kill mid-write), `PushOrderingTest`, `VerdictVocabularyTest`. |
| **R9** | Documents and stock ledgers are append-only and merge without conflict; stock is the sum of ledger entries. Master conflicts are field-level with "server wins untouched fields, local keeps touched fields"; clocks never decide a winner. | `ConflictMergeFieldTest`, `StockSumInvariantTest`, `ClockNeverWinsTest`. |
| **R10** | Local data is encrypted at rest; the key is not stored beside the database. A lost key degrades to guided resync, never silent plaintext fallback. | `LocalEncryptionAtRestTest`, `KeyNotBesideDbTest`. |
| **R11** | A device refuses changes from a schema/app version it cannot understand and enters read-only mode with an update prompt; it never partially applies. | `SchemaGateTest`, `ReadOnlyModeTest`. |

---

## 3. Protocol requirements (SYNC module)

Each block: requirement, delta type, acceptance criteria. "Existing" rows are marked so reviewers see what changed.

### [SYNC-101] Server change feed (NEW)
- **Story:** As a counter, I want the server to tell me exactly what changed for my store, in order, so I never re-download the catalogue.
- **AC:**
  - **Given** a store with products, parties, batches, lookups, price lists, settings, salespeople, staff and documents,
  - **When** any row is created/updated/archived/deleted/merged by the panel, a till, an import or a background job,
  - **Then** exactly one `change_log` row is appended with `(store_id, seq, entity_type, entity_id, op, version, changed_fields|content, occurred_at, actor)` in the same transaction as the write.
  - **When** a product with history is "deleted" in the panel,
  - **Then** the change log carries `op=deleted` (tombstone) with the id and new version, and no payload.
  - **When** retention compacts rows a device has not read,
  - **Then** that entity type is flagged `resync_required` for the device instead of returning a gap.
  - **When** the database is restored from backup and `seq` would go backwards,
  - **Then** the server bumps a new `sync_epoch` and every device with the old epoch is told `resync_required`.
  - **Then** no change-log read can return another store's row (`DeltaStoreIsolationTest`).

### [SYNC-102] Cursor pull — paged, ordered, complete (REPLACES SYNC-003)
- **Story:** As a counter, I want to ask "what changed since my cursor for each type" and get only that, in pages I can trust.
- **AC:**
  - **Given** persisted per-type cursors `{products: 1042, parties: 87, batches: 2911, …}`,
  - **When** the till calls `GET /api/sync/pull?cursors=…&limit=…` with its device token,
  - **Then** the server returns, per requested type, changes with `seq > cursor` ordered by `seq`, a `next_cursor` equal to the **last row actually included**, `has_more`, and the current `epoch`.
  - **Then** the response never includes a type not requested, a store other than the token's, or the settings blob unless settings changed.
  - **When** a page is cut by the row cap or byte cap,
  - **Then** `has_more=true` and `next_cursor` is the last included `seq`; the till must not advance past a page it did not receive.
  - **When** nothing changed,
  - **Then** the response is a small envelope (`changes: {}`, same cursors, `epoch`), ≤ 2 KB, one request.
  - **Given** a change in row X committed while the page is being read,
  - **Then** X has a higher `seq` than the returned cursor and arrives on the next call — never lost, never assumed delivered.
  - **When** the client sends a cursor older than the compaction floor, a cursor from another epoch, or garbage,
  - **Then** the server answers `resync_required` for exactly the affected types and a reason code; other types continue normally.

### [SYNC-103] Resync-required and guided reload (NEW)
- **Story:** As a cashier, when my cache cannot be trusted for some data, I want it reloaded in the background without losing my local work.
- **AC:**
  - **Given** `resync_required` for `products` (compacted log, restored server, schema change),
  - **When** the till receives it,
  - **Then** it marks only those types stale, clears only those types' rows **after** the replacement snapshot is fully received and verified, and resumes billing on the new data.
  - **Then** queued offline writes, held bills, drafts and unsynced documents are never touched by a resync.
  - **When** the snapshot is interrupted,
  - **Then** the old rows remain usable and the reload resumes from its own snapshot cursor (no half-swapped catalogue).
  - **Then** a resync is paged, shows progress, and is audited in the admin panel.

### [SYNC-104] Atomic local apply and durable cursors (REPLACES SYNC-001 cursor half)
- **Story:** As a cashier, a power cut mid-sync must not leave me with half a catalogue.
- **AC:**
  - **Given** a delta page touching products, batches and parties,
  - **When** it is applied,
  - **Then** all rows **and** the per-type cursors commit in one SQLite transaction (`db_apply`); a failure applies none.
  - **When** the app is killed after commit but before UI refresh,
  - **Then** the next start reads the committed cursors and continues; no re-download and no double apply.
  - **Then** cursors are persisted per store and per entity type, carry the `epoch`, and are cleared on store switch.
  - **Then** every POS read is served from local SQLite; a network response is never read directly.
  - **Given** a local row with pending edits (queue item not yet pushed),
  - **When** a delta for the same row arrives,
  - **Then** the pending local fields are preserved (see SYNC-109), never silently overwritten.
  - **Then** the local database is encrypted at rest and the key is held in the OS credential vault (`LocalEncryptionAtRestTest`).

### [SYNC-105] Launch pipeline and triggers (REPLACES the trigger half of SYNC-001)
- **Story:** As a cashier, I want the app to open instantly on local data and sync in a sensible order without blocking me.
- **AC:**
  - **Given** a cold start with local data,
  - **When** the POS opens,
  - **Then** it renders from local within the existing instant-start budget, shows last-sync time and state, and starts the pipeline in this order: (1) device validity + counter profile/permissions/settings/policies, (2) push the waiting queue, (3) pull master deltas, (4) pull recent documents (configured window, open drafts/held bills), (5) derived data (stock summary, leased number block).
  - **Then** phases run in order but do not block each other's UI; billing is allowed once phase 1 (critical) is loaded.
  - **Given** a first-ever sync,
  - **When** phase 3 runs,
  - **Then** a progress screen shows counts/estimate, is resumable, and billing unlocks after products, batches, parties and settings are complete.
  - **When** the window regains focus after the idle threshold, the network returns, a live notice names a type, the safety interval elapses, or the user taps Sync now,
  - **Then** the relevant phases run — coalesced, jittered, never concurrently for the same type.
  - **Then** the user is only blocked when a decision needs fresh data (stale price/policy on a line, permission change, version gate).

### [SYNC-106] Online write — server-first (REPLACES the online half of SYNC-002)
- **Story:** As a cashier billing online, my bill must be the server's bill before I print it.
- **AC:**
  - **Given** an online counter saving a sale, return, payment or quick-add,
  - **When** the operator confirms,
  - **Then** the request carries a unique `Idempotency-Key` and `base_version` where applicable, and success is shown only after the server's canonical reply (number, totals, stock, version).
  - **Then** the local row is written from the server reply, not from the operator's draft.
  - **When** the same key is replayed (timeout retry, double click, reconnect),
  - **Then** the server returns the original verdict and body; no second document, no second stock movement.
  - **Then** other counters/panels learn of the change through the feed/notice within seconds when online.

### [SYNC-107] Offline durable queue (REPLACES the offline half of SYNC-002)
- **Story:** As a cashier offline, my bills must survive a crash and reach the server once, in order.
- **AC:**
  - **Given** an offline sale/return/payment/quick-add,
  - **When** saved,
  - **Then** a durable queue row (queue id, entity type/id, op, payload, `base_version`, created-at, store sequence) is committed **before** UI success, and the UI shows "waiting to sync".
  - **Then** only the operations in the offline policy are allowed; blocked ones fail early with the policy reason.
  - **When** the app restarts,
  - **Then** the queue is intact, order is preserved by durable sequence (not wall clock), and pending markers are restored.
  - **When** the network returns,
  - **Then** items are pushed in original order, one entity at a time per dependency, with their idempotency keys; later items wait for earlier decisions where a dependency exists.

### [SYNC-108] Push verdicts and Sync centre (EXTENDS SYNC-002)
- **Story:** As an operator, I want to know exactly what happened to each change I made offline.
- **AC:**
  - **Given** a pushed item,
  - **When** the server answers,
  - **Then** the verdict is exactly one of `accepted` (with server version/number), `duplicate` (with the surviving record), `rejected` (with reason + field errors), `conflict` (with server version and per-field diff).
  - **Then** rejected/conflicting items stay visible in the till **Sync centre** with reason, retry and resolve actions; they are never silently dropped.
  - **Given** a transport failure,
  - **Then** the whole in-flight batch is rescheduled (not marked failed per item) and retried with jittered backoff.
  - **Then** the server remains the authority for numbers, stock, ledgers, tax and permissions; the till applies the server's canonical values on accept.
  - **Given** a device-auth refusal,
  - **Then** the queue pauses and the existing retired-device flow applies, with no item loss.

### [SYNC-109] Conflict resolution (EXTENDS the conflict stub)
- **Story:** As an owner, when two places change the same record, I want the outcome to be predictable and visible.
- **AC:**
  - **Given** invoices, returns, payments, stock events and ledgers,
  - **Then** they are append-only and merge without conflict; stock is derived as the sum of ledger entries on both sides.
  - **Given** a master edited offline and on the panel,
  - **When** the push arrives,
  - **Then** per field: untouched on the server since `base_version` → local value wins; untouched by the local edit → server value wins; changed on both sides → the item becomes `conflict` with a side-by-side resolver, and neither value is applied until resolved.
  - **Then** no conflict is ever decided by timestamps or clocks.
  - **Given** the same barcode created offline on two counters,
  - **When** the second arrives,
  - **Then** it is detected as a duplicate and offered as a merge (re-point documents, alias the loser id) rather than creating a second product; queued documents that reference the loser id are re-pointed.
  - **Then** a server-deleted record edited offline resolves to `rejected` with "deleted on server" and a restore option; it is never resurrected silently.

### [SYNC-110] Integrity, repair and version gate (NEW)
- **Story:** As an owner, I want drift found and fixed per type, not discovered during billing.
- **AC:**
  - **Given** a completed pull,
  - **When** the lightweight check runs,
  - **Then** per entity type the till compares row count and a sorted `(id,version)` checksum (documents over the configured recent window) with the server, and on mismatch requests a targeted resync of **that type only**.
  - **Then** a corrupt local row is repaired without touching other types or pending writes.
  - **Then** a daily deep check reports mismatches to the admin panel.
  - **Given** a schema or app version the device does not support,
  - **When** a page arrives,
  - **Then** it is refused whole, the device enters read-only mode where needed, and the operator sees an update prompt — no partial apply.

### [SYNC-111] Status indicator, Sync centre and "Sync now" (EXTENDS visible status)
- **Story:** As a cashier, I want one honest signal of sync health and a place to fix problems.
- **AC:**
  - **Given** the till,
  - **Then** the indicator is one of: *Synced · HH:MM* / *Syncing · n of m* / *Offline · N waiting* / *Needs attention · N*; it is never "synced" while items are waiting or a type is stale.
  - **Then** the Sync centre lists queue items, failures with reasons, conflicts, per-type last result and cursor age, and a **Sync now** action that runs the coalesced pipeline.
  - **Then** the admin sees the same facts for each counter (SYN module).

### [SYNC-112] Efficiency budget (NEW)
- **Story:** As an owner on a metered link, sync must cost almost nothing when nothing changed.
- **AC:**
  - **Given** no server changes,
  - **When** a start/focus/safety sync runs,
  - **Then** it is one small request (≤ 2 KB) and no master rows are transferred.
  - **Then** a typical working day stays in kilobytes (measured in the performance test), responses are compressed and paged, and deltas are full-record or field-level as configured.
  - **Given** a first sync of 100,000 products,
  - **Then** it is paged (≤ 500–1,000 rows / ≤ 2 MB per page), resumable, and billing opens before it finishes once critical entities are loaded.
  - **Then** retries are jittered and backoff-capped, the server rate-limits per device, and no more than one pull per type is in flight.

### [SYNC-113] Isolation of catalogues and deletions (NEW, constitution R5)
- **AC:** two stores, every entity type, every cursor shape: no row, tombstone payload, count, checksum or settings field from another store is ever returned or cached; a forged cursor cannot read across stores.

### [SYNC-114] Local encryption at rest (NEW, constitution R10)
- **AC:** the SQLite file is encrypted (SQLCipher by default); the key lives in the OS credential vault, is per install, survives upgrade, and is backed up/recoverable by the documented procedure; a missing key triggers guided resync, not plaintext.

---

## 4. Central admin spec delta (`specs/modules/admin-sync.md`, SYN module)

### [SYN-001] Per-counter sync health (NEW)
- **AC:** for each counter the panel shows last successful pull/push (absolute + age), per-type cursor lag (seq or estimated rows), pending items, failures with reasons, open conflicts, offline periods of the last 24 h/7 d, app/schema version and encryption state; data comes from the counter's heartbeat, not a random value.

### [SYN-002] Targeted resync with audit (NEW)
- **AC:** an owner/admin can request resync of **one entity type** for **one counter** (default), or a full cache reload (admin-only, confirmation, audited); the command reaches the till via the feed/heartbeat, the till acknowledges start/finish, and the audit log records who, what, when, outcome.

### [SYN-003] Owner sync & offline policy (NEW)
- **AC:** per store the owner sets: offline grace period, days of documents kept locally, operations allowed offline (with the existing defaults as the baseline), retention/compaction window (bounded), and sees the effect in the till's policy-driven guard. Changes propagate through the normal feed (fixing today's "feature config freshness" defect).

### [SYN-004] Real diagnostics (REPLACES the random latency)
- **AC:** diagnostics report measured pull/push latency, p50/p95, error rates, rate-limit hits, feed backlog and compaction floor — no fabricated metrics; an empty window shows "no data", not a random number.

### [SYN-005] Feed operations: retention, compaction, epoch (NEW)
- **AC:** the panel shows the compaction floor per store, the oldest active cursor and whether compaction is safe; a restore-from-backup action bumps `sync_epoch` and lists the devices that will resync; no compaction can strand an active cursor.

---

## 5. Changed requirement IDs (complete list)

| ID | Change | Summary |
|---|---|---|
| SYNC-001 | **Amended** | Local-first reads remain; adds encrypted store, durable cursors, atomic apply reference (detail moves to SYNC-104). |
| SYNC-002 | **Reworked** | Offline half → SYNC-107; online half → SYNC-106; verdicts → SYNC-108. SYNC-002 remains the umbrella "queue & idempotency" statement pointing at them. |
| SYNC-003 | **Replaced** | Timestamp watermark delta → cursor pull SYNC-102; old acceptance criteria retired. |
| SYNC-004 | **Amended** | Stock events stay; delivery uses the feed/notice and per-item verdicts. |
| SYNC-005 | **Unchanged** | LAN hub; must consume the same change feed when WAN is down (noted, not re-specified). |
| SYNC-006 | **Amended** | Restore action must bump `sync_epoch` and trigger targeted resync (SYN-005). |
| SYNC-007 | **Unchanged** | Purchase charges aggregate payload; push path now returns per-item verdicts. |
| SYNC-101…114 | **New** | As above. |
| SYN-001…005 | **New** | Admin panel. |
| P-STORE-SCOPE | **Unchanged** | R1–R12 untouched; R5 of P-SYNC-DELTA extends it to the feed. |
| P-SYNC-DELTA R1–R11 | **New** | Constitution section + CI guards. |

Traceability rows to add: SYNC-101…114, SYN-001…005, P-SYNC-DELTA R1…R11. Rows to re-status: SYNC-002, SYNC-003 (rewritten tests), SYNC-006 (restore/epoch twin).

---

## 6. Data model delta (summary; full schema in plan-delta)

New server tables: `change_log` (PK `seq` BIGINT per store, `store_id`, `entity_type`, `entity_id`, `op`, `version`, `changed_fields` JSON null, `payload` JSON null, `occurred_at`, `actor_type/actor_id`, `sync_epoch`), `sync_epochs` (store_id, epoch, reason, created_by), `counter_sync_cursors` (counter_id, entity_type, seq, epoch, updated_at), `counter_sync_runs` (phase, started/finished, counts, bytes, outcome), `sync_idempotency_keys` (store_id, key, entity_type, entity_id, request_hash, response JSON, status, created_at, expires_at), `sync_entity_aliases` (store_id, entity_type, from_id, to_id, reason). Add `version` to `master_lookups`, `price_lists`, `price_list_items`, `counter_sequences`, and document tables that lack it; add `deleted_at` where tombstones map to soft deletes; indexes `(store_id, seq)`, `(store_id, entity_type, seq)`, `(store_id, updated_at)`.

New local tables: `sync_cursors(store_id, entity_type, seq, epoch, updated_at)`, `sync_versions(store_id, entity_type, entity_id, version, updated_at)`, `sync_conflicts(queue_id, entity_type, entity_id, server_version, fields_json, state, created_at)`, `sync_runs(phase, started_at, finished_at, result_json)`; `sync_queue` gains `queue_id` (UUIDv7), `store_seq`, `base_version`, `changed_fields`, `next_retry_at`, `stranded_refused`, `conflict_state`, `server_response`; `offline_durable_queue` gains its missing declaration and lifecycle columns; `kv_store` gains `store_id`, `sync_version`, `updated_ms` columns + indexes.

Removed from use (not dropped immediately): in-memory `lastWatermark`, `lamsuite_invoice_poll_watermark`, `sync_events` as a delta source.

---

## 7. API contract delta (summary; full in plan-delta)

| Endpoint | Change |
|---|---|
| `GET /api/sync/pull?cursors[type]=seq&limit=&epoch=` | **new v2**; per-type pages, `next_cursors`, `has_more`, `resync_required[]`, `epoch` |
| `POST /api/sync/push` | **new v2**; per-item verdicts, `Idempotency-Key` header per item, base versions |
| `POST /api/sync/check` | **new**; expected-change dry-run (idempotency probe / cheap "anything new?" including counts) |
| `GET /api/sync/checksums?types=&window=` | **new**; counts + `(id,version)` hashes |
| `POST /api/sync/heartbeat` | **new**; device cursor map, pending counts, app/schema version, encryption state |
| `GET /api/admin/counters/{id}/sync` | **new**; health for SYN-001 |
| `POST /api/admin/counters/{id}/resync` | **new**; targeted/full with audit (SYN-002) |
| `GET /api/admin/sync/health` | **new**; lag, backlog, compaction floor, conflicts |
| v1 `/sync/pull/deltas`, `/sync/push/*`, `/sync/events`, `/sync/diagnostics` | **retained** until the compatibility window closes; `/sync/diagnostics` stops returning random latency |

---

## 8. Non-functional targets

- Zero-change sync: ≤ 1 request, ≤ 2 KB, ≤ 300 ms p95 on a 3G-class link.
- Typical day (50 bills, 200 master edits): ≤ 50 KB total transfer.
- First sync 100k products: paged, resumable, billing within the existing instant-start budget; no page > 2 MB.
- Deltas of 1,000 changes: applied in ≤ 2 s on the reference machine; 100,000 changes: bounded memory (streamed pages), no UI freeze.
- Push retry: base 2 s, cap 60 s, jitter ±30 %; per-device rate limit; queue of 1,000 items drains in order without duplicates.
- Crash safety: kill -9 during pull or push → no half-applied page, no lost queue item, resume continues.

---

## 9. Migration and compatibility

- **Server:** additive migrations + backfill command sets `version`/`updated_at` and seeds `change_log` with one `op=snapshot` row per existing row at `seq` start (so old tills on v1 are unaffected; new tills get a coherent floor). Epoch starts at 1.
- **Till:** `kv_store` index migration + logical schema v18 (cursors, versions, conflicts, queue columns) with a data migration that assigns `queue_id`/`store_seq` to existing queue rows and maps v2.3.x pending items into the new verdict vocabulary as `pending`.
- **Compatibility window:** v2 endpoints beside v1; a counter advertises `sync_capabilities` in context/heartbeat; v1 is served until the minimum supported app version (two releases). A v1 till keeps today's behaviour (with the minimal cursor-persistence fix) and is told to update before v1 removal.
- **Rollback:** stop advertising v2, keep v2 tables (unused), till falls back to the v1 path if v2 pull returns 404/426; no destructive down-migration.

---

## 10. Open questions and assumed defaults

| # | Question | Recommended default (assumed unless overridden) |
|---|---|---|
| D1 | Cursor/feed model | **DECIDED 2026-11-29:** one store-scoped monotonic `seq` with per-type cursors over one log; not per-type logs. |
| D2 | Master deletions | **Soft-delete (tombstone) for all synced masters**, including the no-history product case; hard delete only via a compaction-safe admin action after retention. |
| D3 | Stale-data decisions at the till | Reconcile at apply time and **block only price/policy/permission hits at sale time**; never block billing for routine staleness. |
| D4 | Endpoint rollout | **DECIDED 2026-11-29:** new v2 endpoints; v1 kept for two releases behind a capability flag; no in-place breaking change. |
| D5 | Resync scope | **Targeted per entity type by default**; full cache reload admin-only, confirmed and audited. |
| D6 | Retention/compaction | **30 days** default, owner-adjustable within bounds; compaction only past the oldest active cursor, else mark resync. |
| D7 | Existing queue data | **Migrate in place** with generated ids/sequences; no drop, no re-upload. |
| D8 | Release size | **Minor 2.4.0** (backward compatible), not a major. |
| D9 | Compression | **Web-server gzip/brotli at the edge**, no application-level gzip; measure in perf tests. |
| D10 | Page caps | **500 records / 2 MB per pull page**; configurable, never unbounded. |
| D11 | Encryption library | **DECIDED 2026-11-29:** SQLCipher whole-DB (bundled per platform); key via OS vault; spike T0.1 on oldest supported Windows first. |
| D12 | Live notice transport | **DECIDED 2026-11-29:** tiny jittered max-seq poll (~8–20 s) + long-poll fallback; revisit SSE/WebSocket only if the latency budget fails. |
| D13 | Field-level deltas | Send **full record** by default; field patches for records above a size threshold (e.g. settings, large products). |
| D14 | Conflict default for masters | **Additive-vs-additive per field** exactly as CR E; never auto-resolve a both-sides field. |

The four architectural questions (D1, D11, D12, D4) are asked in the approval batch; the rest proceed on the defaults.