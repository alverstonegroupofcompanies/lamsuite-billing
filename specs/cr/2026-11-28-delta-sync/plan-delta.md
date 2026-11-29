# Plan Delta — Incremental (delta) sync and two-way change propagation

**CR:** 2026-11-28 · **Baseline:** v2.3.2 · **Target:** 2.4.0 (minor) · **Status:** DRAFT, awaiting approval
**Locked 2026-11-29:** one store-wide `seq` feed · SQLCipher whole-DB · jittered max-seq poll + long-poll · v2 beside v1 for two releases.
**Siblings:** [impact-analysis.md](impact-analysis.md) · [spec-delta.md](spec-delta.md) · [task-delta.md](task-delta.md)

---

## 1. Architecture

```mermaid
flowchart LR
  subgraph Server[Laravel API]
    W[Admin / till / import writers] -->|same transaction| CL[(change_log<br/>seq per store)]
    W -->|version bump| DB[(domain tables)]
    W -->|idempotency record| IL[(sync_idempotency_keys)]
    CL --> PULL[SyncPullController v2]
    DB --> PULL
    PULL -->|paged, per-type cursors, epoch| TILL
    PUSH[SyncPushController v2] --> IL
    PUSH --> SVC[existing per-entity ingest<br/>renumber · pricing · stock · tender]
    SVC --> DB
    SVC -->|verdict per item| TILL
    JOB[retention / compaction / checksum / epoch] --> CL
  end
  subgraph Till[Tauri desktop]
    TILL[SyncOrchestrator<br/>1 profile → 2 push → 3 masters → 4 docs → 5 derived] --> APPLY[db_apply<br/>one SQLite txn: rows + cursors]
    APPLY --> KV[(encrypted SQLite<br/>kv_store + cursor/version/conflict)]
    Q[sync_queue<br/>queue_id · store_seq · base_version] --> ORCH
    ORCH --> UI[Layout pill · Sync centre]
  end
  TILL <-->|HTTPS · device token · gzip| PULL
  ORCH <-->|HTTPS · Idempotency-Key| PUSH
  NOTICE[max-seq notice<br/>jittered poll / long-poll] -.-> ORCH
```

Principles: **one sequence per store** is the only cursor authority; **one transaction** covers a change-log append and its entity write, and one transaction covers a delta page and its cursor; **one durable queue** with verdicts; **v2 beside v1**.

---

## 2. Server data model

### 2.1 `change_log`

| Column | Type | Notes |
|---|---|---|
| `seq` | BIGINT UNSIGNED, PK (with store) | per-store monotonic; allocated by `SELECT ... FOR UPDATE` on `store_sync_state.last_seq` (InnoDB) |
| `store_id` | FK | tenant boundary; indexed with `seq` |
| `entity_type` | VARCHAR(40) | registry key: `product`, `product_batch`, `party`, `salesperson`, `lookup`, `price_list`, `price_list_item`, `settings`, `counter_profile`, `store_status`, `counter_sequence`, `invoice`, `sales_return`, `payment`, `stock_event`, `purchase`, `held_bill`, … |
| `entity_id` | VARCHAR(100) | opaque id (UUID or numeric string) |
| `op` | ENUM | `created`, `updated`, `archived`, `deleted`, `merged`, `snapshot` |
| `version` | INT UNSIGNED | entity version after the change |
| `changed_fields` | JSON NULL | field names touched; NULL for full payload |
| `payload` | JSON NULL | full record **except** tombstones (`op=deleted` → NULL) |
| `occurred_at` | TIMESTAMP(3) | display/audit only, never cursor |
| `actor_type` / `actor_id` | VARCHAR | `admin`, `counter`, `system`, `import` |
| `sync_epoch` | INT UNSIGNED | epoch at write time |

Indexes: `(store_id, seq)`, `(store_id, entity_type, seq)`, `(store_id, entity_id)`. No updates to this table, ever.

New `store_sync_state(store_id PK, last_seq, epoch, compacted_through_seq, updated_at)`; new `sync_epochs(id, store_id, epoch, reason, created_by, created_at)`.

