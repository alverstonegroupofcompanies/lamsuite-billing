# Phase 2 — Offline Operation (design held for rebuild)

**Status:** Not in phase 1. Removed from the code by CR 2026-12-05
([specs/cr/2026-12-05-online-only-web-app](cr/2026-12-05-online-only-web-app/impact-analysis.md)).
**Purpose:** keep every offline requirement, rule and decision, with its ID and the reason it left
phase 1, so phase 2 can rebuild offline operation cleanly on top of the online-only system. No code is
kept "for later"; this document is the only carrier of the design.

Phase 1 baseline that phase 2 builds on:

- every write already goes through an idempotent live door (`Idempotency-Key`, `(store_id, external_id)`,
  canonical reply) — **this is the push target for a phase-2 queue**;
- numbers are allocated by the server in the committing transaction (`P-DOC-NUMBER`) — **a phase-2 offline
  document must carry a provisional id and receive its number from the server on push** (see §H);
- live notices on Reverb (`private-store.{id}`) tell clients what changed — **a phase-2 change feed adds
  ordering and durability on top**;
- credentials and PINs are server-verified only — **phase 2 must re-justify any local verifier** (§D).

The source code of the removed implementation can be read at git tag `pre-online-only`
(`a9fe690`, v2.5.8) and branch commit `b89afca`.

---

## Why offline was removed from phase 1 (applies to every section)

| # | Reason |
|---|---|
| W1 | Two writers of business data (till and server) produced numbering, stock and ledger disagreements that needed renumbering, conflict resolution and repair jobs; one writer removes the class. |
| W2 | Statutory document numbers must be continuous per store and type; counter-owned leased blocks left gaps and interleaving (CNT-014 defects D1–D4 in the 12-04 impact analysis). |
| W3 | Local credential caches meant a bcrypt hash was served by the API and checked on the device (defect D9). |
| W4 | The read model was a full local copy (105 files, ≈1,180 call sites); every server rule had to be duplicated on the till. |
| W5 | The same front end must also run in a browser (`app.DOMAIN`), where no durable local database is acceptable. |
| W6 | Operational cost: Sync centre, resyncs, epochs, compaction, drift checks, stranded pushes — each a support surface. |

Re-entry conditions for phase 2 (decide before building): an owner-approved offline policy per store, a
numbering model for offline documents that keeps P-DOC-NUMBER true (§H), an encrypted local store
(§A, SYNC-114), and a browser story (offline only in the desktop shell, or a service-worker variant).

---

## §A Local business database (SYNC-001, SYNC-104, SYNC-114, ADR 0003)

| ID | Requirement (held) |
|---|---|
| SYNC-001 | The till works without a WAN link: billing, receipts, stock checks; reads/writes against local SQLite in < 10 ms; no freeze or data loss when the link drops mid-bill. |
| SYNC-104 | A delta page and its per-type cursors commit in one local transaction (`db:apply`); cursors durable per store and type, carry the epoch, cleared on store switch; restart resumes without re-download; POS reads served only from local data; pending local edits keep their fields when a delta arrives. |
| SYNC-114 | Local file encrypted at rest (SQLCipher default), key in the OS credential vault, per install, survives upgrade, documented recovery; missing key → guided resync, never plaintext. (Never shipped: blocked on binary approval.) |
| ADR 0003 | SQLite WAL + `synchronous=NORMAL`, FTS5 over name/generic/print name/HSN/barcode for < 10 ms typeahead at 100k SKUs; no IndexedDB/localStorage tables. |

Removed implementation (for reference): Rust `rusqlite` engine with commands `db_migrate`, `db_version`,
`db_insert`, `db_insert_batch`, `db_apply`, `db_find_by_id`, `db_find_all`, `db_delete`, `db_execute`,
`db_switch_store`; per-store files `stores/{id}/store.sqlite`; TS facade `sqliteStorage` (schema v18) with a
`lamsuite_tbl_{store}_{table}` localStorage fallback in the browser build — **that fallback must not return
in phase 2** (business data in browser storage).

## §B Offline durable queue and push (SYNC-002, SYNC-007, SYNC-107, SYNC-108)

| ID | Requirement (held) |
|---|---|
| SYNC-002 | Offline transactions queued locally and pushed in batches when the link returns, with zero duplicates (idempotent insert by `external_id`), local rows marked synced with `last_synced_at`. |
| SYNC-107 | A durable queue row (id, type/id, op, payload, `base_version`, created-at, store sequence) commits **before** UI success; survives restart; pushed in durable sequence order, one entity per dependency, never before earlier decisions. |
| SYNC-108 | Per-item verdict exactly one of `accepted` (server version/number) · `duplicate` (surviving record) · `rejected` (reason + field errors) · `conflict` (server version + per-field diff); rejected/conflict items stay visible with retry/resolve; transport failure reschedules the batch; device-auth refusal pauses the queue without losing an item. |
| SYNC-007 | Purchase charges ride inside the purchase entity as `charges[]` on one queue entry (no separate entity); server upserts child rows by `external_id`, re-derives tax/allocations, must equal the till to the paisa; retries idempotent for landed cost, expenses, payable, tax reversals. **Phase 1 keeps these rules on the live purchase door.** |
| Stranded push (SYNC-02 / CR Q1) | A till retired while offline may still push its unsent documents once through `POST /sync/push/stranded` with a retired-device credential; documents are filed, nothing else is accepted. |

