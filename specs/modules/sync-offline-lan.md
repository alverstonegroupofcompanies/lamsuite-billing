# Module Spec: Sync, Offline-First & LAN Sharing (SYNC)

## 1. Overview
The synchronization engine powers resilient offline-first multi-terminal retail operations. It combines local ACID SQLite storage, an asynchronous idempotent sync queue, cloud delta reconciliation, and local in-store peer-to-peer LAN master data sharing.

---

## 2. Requirement Specifications & Acceptance Criteria

### [SYNC-001] Offline-First Local Database Architecture
- **Story:** As a store cashier, I must be able to ring up bills, print receipts, and check inventory without an active internet connection.
- **Acceptance Criteria:**
  - **Given** an offline workstation (no WAN connection),
  - **When** the cashier operates the POS, creates products, records purchases, or views reports,
  - **Then** all reads and writes execute against local SQLite in `< 10ms`.
  - **When** network connectivity drops during active billing,
  - **Then** the application continues without freezing, modal errors, or dropped data.

**v2.4.0 amendment (CR 2026-11-28):** local-first reads remain. The cursor half moved to SYNC-104, the store is encrypted at rest per SYNC-114, and the boot pipeline is SYNC-105.

### [SYNC-002] Asynchronous Sync Queue & Idempotency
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

### [SYNC-003] Cloud Master Delta Pull
- **Story:** As a store owner updating prices on the central cloud admin, I want all store terminals to receive updated product catalogs and prices automatically.
- **Acceptance Criteria:**
  - **Given** changes made to central catalog or customer records,
  - **When** the desktop app performs its periodic delta sync (or upon manual sync request),
  - **Then** it requests updates since `last_sync_watermark`.
  - **When** changes are received,
  - **Then** local SQLite is updated within a single transaction, refreshing POS catalog search immediately.

**v2.4.0 replacement (CR 2026-11-28):** the timestamp watermark is retired. Devices pull by persisted per-type `seq` cursors under SYNC-102, with `epoch` and schema version in the request and a `resync_required` answer instead of a gap. The criteria below are kept for history only.

### [SYNC-004] Stock Event Stream Synchronization
- **Story:** As a multi-store owner, I want central headquarters to receive an accurate audit stream of all inventory movements.
- **Acceptance Criteria:**
  - **Given** local sales, purchases, or adjustments,
  - **When** syncing stock events,
  - **Then** events are streamed sequentially with sequence counters:
    `[event_id, store_id, product_id, batch_id, event_type, delta, timestamp]`.
  - **When** received at central,
  - **Then** central validates sequence continuity and updates cloud store stock ledgers.

**v2.4.0 amendment (CR 2026-11-28):** events stay append-only and still flow through the queue; what changed is delivery — the till learns of moves through the feed/notice (SYNC-101/SYNC-102) and reads a per-item verdict (SYNC-108) instead of assuming a 200 meant everything applied.

### [SYNC-005] In-Store LAN Peer Discovery & Master Snapshot Sync
- **Story:** As a pharmacy with 3 billing counters on the same local network, I want Secondary Counter 2 and 3 to discover the Main Store Server on the LAN and sync master data even when the store's broadband internet is down.
- **Acceptance Criteria:**
  - **Given** multiple desktop terminals on the same local Wi-Fi or Ethernet router,
  - **When** terminal boots up,
  - **Then** it broadcasts/listens via UDP / mDNS (multicast DNS) on a fixed port to discover the Main Store Station.
  - **When** connected,
  - **Then** secondary counters can pull latest catalog items, customer balances, and batch quantities directly over LAN HTTP (`http://<main-station-ip>:<lan-port>/lan/v1/pull`).

**v2.4.0 note:** unchanged in scope. When WAN is down the LAN hub must serve the same change feed semantics as SYNC-101/SYNC-102 (per-type sequence, tombstones), not a separate timestamp path; the store server owns the `seq` either way.