### 2.2 Writer coverage — the critical design point

Do **not** scatter `ChangeLog::create` through 40 controllers. One of:

1. **Model trait** `EmitsSyncChange` on every synced model, hooked on `saved`/`deleted`/`restored`, computing `op` from dirty/`is_active`/`deleted_at`, allocating `seq` in the same DB transaction. Preferred.
2. **Explicit `ChangeFeedWriter`** calls for bulk paths that bypass model events (`DB::table()->update`, exchange import, stock recalcs) — kept visible on purpose.
3. **Registry** `SyncEntityRegistry` enumerates every synced type, its model/table, version column, delete strategy and payload serialiser. The coverage test enumerates this registry and fails if any writer path has no log row.

Hard-delete paths change to soft delete + tombstone (with a compaction-safe purge job). The admin merge writes `op=merged` for the loser plus `sync_entity_aliases`.

### 2.3 Backfill

Command `sync:backfill-feed`: for each synced table and store, set `version=1` where null/missing, `updated_at` where null, then append one `op=snapshot` row per entity at ascending `seq` (payload = current record). Batched, idempotent, resumable, `--dry-run` counts. Epoch starts at 1. Run once in migration window; verified by the same coverage test.

### 2.4 Idempotency ledger

`sync_idempotency_keys(store_id, key, entity_type, entity_id, request_hash, response JSON, http_status, created_at, expires_at, PK(store_id,key))`. Push handler: look up → identical `request_hash` replays stored response; different hash → `409 idempotency_reused`. TTL 30 days, pruned nightly. Documents also keep the key on their row for audit.

### 2.5 Retention and compaction

Nightly job per store: compute `floor = min(counter_sync_cursors.seq)` over active counters (and a 30-day age floor). Rows below `min(floor, age)` are archived to cold storage (optional) then deleted; `compacted_through_seq` advances. A counter presenting a cursor below `compacted_through_seq` (or `epoch` mismatch, or unknown type) gets `resync_required` for that type. Owner sets retention within 7–90 days (SYN-003).

### 2.6 Checksums

`sync:checksums` computes, per type, `count` + hash of sorted `(id,version)` (documents over a window), cached for a short TTL. The till requests them after a pull; mismatch → targeted resync of that type. Daily deep check runs the same and reports to `admin/sync/health`.

---

## 3. Local data model (SQLite, encrypted)

Logical schema v18. Physical: `kv_store(table_name, id, data)` plus new columns/indexes.

```sql
ALTER TABLE kv_store ADD COLUMN store_id TEXT;
ALTER TABLE kv_store ADD COLUMN sync_version INTEGER;
ALTER TABLE kv_store ADD COLUMN updated_ms INTEGER;
CREATE INDEX idx_kv_store ON kv_store(store_id, table_name);
CREATE INDEX idx_kv_version ON kv_store(store_id, table_name, sync_version);

CREATE TABLE sync_cursors(
  store_id TEXT, entity_type TEXT, seq INTEGER, epoch INTEGER, updated_at INTEGER,
  PRIMARY KEY(store_id, entity_type));

CREATE TABLE sync_versions(
  store_id TEXT, entity_type TEXT, entity_id TEXT, version INTEGER, updated_at INTEGER,
  PRIMARY KEY(store_id, entity_type, entity_id));

CREATE TABLE sync_conflicts(
  queue_id TEXT PRIMARY KEY, entity_type TEXT, entity_id TEXT,
  server_version INTEGER, local_fields TEXT, server_fields TEXT,
  state TEXT, created_at INTEGER);

CREATE TABLE sync_runs(
  id TEXT PRIMARY KEY, phase TEXT, started_at INTEGER, finished_at INTEGER, result TEXT);

-- queue additions
ALTER TABLE sync_queue ADD COLUMN queue_id TEXT;
ALTER TABLE sync_queue ADD COLUMN store_seq INTEGER;
ALTER TABLE sync_queue ADD COLUMN base_version INTEGER;
ALTER TABLE sync_queue ADD COLUMN changed_fields TEXT;
ALTER TABLE sync_queue ADD COLUMN next_retry_at INTEGER;
ALTER TABLE sync_queue ADD COLUMN stranded_refused INTEGER DEFAULT 0;
ALTER TABLE sync_queue ADD COLUMN conflict_state TEXT;
ALTER TABLE sync_queue ADD COLUMN server_response TEXT;

CREATE TABLE offline_durable_queue( ... );  -- declare what onlineTransactionService already writes
```