Phase-2 rebuild note: push **to the phase-1 live doors** with the original `Idempotency-Key`; do not
recreate `/sync/push/*`. The verdict vocabulary above maps onto live-door replies
(2xx = accepted/duplicate, 422 = rejected, 409 version = conflict).

## §C Change feed, cursor pull, notices (SYNC-003, SYNC-004, SYNC-101…105, SYNC-110, SYNC-112, SYNC-113, SYN-005, P-SYNC-DELTA)

| ID | Requirement (held) |
|---|---|
| SYNC-003 | Terminals receive central catalogue/price/customer changes automatically and apply them in one local transaction. (Timestamp watermark retired in v2.4.0 in favour of SYNC-102.) |
| SYNC-004 | Stock events are append-only `[event_id, store_id, product_id, batch_id, event_type, delta, timestamp]`, streamed in sequence; central validates continuity. |
| SYNC-101 | Every create/update/archive/delete/merge of a synced row appends exactly one `change_log` row in the same transaction `(store_id, seq, entity_type, entity_id, op, version, changed_fields|content, occurred_at, actor)`; deletes are tombstones; `seq` per store strictly increasing; never cross-store. |
| SYNC-102 | `GET /sync/pull` answers `seq > cursor` per requested type in order with `next_cursor`, `has_more`, epoch; caps 500 rows / 2 MB; no-change answer ≤ 2 KB; stale/foreign/unparsable cursors answer `resync_required` (`cursor_below_compaction`, `epoch_mismatch`, `schema_change`, `unknown_type`) for that type only. |
| SYNC-103 | `resync_required` marks only those types stale, buffers the replacement snapshot and swaps after verification; queued writes, held bills, drafts untouched; paged, with progress and audit. |
| SYNC-105 | Cold start renders local data first; critical entities, push, master deltas, recent documents, derived data in order without blocking; triggers (focus, reconnect, notice, interval, Sync now) coalesced and jittered; never two pulls of one type at once. |
| SYNC-110 | After a pull, per-type row count + sorted `(id,version)` checksum compared with the server; only mismatched types resync; daily deep check reports to the panel; unknown schema/app version → refused whole, read-only with update prompt. |
| SYNC-112 | No-change sync = one request ≤ 2 KB; first sync of 100k products paged, resumable, billing opens once critical entities load; jittered capped backoff; per-device rate limits. |
| SYNC-113 | No row, tombstone, count, checksum or settings field of another store is ever returned or cached; forged cursors cannot cross stores. |
| SYN-005 | Panel shows compaction floor, oldest active cursor, safety; nightly compaction never passes a cursor reported within retention (7–90 days, default 30); restore bumps `sync_epoch`, resets floor, keeps `last_seq`; failed restore leaves epochs. |
| P-SYNC-DELTA R1–R11 | Constitution section, verbatim in Appendix 2. |

Removed implementation: tables `change_log`, `store_sync_states`, `sync_epochs`, `sync_entity_aliases`
(merge aliases moved to `master_merge_aliases`), `sync_events`; services `ChangeFeedWriter`,
`SyncEntityRegistry`, `SyncEpochService`, `SyncChecksumService`, `SyncRetentionService`,
`MasterMergeService`; trait `EmitsSyncChange`; commands `sync:deep-check`, `sync:compact`,
`sync:backfill-feed`; endpoints `/sync/pull`, `/sync/pull/deltas`, `/sync/notice`, `/sync/checksums`,
`/sync/stream` (SSE). Phase 1 keeps `version` columns on masters (optimistic locking) — reuse them as the
feed's row version.

## §D Offline credentials, grace and policy (CNT-011 grace half, SEC-001/SEC-004 offline halves, APR-004 offline half, PRF-004 offline half, SYN-003)