### [SYNC-006] Scheduled Database Backup & Disaster Recovery
- **Story:** As a store owner, I want automated daily local database backups and easy one-click restore to protect against hardware failure.
- **Acceptance Criteria:**
  - **Given** daily operations,
  - **When** the scheduled backup time arrives (or user clicks "Backup Now"),
  - **Then** an encrypted, compressed snapshot of the SQLite database (`.bak` or `.sqlite.gz`) is saved to a designated backup directory or external USB drive.
  - **When** restoring on a replacement computer,
  - **Then** selecting the backup file validates schema integrity, restores all local tables, and reconnects to cloud sync seamlessly.
  - **v2.4.0 amendment (CR 2026-11-28):** a **server-side** restore bumps `sync_epoch`, resets the compaction floor and keeps `last_seq`; every device still holding the old epoch is answered `resync_required` (`epoch_mismatch`) on its next pull and reloads rather than reading a lineage its cursors never saw (`EpochRestoreTest`).

### [SYNC-007] Purchase Charge Sync (aggregate payload)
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

## 2a. Incremental delta sync (CR 2026-11-28, v2.4.0)

SYNC-001…007 above stay in force except where amended. The requirements below replace the timestamp-watermark model with a per-store sequence feed and are implemented beside the v1 path for two releases (v2 chosen by the store's `sync_protocol_v2` flag, default on). Full acceptance criteria live in `specs/cr/2026-11-28-delta-sync/spec-delta.md` §3.

### [SYNC-101] Server change feed
- **Given** any create/update/archive/delete/merge of a synced row by the panel, a till, an import or a job,
- **When** the write commits,
- **Then** exactly one `change_log` row is appended in the same transaction: `(store_id, seq, entity_type, entity_id, op, version, changed_fields|content, occurred_at, actor)`.
- **Then** a delete is a tombstone (`op=deleted`, id + version, no payload); merging re-points documents and logs both sides; `seq` is per store and strictly increasing — never a timestamp.
- **Then** a change-log read can never return another store's row.

### [SYNC-102] Cursor pull — paged, ordered, complete
- **Given** persisted per-type cursors and the current epoch,
- **When** the till calls `GET /api/sync/pull` with its device token,
- **Then** each requested type answers `seq > cursor` in order, with `next_cursor` equal to the last row actually included, `has_more`, and the epoch; unrequested types and other stores are absent.
- **When** the row cap (500) or byte cap (2 MB) cuts a page,
- **Then** `has_more=true` and the till does not advance past a page it did not receive.
- **When** nothing changed,
- **Then** the answer is one ≤ 2 KB envelope with the same cursors.
- **When** a cursor is older than the compaction floor, from another epoch, or unparsable,
- **Then** only the affected types answer `resync_required` with a reason (`cursor_below_compaction`, `epoch_mismatch`, `schema_change`, `unknown_type`); the rest continue.

### [SYNC-103] Resync-required and guided reload
- **Given** `resync_required` for one or more types,
- **When** the till receives it,
- **Then** it marks only those types stale, buffers the replacement snapshot, and swaps the rows only after the snapshot is complete and verified; an interrupted reload leaves the old rows usable.
- **Then** queued writes, held bills, drafts and unsynced documents are never touched, and the reload is paged with progress and an audit trail.

### [SYNC-104] Atomic local apply and durable cursors
- **Given** a delta page touching several types,
- **When** it is applied,
- **Then** rows and per-type cursors commit in one SQLite transaction (`db:apply`); a failure applies none.
- **Then** cursors are durable per store and type, carry the epoch, and are cleared on store switch; a restart resumes from the committed cursors without re-download.
- **Then** POS reads are served only from local SQLite; and a row with a pending local edit keeps those fields when a delta arrives (SYNC-109).

### [SYNC-105] Launch pipeline and triggers
- **Given** a cold start,
- **When** the POS opens,
- **Then** it renders from local data immediately and runs critical entities first (so billing can start), then push, master deltas, recent documents and derived data, in order but without blocking the UI.
- **When** focus returns, the network reconnects, a notice names a type, the safety interval elapses or the operator taps Sync now,
- **Then** the relevant phases run coalesced and jittered, never two pulls of the same type at once.

### [SYNC-106] Online write — server-first
- **Given** an online counter saving a sale, return, payment or quick-add,
- **When** the operator confirms,
- **Then** the request carries a unique `Idempotency-Key` (and `base_version` where applicable), success is shown only after the server's canonical reply, and the local row is written from that reply.
- **When** the same key is replayed,
- **Then** the original verdict and body return; no second document and no second stock movement.

### [SYNC-107] Offline durable queue
- **Given** an offline sale/return/payment/quick-add allowed by policy,
- **When** it is saved,
- **Then** a durable queue row (id, type/id, op, payload, `base_version`, created-at, store sequence) commits before UI success.
- **When** the app restarts or the network returns,
- **Then** the queue is intact, is pushed in durable sequence order (not wall clock), one entity at a time per dependency, never before its earlier decisions.

### [SYNC-108] Push verdicts and Sync centre
- **Given** a pushed item,
- **When** the server answers,
- **Then** the verdict is exactly one of `accepted` (server version/number), `duplicate` (surviving record), `rejected` (reason + field errors) or `conflict` (server version + per-field diff).
- **Then** rejected/conflicting items stay visible in the till's Sync centre with retry and resolve actions; a transport failure reschedules the whole batch; a device-auth refusal pauses the queue without losing an item.

### [SYNC-109] Conflict resolution
- **Given** invoices, returns, payments, stock events and ledgers,
- **Then** they merge append-only; stock is the sum of ledger entries on both sides.
- **Given** a master edited offline and on the panel,
- **When** the push arrives,
- **Then** per field: untouched on the server since `base_version` → local wins; untouched locally → server wins; changed on both → `conflict` with a side-by-side resolver. Clocks never decide.
- **Then** a duplicate barcode created on two counters offers a merge (documents re-pointed, loser aliased), and a record deleted on the server resolves to `rejected` with a restore option — never silent resurrection.

### [SYNC-110] Integrity, repair and version gate
- **Given** a completed pull,
- **When** the lightweight check runs,
- **Then** per type the till compares row count and a sorted `(id,version)` checksum with the server and resyncs only the mismatched type; a corrupt row is repaired without touching other types or pending writes; a daily deep check reports to the panel.
- **Given** a schema or app version the device cannot handle,
- **When** a page or push arrives,
- **Then** it is refused whole, billing enters read-only with an update prompt, and nothing is partially applied.

### [SYNC-111] Status indicator, Sync centre and "Sync now"
- **Then** the indicator is one of *Synced · HH:MM*, *Syncing · n of m*, *Offline · N waiting*, *Needs attention · N* — never "synced" while work is waiting or a type is stale.
- **Then** the Sync centre lists queue items, failures with reasons, conflicts, per-type last result and cursor age, and offers Sync now; the admin sees the same facts per counter (SYN-001).

### [SYNC-112] Efficiency budget
- **Given** no server changes,
- **When** a start/focus/interval sync runs,
- **Then** it is one request ≤ 2 KB and transfers no master rows; compressible answers are compressed and paged.
- **Given** a first sync of 100,000 products,
- **Then** it is paged (≤ 500 rows / ≤ 2 MB per page), resumable, and billing opens before it finishes once critical entities are loaded; retries are jittered and backoff-capped; each door is rate-limited per device and no more than one pull per type is in flight.

### [SYNC-113] Isolation of catalogues and deletions
- **Then** across two stores and every entity type/cursor shape, no row, tombstone payload, count, checksum or settings field from another store is returned or cached, and a forged cursor cannot read across stores.

### [SYNC-114] Local encryption at rest
- **Then** the SQLite file is encrypted (SQLCipher by default), the key lives in the OS credential vault, is per install, survives upgrade and is recoverable by the documented procedure; a missing key triggers guided resync, never plaintext.
- **Status 2.4.0:** not shipped — T3.7 is blocked on third-party binary approval and disk headroom; the rule stays open in `constitution.md` P-SYNC-DELTA R10.

---

## 3. Sync State Machine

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