`queue_id` is UUIDv7 (time-ordered, generated in TS); `store_seq` is a monotonic counter per store from a `meta` row, assigned at enqueue. Ordering is `(store_seq)`, never wall clock.

**Rust additions** in `main.rs`:
- `db_apply(store_id, writes: Vec<(table,id,json,version)>, deletes: Vec<(table,id)>, cursors: Vec<(type,seq,epoch)>)` — one transaction; cursors commit with rows. Replaces multi-call delta apply.
- `db_apply_snapshot` — same but scoped type-replace for resync, still atomic per page and with a snapshot cursor.
- SQLCipher open path: `Connection::open_with_flags` + `PRAGMA key`; key fetched from the vault via command (never logged); `PRAGMA cipher_migrate` once for existing files.
- Index migrations idempotent on open.

**Pending-write guard:** before applying a server row, check `sync_queue` for an item on the same `(entity_type, entity_id)`; if present, merge per SYNC-109 instead of overwriting.

---

## 4. Endpoint contracts (v2)

### 4.1 `GET /api/sync/pull`
Query: `cursors[product]=1042&cursors[party]=87&epoch=1&limit=500&types[]=…` (omit `types` = all).
Response:
```json
{
  "epoch": 1,
  "changes": {
    "product": { "rows": [ { "id": "...", "op": "updated", "version": 7, "changed_fields": null, "payload": { ... } } ],
                 "next_cursor": 1042, "has_more": false }
  },
  "resync_required": [ { "type": "product_batch", "reason": "cursor_below_compaction" } ],
  "server_time": "2026-11-28T10:00:00.000Z"
}
```
Rules: only requested types; `next_cursor` = last included `seq`; `has_more` if capped; tombstones have `op=deleted` and no `payload`; `resync_required` per type with reason `cursor_below_compaction | epoch_mismatch | unknown_type | schema_change`. 401/403 from `counter.auth` unchanged. gzip at the edge.

### 4.2 `POST /api/sync/push`
Body: `{ "items": [ { "queue_id", "entity_type", "entity_id", "action", "base_version", "changed_fields", "payload", "client_ts" } ] }`, header `Idempotency-Key` per item via `X-Idempotency-Key:<queue_id>` (one item per request in v2; batching is a client optimisation for independent items).
Response per item:
```json
{ "queue_id": "...", "verdict": "accepted|duplicate|rejected|conflict",
  "entity": { "id": "...", "version": 8, "number": "C01-INV-1001", "totals": { ... } },
  "reason": "day_closed|deleted_on_server|stale_sequence|...",
  "field_errors": { "price": "..." },
  "conflict": { "server_version": 7, "server_fields": { ... }, "local_fields": [ ... ] } }
```
`duplicate` carries the surviving record (same key replayed, or `external_id` already present). Transport 5xx/timeouts are retried, not verdicts; 401/403 pauses the queue.

### 4.3 `POST /api/sync/check`
Cheap "anything new?" + idempotency probe: returns per-type `max_seq` (and optional counts), `epoch`; if the till's cursors equal, nothing else is fetched. Also `{ idempotency_key }` → verdict replay without work.

### 4.4 `GET /api/sync/checksums`
Per type count + `(id,version)` hash, documents over `window` (`days`/`from`/`to`). Small, cacheable for seconds.