| ID | Requirement (held) |
|---|---|
| CNT-011 (grace) | An active counter keeps working offline within an owner-set grace period; grace is a server-set absolute deadline the till keeps as its own clock; grace spent locks billing locally (credential intact); a revoked/retired counter wipes the token on reconnect; a locked one pauses without losing its claim. Context call returned grace + a cached-credential manifest. |
| SEC-001 (offline) | Rapid operator switching with PIN verified from an encrypted local staff vault (bcrypt hashes) when offline. |
| SEC-003 (offline) | Idle lock unlocked against a cached counter-PIN hash when offline. |
| SEC-004 (offline) | Activation fallbacks while the server is unreachable. |
| APR-004 / APR-007 (offline) | Approver PIN verified from the cached vault offline; the approvals register shows offline approvals with all six fields. |
| PRF-004 (offline) | Offline counters use the last saved permission profile and refresh on reconnect. |
| SYN-003 | Per-store owner policy: offline grace, days of documents kept locally ("local retention days"), operations allowed offline per role ("allowed offline actions"), offline payment policy, retention/compaction window 7–90 days; bounds enforced (422); propagates without reinstall. |

**Why removed (W3):** the API served bcrypt hashes (`/api/counter/unlock/offline-cache`,
`/api/staff/offline-cache`, column `users.offline_hash`) so the device could verify PINs. Phase 2 must use a
device-bound, per-user derived verifier that cannot be replayed against the server, rate-limited locally,
and revocable by the server on reconnect — never the server's own hash.

## §E Conflicts, Sync centre, resync, status (SYNC-109, SYNC-111, SYN-001 sync half, SYN-002, SYN-004 sync half)

| ID | Requirement (held) |
|---|---|
| SYNC-109 | Documents, payments, stock events, ledgers merge append-only (stock = sum of ledger). Masters: field-level — untouched on server since `base_version` → local wins; untouched locally → server wins; both → `conflict` with side-by-side resolver; clocks never decide; duplicate barcodes offer merge (documents re-pointed, loser aliased); server-deleted record → `rejected` with restore option. |
| SYNC-111 | Indicator one of *Synced · HH:MM*, *Syncing · n of m*, *Offline · N waiting*, *Needs attention · N*; Sync centre lists queue, failures, conflicts, per-type last result and cursor age; "Sync now". |
| SYN-001 (sync) | Panel per counter: last pull/push age, pending, failures, conflicts, unsynced items, offline since, offline periods. (Phase 1 replaces with connection health.) |
| SYN-002 | Targeted (one type) or confirmed full resync of a counter, admin-only, audited, acknowledged on heartbeat, store-isolated (verbatim in Appendix 3). |
| SYN-004 (sync) | Measured pull/push latency p50/p95, error rates, rate-limit hits, feed backlog, compaction floor; "no data" instead of fabricated numbers. |

## §F LAN sharing (SYNC-005)

Main station runs an HTTP listener (port 18181); secondaries discover it by UDP multicast / mDNS
(`_lamsuite._tcp.local`) and pull master data over LAN when WAN is down, with the same feed semantics as
SYNC-101/102. Removed: `lanDiscoveryService`, `lanPeerService`, `lanServerControlService`,
`StoreGatewayPage`, Tauri `lan_discover_main`, hub IP/port preferences.

## §G Local backup and restore (SYNC-006)

Daily automatic and on-demand encrypted, compressed snapshot of the local DB to a folder or USB; restore on
a replacement PC validates schema and reconnects to sync; a server restore bumps the epoch. Removed:
`backupService`, `dailyAutoBackup`. Phase 1 relies on server backups (`backup:database`).

## §H Counter-owned numbering, leased blocks, offline numbers (CNT-014, CNT-012 series part)

| ID | Requirement (held) |
|---|---|
| CNT-014 | Each counter owns seven series (`invoice, sales_return, quotation, purchase_bill, receipt, stock_adjustment, stock_transfer`) per FY, prefix `{counter_code}-{TAIL}`, seeded at 1001; tills lease blocks of 50 by counter id to number offline; `TEMP-*` never persisted as final; server adopts a client number on the counter's own unused series or renumbers and reports `renumberings[]`. |
| CNT-012 | Device→counter migration kept series continuity. |

**Why removed (W2):** blocks left holes, counters interleaved, client numbers were adopted.
**Phase-2 rule:** offline documents carry a provisional reference (e.g. `OFF-{counter}-{n}`, printed as
"provisional") and receive their statutory number from the store sequence when the push commits; if the
law requires a final number on the printed copy at sale time, phase 2 must reserve per-counter
**sub-series** under the store sequence by explicit owner decision — and P-DOC-NUMBER must be amended first.

## §I Decisions (ADRs)

- **ADR 0003** (local SQLite engine, FTS5, sync queue, LAN) — Approved for v1–v2; superseded for phase 1.
  Full text in Appendix 4.
- **ADR 0004** (search and read cache) — phase 1 decided *server search only, no read cache*. Phase 2 may
  re-open a read cache only together with §A encryption.

## §J Re-attachment points in phase 1 (do not remove without updating this section)

| Phase-1 element | Phase-2 use |
|---|---|
| `write_idempotency_keys` + `GET /writes/{key}` | queue push replay and verdict lookup |
| `(store_id, external_id)` on every document | offline document identity |
| `version` on masters | `base_version` for field-level merge |
| Reverb `private-store.{id}` notices | trigger for delta pulls |
| `document_drafts`, server held bills | offline drafts reconcile into these |
| `platform/` interface | add `platform.localStore` for the desktop shell only |