### 4.5 `POST /api/sync/heartbeat`
Cursor map, pending/failed counts, app/schema version, encryption state, last error sample. Feeds SYN-001 and lets resync commands be delivered (response includes `commands: [{type, action}]`).

### 4.6 Admin
`GET /api/admin/counters/{id}/sync` (health), `POST …/resync` (`{type|all}`, audited), `GET /api/admin/sync/health` (lag per counter, backlog, compaction floor, conflict totals), `GET /api/admin/sync/events` retained. `force-resync` on the legacy device table is retired in favour of counter-scoped resync.

### 4.7 Compatibility
v1 `/sync/pull/deltas`, `/sync/push/*`, `/sync/events` stay; `/sync/diagnostics` returns measured values or `null` (never `rand`). Tills advertise `sync_capabilities` in `GET /api/counter/context`; the server serves v2 when advertised and the app version is ≥ minimum.

---

## 5. Till components

| Component | Change |
|---|---|
| `syncOrchestrator.ts` (new) | Phased pipeline; single-flight per type; triggers (start, online, focus after idle, notice, safety interval, manual); jitter/backoff; coalescing; "Sync now". |
| `syncCursorStore.ts` (new) | Read/write `sync_cursors` per store+type+epoch; cleared on store switch/resync. |
| `deltaApply.ts` (new) | Calls Rust `db_apply`; applies tombstones, versions, pending-write guard; returns per-type result. |
| `cloudDeltaSyncService.ts` | Cursor-based instead of `lastWatermark`; settings/profile/store-status handled as typed changes; no wholesale apply. |
| `remoteSyncManager.ts` | Notice channel = max-seq poll (jittered, e.g. 8–20 s) + long-poll fallback; focus trigger; keeps invoice history path on demand; SSE client retired or gated behind the transport decision. |
| `syncQueueService.ts` | `queue_id`, `store_seq`, `base_version`, `changed_fields`; strict order; dependency wait; verdict state machine; conflict storage; `Sync now` hook; keeps backoff, retired-device path, orphan requeue. |
| `syncConflictStore.ts` (new) | Persist conflicts for the Sync centre and resolver. |
| `syncDriftService.ts` (new) | Post-pull counts/checksums; targeted resync; daily deep check. |
| `offlineCapabilityGuard.ts` | Policy from cached store profile/settings; owner-configurable operations, grace period, document retention. |
| `SyncCentrePage.tsx` (new) | Queue, failures, conflicts + resolver, per-type last result/cursor age, "Sync now". |
| `Layout.tsx` | Four-state indicator from orchestrator; never shows synced while stale/waiting. |
| `sqliteStorage.ts` | v18 migration; new logical tables; queue columns; store-scoped reads; indexes. |
| `main.rs` | `db_apply`, snapshot apply, SQLCipher open/migrate, index migration. |
| `counterSessionService` | Advertise capabilities/version; surface policy changes without restart (fixes feature-config freshness). |

**Store switch:** every new table is keyed by `store_id`; switching store clears cursors/versions/conflicts for the old store (or keeps them partitioned) and forces a fresh cursor pull — never mixes two stores' rows.

---

## 6. Admin panel

- `SyncCenterPage`: per-counter cards (last pull/push age, cursor lag per type, pending, failures, conflicts, offline periods, app/schema version, encryption), targeted resync button, real diagnostics.
- `CountersPage`: live sync columns; "needs attention" badge.
- Settings → new **Sync & offline** section (grace period, document days, allowed offline ops, retention window) writing to the store profile so it rides the feed.
- Audit: every resync/epoch action recorded.

---

## 7. Version gate

`GET /api/counter/context` returns `sync: { min_app_version, protocol: 2, schema_version, capabilities }`. Pull responses carry `protocol`/`schema`. A till below minimum gets `426 upgrade_required` on v2 calls and continues on v1 until removal; a till that receives a protocol/schema it cannot parse refuses the page and enters read-only with an update prompt. Server-side, a counter that has not heartbeated for N days is shown offline in SYN-001 (not deleted).

---

## 8. Observability