---

## Appendix 1 — `specs/modules/sync-offline-lan.md` as it stood at v2.5.8 (verbatim)

### Module Spec: Sync, Offline-First & LAN Sharing (SYNC)

#### 1. Overview
The synchronization engine powers resilient offline-first multi-terminal retail operations. It combines local ACID SQLite storage, an asynchronous idempotent sync queue, cloud delta reconciliation, and local in-store peer-to-peer LAN master data sharing.

---

#### 2. Requirement Specifications & Acceptance Criteria

##### [SYNC-001] Offline-First Local Database Architecture
- **Story:** As a store cashier, I must be able to ring up bills, print receipts, and check inventory without an active internet connection.
- **Acceptance Criteria:**
  - **Given** an offline workstation (no WAN connection),
  - **When** the cashier operates the POS, creates products, records purchases, or views reports,
  - **Then** all reads and writes execute against local SQLite in `< 10ms`.
  - **When** network connectivity drops during active billing,
  - **Then** the application continues without freezing, modal errors, or dropped data.

**v2.4.0 amendment (CR 2026-11-28):** local-first reads remain. The cursor half moved to SYNC-104, the store is encrypted at rest per SYNC-114, and the boot pipeline is SYNC-105.

##### [SYNC-002] Asynchronous Sync Queue & Idempotency
- **Story:** As a system administrator, I want offline transactions queued locally and safely synced to the cloud when internet returns without duplicate records.
- **Acceptance Criteria:**
  - **Given** 100 invoices saved offline,
  - **When** internet connectivity is restored,
  - **Then** the background sync engine pushes pending records in batches to the backend `/api/sync/*` endpoints.
  - **When** a batch is retried due to temporary network timeout,
  - **Then** the backend uses the unique `external_id` (UUID) to ensure zero duplicate records are inserted (`ON DUPLICATE KEY UPDATE` / idempotent insert).
  - **When** the backend acknowledges the sync,
  - **Then** the local sync queue marks records as `synced` and records `last_synced_at`.

**v2.4.0 rework (CR 2026-11-28):** this is the umbrella statement. The offline half is now SYNC-107, the online half SYNC-106, and the answer to a pushed item SYNC-108. Retries no longer rely on wall-clock dedupe alone: every push carries an `Idempotency-Key` and replays the original verdict.

##### [SYNC-003] Cloud Master Delta Pull
- **Story:** As a store owner updating prices on the central cloud admin, I want all store terminals to receive updated product catalogs and prices automatically.
- **Acceptance Criteria:**
  - **Given** changes made to central catalog or customer records,
  - **When** the desktop app performs its periodic delta sync (or upon manual sync request),
  - **Then** it requests updates since `last_sync_watermark`.
  - **When** changes are received,
  - **Then** local SQLite is updated within a single transaction, refreshing POS catalog search immediately.

**v2.4.0 replacement (CR 2026-11-28):** the timestamp watermark is retired. Devices pull by persisted per-type `seq` cursors under SYNC-102, with `epoch` and schema version in the request and a `resync_required` answer instead of a gap. The criteria below are kept for history only.

##### [SYNC-004] Stock Event Stream Synchronization
- **Story:** As a multi-store owner, I want central headquarters to receive an accurate audit stream of all inventory movements.
- **Acceptance Criteria:**
  - **Given** local sales, purchases, or adjustments,
  - **When** syncing stock events,
  - **Then** events are streamed sequentially with sequence counters:
    `[event_id, store_id, product_id, batch_id, event_type, delta, timestamp]`.
  - **When** received at central,
  - **Then** central validates sequence continuity and updates cloud store stock ledgers.

**v2.4.0 amendment (CR 2026-11-28):** events stay append-only and still flow through the queue; what changed is delivery — the till learns of moves through the feed/notice (SYNC-101/SYNC-102) and reads a per-item verdict (SYNC-108) instead of assuming a 200 meant everything applied.

##### [SYNC-005] In-Store LAN Peer Discovery & Master Snapshot Sync
- **Story:** As a pharmacy with 3 billing counters on the same local network, I want Secondary Counter 2 and 3 to discover the Main Store Server on the LAN and sync master data even when the store's broadband internet is down.
- **Acceptance Criteria:**
  - **Given** multiple desktop terminals on the same local Wi-Fi or Ethernet router,
  - **When** terminal boots up,
  - **Then** it broadcasts/listens via UDP / mDNS (multicast DNS) on a fixed port to discover the Main Store Station.
  - **When** connected,
  - **Then** secondary counters can pull latest catalog items, customer balances, and batch quantities directly over LAN HTTP (`http://<main-station-ip>:<lan-port>/lan/v1/pull`).

**v2.4.0 note:** unchanged in scope. When WAN is down the LAN hub must serve the same change feed semantics as SYNC-101/SYNC-102 (per-type sequence, tombstones), not a separate timestamp path; the store server owns the `seq` either way.

##### [SYNC-006] Scheduled Database Backup & Disaster Recovery
- **Story:** As a store owner, I want automated daily local database backups and easy one-click restore to protect against hardware failure.
- **Acceptance Criteria:**
  - **Given** daily operations,
  - **When** the scheduled backup time arrives (or user clicks "Backup Now"),
  - **Then** an encrypted, compressed snapshot of the SQLite database (`.bak` or `.sqlite.gz`) is saved to a designated backup directory or external USB drive.
  - **When** restoring on a replacement computer,
  - **Then** selecting the backup file validates schema integrity, restores all local tables, and reconnects to cloud sync seamlessly.
  - **v2.4.0 amendment (CR 2026-11-28):** a **server-side** restore bumps `sync_epoch`, resets the compaction floor and keeps `last_seq`; every device still holding the old epoch is answered `resync_required` (`epoch_mismatch`) on its next pull and reloads rather than reading a lineage its cursors never saw (`EpochRestoreTest`).

##### [SYNC-007] Purchase Charge Sync (aggregate payload)
- **Story:** As a store owner, I want a bill's charges to reach the cloud exactly as the till computed them.
- **Acceptance Criteria:**
  - **Given** a purchase bill posted or edited offline with charge lines,
  - **When** the queue pushes it,
  - **Then** the charges ride inside the **existing** purchase entity as a `charges[]` array on the same single queue entry — there is no separate `purchase_charge` entity type, so a bill can never sync with its charges missing or orphaned.
  - **When** the server ingests the payload,
  - **Then** it upserts child charge rows idempotently keyed on the till's `external_id` within the store (delete-and-recreate for updates, the same convention already used for purchase items), and re-derives tax and allocations with its own engine.
  - **Then** the server's recomputed figures must equal the till's to the paisa; a difference fails the parity test rather than silently overwriting the till's numbers.
  - **Given** a delta pull,
  - **Then** charge heads delivered to a till are that store's rows only (rule `R12`), on the same store-scoped branch as units, and the charge policy arrives inside the store profile payload.
  - **When** a queued bill is retried after a partial failure,
  - **Then** landed cost, expense postings, supplier payable and tax reversals are all idempotent — no double allocation, no double expense, no double debit.

---

#### 2a. Incremental delta sync (CR 2026-11-28, v2.4.0)