Server: `sync.pull.duration`, `sync.pull.rows`, `sync.push.verdict{verdict}`, `sync.feed.backlog`, `sync.feed.compacted_through`, `sync.idempotency.replay`, `sync.resync{type,reason}`; per-store lag gauge. Till: per-phase duration, bytes, retries, conflicts, drift repairs — local `sync_runs` + optional heartbeat aggregate. Admin health reads these; no fabricated metrics.

---

## 9. Migration plan

1. **Server migrations** (additive): new tables, version columns, indexes; deploy dormant.
2. **Backfill** `sync:backfill-feed` in a maintenance window (batched, resumable, verified).
3. **v2 endpoints** behind capability flag; admin health read-only first.
4. **Till 2.4.0** ships v2 client; v1 still available; capability advertised.
5. After two releases and telemetry showing v2 adoption, remove v1 pull/push and the legacy device `force_resync`; keep v1 tables for one more release before dropping (policy TBD, not in this CR).

Till data migration: v18 adds columns/tables; existing queue rows get `queue_id` (UUIDv5 of entity+created_at), `store_seq` by `created_at,id`, `base_version` from cached version or NULL; `offline_durable_queue` declared and backfilled with lifecycle defaults. Encryption migration: on first 2.4.0 start, `sqlcipher_export` from plaintext to cipher (backup kept per SYNC-006), vault key created; failure → keep plaintext, warn, retry (never lose data).

---

## 10. Performance budgets

| Scenario | Target |
|---|---|
| Zero-change start | 1 request, ≤ 2 KB, ≤ 300 ms p95 (3G-class) |
| Typical day (50 bills + 200 edits) | ≤ 50 KB total |
| 1,000 changes | ≤ 2 s apply, no UI block |
| 100,000 first sync | paged ≤ 500 rows / 2 MB, resumable, billing after critical |
| Queue 1,000 items | ordered drain, no duplicates, memory bounded |
| Checksum of 100k products | ≤ 1 s server, ≤ 5 s client, hashed not materialised |

Load harness: seeded 100k catalog + 20k invoices; frontend perf test asserts bytes/pages; server feature test asserts page caps and cursor correctness under concurrent writes.

---

## 11. Rollout, feature flags and rollback

- Server flag `sync.protocol_v2` (per store allow-list for canary); till flag read from context capabilities.
- Rollback: turn off v2 for a store → till's orchestrator falls back to v1 pull/push (kept during window); v2 tables stay but stop growing; no data loss because queue and cursors are additive.
- Kill switches: `sync.feed.enabled` (stop writing log — only in incident), `sync.push.v2`, `sync.encryption` (never off once migrated).
- Release: **2.4.0** minor. If encryption is deferred by the owner, still minor; no breaking public API changes.

---

## 12. Phases

| Phase | Scope | Exit criteria |
|---|---|---|
| 0 | Spikes: SQLCipher on oldest Windows target; `db_apply` transaction; PHP seq allocation under concurrency | spikes green, decision recorded |
| A | Server feed: registry, trait, `change_log`, seq, tombstones, backfill, coverage test | write in any path → exactly one log row; isolation test green |
| B | Cursor pull v2: paging, caps, epoch, resync-required, checksums; v1 untouched | cursor tests + 100k harness green |
| C | Till cache: v18 schema, cursors, `db_apply`, indexes, encryption, boot pipeline | kill/resume tests green; no re-download on start |
| D | Two-way: idempotency ledger, base versions, verdicts, ordered queue, conflicts | duplicate/conflict/ordering tests green |
| E | Triggers, notice channel, status, Sync centre, Sync now | admin edit visible ≤ seconds; UI states correct |
| F | Integrity, drift, targeted resync, version gate, admin health, owner policy | repair-only-that-type test; SYN-001…005 green |
| G | Perf, canary, v1 sunset plan, docs/traceability close-out | budgets met; verification report |

Each phase is test-first; no phase ships half-done. Phases A–C are the minimum to meet goal 1; D–E meet goal 2/3; F–G make it operable.