SYNC-001…007 above stay in force except where amended. The requirements below replace the timestamp-watermark model with a per-store sequence feed and are implemented beside the v1 path for two releases (v2 chosen by the store's `sync_protocol_v2` flag, default on). Full acceptance criteria live in `specs/cr/2026-11-28-delta-sync/spec-delta.md` §3.

##### [SYNC-101] Server change feed
- **Given** any create/update/archive/delete/merge of a synced row by the panel, a till, an import or a job,
- **When** the write commits,
- **Then** exactly one `change_log` row is appended in the same transaction: `(store_id, seq, entity_type, entity_id, op, version, changed_fields|content, occurred_at, actor)`.
- **Then** a delete is a tombstone (`op=deleted`, id + version, no payload); merging re-points documents and logs both sides; `seq` is per store and strictly increasing — never a timestamp.
- **Then** a change-log read can never return another store's row.

##### [SYNC-102] Cursor pull — paged, ordered, complete
- **Given** persisted per-type cursors and the current epoch,
- **When** the till calls `GET /api/sync/pull` with its device token,
- **Then** each requested type answers `seq > cursor` in order, with `next_cursor` equal to the last row actually included, `has_more`, and the epoch; unrequested types and other stores are absent.
- **When** the row cap (500) or byte cap (2 MB) cuts a page,
- **Then** `has_more=true` and the till does not advance past a page it did not receive.
- **When** nothing changed,
- **Then** the answer is one ≤ 2 KB envelope with the same cursors.
- **When** a cursor is older than the compaction floor, from another epoch, or unparsable,
- **Then** only the affected types answer `resync_required` with a reason (`cursor_below_compaction`, `epoch_mismatch`, `schema_change`, `unknown_type`); the rest continue.

##### [SYNC-103] Resync-required and guided reload
- **Given** `resync_required` for one or more types,
- **When** the till receives it,
- **Then** it marks only those types stale, buffers the replacement snapshot, and swaps the rows only after the snapshot is complete and verified; an interrupted reload leaves the old rows usable.
- **Then** queued writes, held bills, drafts and unsynced documents are never touched, and the reload is paged with progress and an audit trail.

##### [SYNC-104] Atomic local apply and durable cursors
- **Given** a delta page touching several types,
- **When** it is applied,
- **Then** rows and per-type cursors commit in one SQLite transaction (`db:apply`); a failure applies none.
- **Then** cursors are durable per store and type, carry the epoch, and are cleared on store switch; a restart resumes from the committed cursors without re-download.
- **Then** POS reads are served only from local SQLite; and a row with a pending local edit keeps those fields when a delta arrives (SYNC-109).

##### [SYNC-105] Launch pipeline and triggers
- **Given** a cold start,
- **When** the POS opens,
- **Then** it renders from local data immediately and runs critical entities first (so billing can start), then push, master deltas, recent documents and derived data, in order but without blocking the UI.
- **When** focus returns, the network reconnects, a notice names a type, the safety interval elapses or the operator taps Sync now,
- **Then** the relevant phases run coalesced and jittered, never two pulls of the same type at once.

##### [SYNC-106] Online write — server-first
- **Given** an online counter saving a sale, return, payment or quick-add,
- **When** the operator confirms,
- **Then** the request carries a unique `Idempotency-Key` (and `base_version` where applicable), success is shown only after the server's canonical reply, and the local row is written from that reply.
- **When** the same key is replayed,
- **Then** the original verdict and body return; no second document and no second stock movement.

##### [SYNC-107] Offline durable queue
- **Given** an offline sale/return/payment/quick-add allowed by policy,
- **When** it is saved,
- **Then** a durable queue row (id, type/id, op, payload, `base_version`, created-at, store sequence) commits before UI success.
- **When** the app restarts or the network returns,
- **Then** the queue is intact, is pushed in durable sequence order (not wall clock), one entity at a time per dependency, never before its earlier decisions.

##### [SYNC-108] Push verdicts and Sync centre
- **Given** a pushed item,
- **When** the server answers,
- **Then** the verdict is exactly one of `accepted` (server version/number), `duplicate` (surviving record), `rejected` (reason + field errors) or `conflict` (server version + per-field diff).
- **Then** rejected/conflicting items stay visible in the till's Sync centre with retry and resolve actions; a transport failure reschedules the whole batch; a device-auth refusal pauses the queue without losing an item.

##### [SYNC-109] Conflict resolution
- **Given** invoices, returns, payments, stock events and ledgers,
- **Then** they merge append-only; stock is the sum of ledger entries on both sides.
- **Given** a master edited offline and on the panel,
- **When** the push arrives,
- **Then** per field: untouched on the server since `base_version` → local wins; untouched locally → server wins; changed on both → `conflict` with a side-by-side resolver. Clocks never decide.
- **Then** a duplicate barcode created on two counters offers a merge (documents re-pointed, loser aliased), and a record deleted on the server resolves to `rejected` with a restore option — never silent resurrection.

##### [SYNC-110] Integrity, repair and version gate
- **Given** a completed pull,
- **When** the lightweight check runs,
- **Then** per type the till compares row count and a sorted `(id,version)` checksum with the server and resyncs only the mismatched type; a corrupt row is repaired without touching other types or pending writes; a daily deep check reports to the panel.
- **Given** a schema or app version the device cannot handle,
- **When** a page or push arrives,
- **Then** it is refused whole, billing enters read-only with an update prompt, and nothing is partially applied.

##### [SYNC-111] Status indicator, Sync centre and "Sync now"
- **Then** the indicator is one of *Synced · HH:MM*, *Syncing · n of m*, *Offline · N waiting*, *Needs attention · N* — never "synced" while work is waiting or a type is stale.
- **Then** the Sync centre lists queue items, failures with reasons, conflicts, per-type last result and cursor age, and offers Sync now; the admin sees the same facts per counter (SYN-001).

##### [SYNC-112] Efficiency budget
- **Given** no server changes,
- **When** a start/focus/interval sync runs,
- **Then** it is one request ≤ 2 KB and transfers no master rows; compressible answers are compressed and paged.
- **Given** a first sync of 100,000 products,
- **Then** it is paged (≤ 500 rows / ≤ 2 MB per page), resumable, and billing opens before it finishes once critical entities are loaded; retries are jittered and backoff-capped; each door is rate-limited per device and no more than one pull per type is in flight.

##### [SYNC-113] Isolation of catalogues and deletions
- **Then** across two stores and every entity type/cursor shape, no row, tombstone payload, count, checksum or settings field from another store is returned or cached, and a forged cursor cannot read across stores.

##### [SYNC-114] Local encryption at rest
- **Then** the SQLite file is encrypted (SQLCipher by default), the key lives in the OS credential vault, is per install, survives upgrade and is recoverable by the documented procedure; a missing key triggers guided resync, never plaintext.
- **Status 2.4.0:** not shipped — T3.7 is blocked on third-party binary approval and disk headroom; the rule stays open in `constitution.md` P-SYNC-DELTA R10.

---

#### 3. Sync State Machine

```mermaid
stateDiagram-v2
    [*] --> LocalDraft
    LocalDraft --> CommittedOffline: Cashier saves document
    CommittedOffline --> InSyncQueue: Added to sync_queue table
    InSyncQueue --> PushingToCloud: Network available
    PushingToCloud --> Synced: HTTP 200 OK from Backend
    PushingToCloud --> SyncFailed: Network error / 5xx
    SyncFailed --> InSyncQueue: Exponential backoff retry
    Synced --> [*]
```

---

## Appendix 2 — Constitution `P-SYNC-DELTA` at v2.5.8 (verbatim)

### P-SYNC-DELTA: the change feed is the only truth of what moved (added 2026-11-29, v2.4.0)

Every synced entity is versioned, every write lands in one per-store change log, and a device learns only what it missed — never a timestamp guess. These are graded invariants, not guidelines. The suites that guard them live in `backend/tests/Feature/Sync/` and `frontend/src/lib/sync/*.test.ts`.

| # | Rule | Enforcement |
|---|------|-------------|
| R1 | Every synced entity carries a server-maintained `version` (monotonic per row) and `updated_at`; no synced entity is written without one. | `EntityRegistryTest` — every registered type resolves to a versioned table; `ChangeFeedCoverageTest` — one bump per save |
| R2 | Every create, update, archive, delete and merge of a synced entity appends exactly one `change_log` row inside the same transaction as the entity write. | `ChangeFeedCoverageTest`, `ChangeFeedSafetyTest` |
| R3 | `change_log.seq` is a single, strictly increasing sequence per store. It never decreases, never repeats, survives restore, and is the only cursor authority — wall-clock time is never used to decide what a device has missed. | `ChangeFeedSafetyTest`, `CursorConcurrentWriteTest`, `ClockNeverWinsTest` |
| R4 | Deletes are tombstones (`op=deleted`, row id + type + version, no payload). Tombstones are retained ≥ the configured window (7–90 days, default 30) and compacted only when every active cursor is past them; otherwise the affected type is marked `resync_required` — never silently skipped. | `TombstonePayloadScanTest`, `RetentionCompactionTest` |
| R5 | Every change-log read is tenant-scoped to the authenticated counter's store (or an explicit global reference type). A cursor can trigger a resync, never a cross-store read or a deleted row's payload. | `DeltaStoreIsolationTest` (Sync and Constitution copies), `SyncPushStoreScopeTest` |
| R6 | A delta page applies atomically with its cursor: all rows and the new cursor commit together or not at all. Reads always come from the local DB, never from a network response directly. | `deltaApply.test.ts`, `onlineFirstArchitecture.test.ts` (Rust `db:apply` single transaction) |
| R7 | Online writes are server-first and carry an `Idempotency-Key`; the same key replays the original verdict and never creates a second record. Success is reported to the operator only after the server confirms. | `IdempotencyReplayTest`, `serverFirstWrite.test.ts` |
| R8 | Offline writes are durable before UI success and are pushed in original creation order; a per-item verdict is `accepted \| duplicate \| rejected \| conflict`, and no item is ever silently dropped. | `queueDurability.test.ts`, `SyncPushV2Test`, `PushVerdictTest`, `syncStranded.test.ts` |
| R9 | Documents and stock ledgers are append-only and merge without conflict; stock is the sum of ledger entries. Master conflicts are field-level with "server wins untouched fields, local keeps touched fields"; clocks never decide a winner. | `MasterBothSidesTest`, `StockSumInvariantTest`, `ClockNeverWinsTest` |
| R10 | Local data is encrypted at rest; the key is not stored beside the database. A lost key degrades to guided resync, never silent plaintext fallback. | **Open — T3.7 blocked on third-party SQLCipher binary approval and disk headroom**; no guard test exists yet, so this rule is not yet CI-enforced |
| R11 | A device refuses changes from a schema/app version it cannot understand and enters read-only mode with an update prompt; it never partially applies. | `SchemaGateTest`, `readOnlyMode.test.ts` |

---

## Appendix 3 — `specs/modules/admin-sync.md` SYN-001…005 at v2.5.8 (verbatim)

### [SYN-001] Per-counter sync health
- **Story:** As an owner, I want to see whether each counter is actually caught up before a cashier discovers it is not.
- **Acceptance Criteria:**
  - **Given** a counter that has reported,
  - **When** the panel reads its sync health,
  - **Then** it shows last successful pull and push (absolute + age), per-type cursor lag, pending items, failures with reasons, open conflicts, offline periods over 24 h/7 d, app and schema version and encryption state.
  - **Then** every figure comes from the counter's heartbeat, never from a random value.
  - **Given** a counter that has never reported,
  - **Then** the fields are blank, not zero — a zero would claim a measurement that never happened.

### [SYN-002] Targeted resync with audit
- **Story:** As an owner, I want to repair one entity type on one counter without reloading its whole cache.
- **Acceptance Criteria:**
  - **Given** an owner or admin,
  - **When** they request resync of one type for one counter,
  - **Then** a `counter_sync_commands` row is written for that counter and type, and the command rides the counter's next heartbeat/feed.
  - **When** the request names a type the feed does not know,
  - **Then** it is refused (422) rather than queued.
  - **When** a full reload is requested,
  - **Then** it requires explicit confirmation, is admin-only, and is audited as a full reload.
  - **Given** the till runs the command,
  - **Then** it acknowledges start and finish (or failure) on its heartbeat, and the audit log records who, what, when and outcome.
  - **Then** a counter cannot be resynced through another store's address (404/403).

### [SYN-003] Owner sync & offline policy
- **Story:** As an owner, I want the till's offline window and what it may do offline to be my decision, changed without a redeploy.
- **Acceptance Criteria:**
  - **Given** the store settings screen,
  - **When** the owner saves the sync policy,
  - **Then** per store it stores: offline grace, days of documents kept locally, operations allowed offline per role, and the retention/compaction window (bounded 7–90 days).
  - **When** a value is outside its bound or an operations list is malformed,
  - **Then** the save is refused (422) and nothing changes.
  - **Then** the change propagates through the normal feed/settings refresh so the till's policy-driven guard follows without reinstalling — the known "feature config freshness" defect is fixed by this path.

### [SYN-004] Real diagnostics
- **Story:** As an operator, I want to know whether sync is slow or broken from measured data.
- **Acceptance Criteria:**
  - **Given** heartbeats and sync traffic,
  - **When** diagnostics are read,
  - **Then** they report measured pull/push latency (p50/p95), error rates, rate-limit hits, feed backlog and the compaction floor.
  - **Given** a window with no samples,
  - **Then** the panel shows "no data", never a fabricated number.
  - **Status 2.4.0:** the diagnostics endpoint exists and health figures are measured; there is no dedicated automated suite for the diagnostics payload beyond the health suites.

### [SYN-005] Feed operations: retention, compaction, epoch
- **Story:** As an admin, I want to know compaction is safe, and a restore to tell every device to start again rather than serve it a broken lineage.
- **Acceptance Criteria:**
  - **Given** a store's change log,
  - **When** the panel reads feed operations,
  - **Then** it shows the compaction floor, the oldest active cursor and whether compaction is safe.
  - **When** nightly compaction runs,
  - **Then** it never moves the floor past a cursor reported within the retention window; a quiet counter past the window is marked for resync instead of being served a gap.
  - **When** a backup restore succeeds,
  - **Then** `sync_epoch` is bumped for every store, the compaction floor resets, `last_seq` is kept, and devices holding the old epoch get `resync_required` (`epoch_mismatch`) on their next pull.
  - **Then** a failed restore leaves epochs untouched.

---


---

## Appendix 4 — ADR 0003 (verbatim)

### ADR 0003: Local SQLite Engine, FTS5 Search & Offline Sync Protocol

#### Status
Approved

#### Context
Non-Negotiable Requirements 1 and 2 demand true offline-first capability and seamless LAN sharing:
- The POS must never freeze or fail if internet or LAN drops.
- Keystrokes and barcode scanning must remain responsive ($< 30\text{ms}$) even with catalogs of 100,000+ items.
- In-store multi-counter terminals must discover each other and share master snapshots without broadband internet.

#### Decision

##### 1. Local Storage: SQLite with WAL & FTS5
- **Engine:** SQLite 3 with Write-Ahead Logging (`PRAGMA journal_mode = WAL;`) and `PRAGMA synchronous = NORMAL;`.
- **Full-Text Search:** SQLite `FTS5` virtual table indexing product names, generic names, print names, HSN codes, and barcodes for sub-10ms typeahead across 100,000 SKUs.
- **Zero Browser Limits:** Complete elimination of IndexedDB and 5MB `localStorage` hacks.

##### 2. Idempotent Sync Queue Architecture
- Every local mutation (Invoice creation, Purchase receipt, Stock adjustment) inserts:
  1. The business record in its local SQLite table.
  2. A task row into `sync_queue`: `[id, entity_type, entity_id, payload_json, status, retry_count, created_at]`.
- An asynchronous background worker pulls pending queue items and dispatches them to the backend API over HTTPS.
- Requests include an immutable UUID `idempotency_key`. The server tracks processed keys in `sync_ingested_events`, ensuring network retries never produce duplicate transactions.

##### 3. In-Store LAN Protocol
- The primary store workstation runs an embedded lightweight HTTP listener (port `18181`).
- Secondary billing stations discover the primary workstation via UDP multicast / mDNS service broadcast (`_lamsuite._tcp.local`).
- Secondary stations pull delta master data directly over LAN when WAN is offline:
  `GET http://<primary-ip>:18181/lan/v1/pull?since=<timestamp>`.
