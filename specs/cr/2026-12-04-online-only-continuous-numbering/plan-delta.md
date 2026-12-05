# Plan Delta — Online-only phase 1 and continuous store numbering

**CR:** 2026-12-04 · **Baseline:** v2.5.8 (`a9fe690`) · **Target:** v3.0.0 · **Status:** DRAFT, awaiting approval
**Siblings:** [impact-analysis.md](impact-analysis.md) · [spec-delta.md](spec-delta.md) · [task-delta.md](task-delta.md)

Plan §3 and §7 are replaced for phase 1. The local-first engine is not deleted — it is shelved in
`specs/phase2-offline.md` and reachable through the seams this plan keeps.

---

## 1. Architecture after the change

```
┌──────────────────────── Tauri till (React 19) ────────────────────────┐
│ Screens                                                               │
│   POS · Returns · Purchases · Payments · Stock · Masters               │
│        │  (no local business writes; one command per operator action)  │
│        ▼                                                              │
│ Data-access seam  lib/data/*  ── one interface, server-backed today,   │
│   Documents · Masters · Search · Drafts · Writes · Auth · Health         │
│        │            phase 2 swaps implementations, not screens         │
│        ▼                                                              │
│ Write pipeline    key → send → resolve(timeout) → canonical reply      │
│ Read pipeline     query → server (or optional read-only cache)         │
│ Local store       prefs · device token (OS keychain) · [read cache]    │
└───────────────────────────────┬───────────────────────────────────────┘
                                │ HTTPS + X-Idempotency-Key
┌───────────────────────────────▼───────────────────────────────────────┐
│ Laravel API                                                           │
│  Middleware: auth · device/counter · store active · counter status ·   │
│              version gate · permission                                │
│  Live doors: invoices · sales returns · quotations · purchases ·       │
│              purchase returns · payments · adjustments · transfers ·   │
│              masters                                                  │
│  Write ledger: sync_idempotency_keys (+ outcome, document pointer)     │
│  Numbering:   document_sequences · document_numbers · audit            │
│  Feed:        change_log · seq · tombstones · versions (cache + p2)    │
└───────────────────────────────┬───────────────────────────────────────┘
                                ▼
                          MySQL 8 (prod) / SQLite (dev)
```

**Invariants.** (1) No screen writes business data directly; every action is a command object with a UUID
key. (2) Nothing is reported saved without a server reply. (3) A number exists only on a committed
document. (4) The cache, if any, is read-only and disposable. (5) The server enforces every gate the UI
shows.

**Why the seam matters.** Phase 2 needs offline repositories, a queue and lease-free server-issued numbers.
Phase 1 builds the interface and the command envelope now (`lib/data/types.ts`,
`lib/data/commands.ts`), so phase 2 adds `offlineDocuments.ts` beside `serverDocuments.ts` behind the same
signatures. No screen is rewritten twice.

---

## 2. Server data model

### 2.1 New tables

```sql
CREATE TABLE document_sequences (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  store_id         BIGINT UNSIGNED NOT NULL,
  doc_type         VARCHAR(32)  NOT NULL,
  financial_year   VARCHAR(9)   NOT NULL,          -- e.g. 2026-27
  prefix           VARCHAR(24)  NOT NULL,          -- e.g. INV/2026-27/
  padding          TINYINT UNSIGNED NOT NULL DEFAULT 4,
  pad_zeros        BOOLEAN NOT NULL DEFAULT 1,
  start_number     INT UNSIGNED NOT NULL DEFAULT 1,
  next_number      INT UNSIGNED NOT NULL,
  locked_at        TIMESTAMP NULL,                 -- set on first issue
  version          INT UNSIGNED NOT NULL DEFAULT 0,
  created_at, updated_at,
  UNIQUE KEY uq_seq (store_id, doc_type, financial_year)
) ENGINE=InnoDB;

CREATE TABLE document_numbers (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  store_id         BIGINT UNSIGNED NOT NULL,
  doc_type         VARCHAR(32)  NOT NULL,
  financial_year   VARCHAR(9)   NOT NULL,
  serial           INT UNSIGNED NOT NULL,
  number           VARCHAR(32)  NOT NULL,          -- rendered; <=16 for tax docs
  document_table   VARCHAR(48)  NOT NULL,
  document_id      BIGINT UNSIGNED NOT NULL,
  document_date    DATE         NOT NULL,
  issued_at        TIMESTAMP    NOT NULL,
  status           ENUM('issued','cancelled','voided') NOT NULL DEFAULT 'issued',
  legacy           BOOLEAN      NOT NULL DEFAULT 0,
  void_reason      VARCHAR(255) NULL,
  actor_id         BIGINT UNSIGNED NULL,
  created_at, updated_at,
  UNIQUE KEY uq_number (store_id, doc_type, financial_year, number),
  UNIQUE KEY uq_serial (store_id, doc_type, financial_year, serial),
  KEY k_doc (document_table, document_id),
  KEY k_scan (store_id, doc_type, issued_at)
) ENGINE=InnoDB;

CREATE TABLE document_sequence_changes (
  id, store_id, doc_type, financial_year, changed_fields JSON, reason VARCHAR(255),
  actor_id, created_at
);

CREATE TABLE document_drafts (
  id CHAR(36) PRIMARY KEY, store_id, counter_id NULL, kind VARCHAR(24),
  payload JSON, version INT UNSIGNED, updated_at, expires_at,
  KEY k_owner (store_id, counter_id, kind, updated_at)
);

CREATE TABLE counter_connection_events (
  id, store_id, counter_id, kind VARCHAR(24), detail JSON, occurred_at,
  KEY k_scan (store_id, counter_id, occurred_at)
);
```

### 2.2 Changed tables

| Table | Change |
|---|---|
| `sync_idempotency_keys` | add `outcome ENUM('in_progress','saved','not_saved')`, `document_table`, `document_id`, `document_number`; unique `(store_id,key)` already present |
| `invoices` | keep `invoice_number`; add unique `(store_id, invoice_number)` **after** duplicate report; drop counter prefixes from new rows |
| `purchases` | `document_number` becomes server-assigned and unique per `(store_id, document_number)`; `supplier_invoice_no` unchanged; keep `counter_id`/`counter_code` as the recording |
| `stock_adjustments`, `stock_transfers`, `customer_payments`, returns/quotations | ensure a header number column; unique per store after report |
| `counter_sequences` | **frozen**; read-only for migration; dropped in a later release, not this one |
| `counters` | no schema change; `last_bill_number` becomes derived from documents by counter |

`stores.timezone` is authoritative for the date stamp. `financial_years` (store, start/end, lock) and
`gst_lock_periods` remain the date-lock authority.

### 2.3 Sequence row lifecycle

```
absent ──ensure(doc_type, FY)──► open (next = start, locked_at NULL)
                                   │ first issue
                                   ▼
                                 locked (locked_at set, next advances)
                                   │ FY boundary
                                   ▼
                                 frozen (previous FY, no writes)
```

`ensure` is idempotent and runs inside the first allocation for a `(store, doc_type, FY)`. It seeds from
store settings (SET-001) and copies nothing from a counter.

---

## 3. Numbering algorithm

### 3.1 Allocation (inside the document transaction)

```text
allocateAndCommit(docType, documentDate, payload):
  fy      = financialYearFor(store.financial_year_start, documentDate)
  assertNotLocked(fy), assertNotLockedGstPeriod(documentDate)
  assertDateNotBeforeLast(docType, fy, documentDate)      # DOC-011
  BEGIN
    seq = SELECT ... FROM document_sequences
          WHERE store_id=? AND doc_type=? AND financial_year=?
          FOR UPDATE                                        # row lock, InnoDB
    if seq is null: seq = seed from settings; INSERT
    serial = seq.next_number
    number = render(seq.prefix, serial, seq.padding, seq.pad_zeros)
    assert length(number) <= 16 for tax doc types          # DOC-005
    UPDATE document_sequences SET next_number = serial + 1, locked_at = COALESCE(locked_at, now()), version = version + 1
    doc   = INSERT document with number
    INSERT document_numbers (serial, number, document_table, document_id, status='issued', ...)
    INSERT change_log row(s)
  COMMIT                                                   # number and doc are one unit
  audit write attempt outcome = saved (same txn or after-commit retry)
```

Properties:
- **No gap on rollback.** The increment and the document commit together; a ROLLBACK or kill discards both.
- **Ordered.** InnoDB row locks serialize on the sequence row, so numbers follow commit order.
- **Isolated.** The key includes `store_id`; two stores never touch one row.
- **Bounded critical section.** Only the lock/increment/insert sit inside the transaction; payload
  validation and permission checks run before `BEGIN`, totals are computed before allocation.

### 3.2 Rendering

```text
render(prefix, serial, padding, padZeros):
  s = padZeros ? str_pad(serial, padding, '0', LEFT) : strval(serial)
  return prefix + s          # prefix may embed {FY}; no separator is added implicitly
```

`prefix` is stored fully rendered per year (for example `INV/2026-27/`), so changing the FY is a data
change, not string logic at allocation time. `serial` beyond `padding` keeps every digit (never truncate);
if the rendered length would exceed 16 for a tax document, allocation is refused with
`NUMBER_FORMAT_EXCEEDS_LIMIT` and the settings screen previews the failure before it can happen.

### 3.3 Failure matrix

| Failure | Effect on serial | Client sees |
|---|---|---|
| Validation/permission fails before `BEGIN` | untouched | 4xx + reason |
| Deadlock / lock timeout on the sequence row | untouched (txn retried once) | retry, then 503 |
| Exception after increment, before commit | rolled back → untouched | 5xx; client resolves via write status |
| Kill -9 of the PHP worker mid-txn | MySQL rolls back → untouched | client resolves via write status |
| Duplicate idempotency key | not re-allocated | original document + number |
| FY boundary moved into a locked year | untouched | `FINANCIAL_YEAR_LOCKED` |
| Back-dated below last number | untouched | `DATE_BEFORE_LAST_DOCUMENT` or override path |

### 3.4 Cancellation and voids

Cancelling updates the document status **and** `document_numbers.status='cancelled'`; the serial is not
returned to the pool. A void is only for a serial written to the registry **without** a live document
(a failed race where the doc row was deleted is impossible by design; voids cover legacy/manual imports).
The daily gap command walks `serial` from `start_number` to `next_number-1` and compares against
`document_numbers`; every hole is reported with the last issuer and time.

---

## 4. Live write pipeline

### 4.1 Command envelope

```ts
interface Command<T> {
  key: string;              // UUID v4, generated once per operator action
  kind: CommandKind;        // 'invoice.create' | 'return.sales' | 'purchase.create' | ...
  payload: T;
  baseVersion?: number;     // master edits only (phase 2 uses it for merge)
}
```

The till stores the envelope in memory (and the open cart in a draft) and calls exactly one door.

### 4.2 Write state machine

```
 idle ──operator action──► sending ──2xx──► saved (render canonical)
                             │  ▲
                     timeout │  │ retry same key (same payload hash)
                             ▼  │
                          resolving ──saved──► saved
                             │  └──not_saved──► sending
                             │  └──in_progress──► resolving (backoff, deadline)
                             ▼ deadline
                          needs_attention (listed in ONL-010)
```

Rules:
- `sending` → on any transport error or timeout, go to `resolving`, never straight to retry.
- `resolving` polls `GET /api/writes/{key}` at 0.5 s, 1 s, 2 s, 4 s, 8 s (cap), total ≤ 60 s, then
  `needs_attention`.
- `saved` renders the server's response; the cart clears only on `saved`.
- A second operator action while `sending`/`resolving` for the same cart is refused with "saving…".
- `not_saved` retries the identical key and payload hash; a body change under the same key is a client bug
  and the server answers 409.

### 4.3 Server-side ledger

`IdempotencyLedger` (extended):
1. `INSERT ... status='processing', request_hash=?` — unique `(store_id,key)`; a duplicate insert means
   concurrent replay → wait/return in-progress.
2. On success, store `response`, `document_table/id/number`, `outcome='saved'`.
3. On validation failure, store the refusal with `outcome='not_saved'` (so a retry replays the same
   refusal rather than re-running side effects).
4. On exception, delete the row (today) — **change:** keep it as `outcome='in_progress'` with
   `processing_started_at`, so the status endpoint can answer honestly.
5. Reaper: rows `in_progress` older than 2 minutes are reaped; status then answers from document
   existence (`document_table/id` set ⇒ saved, else not_saved).

A dedicated `X-Idempotency-Key` header is required on every live door; the legacy body fields
(`idempotency_key`, `external_id`) are accepted but normalised into the same ledger.

### 4.4 Uncertain-save endpoint

```
GET /api/writes/{key}
  200 { status: 'saved',        document: { kind, id, number, state } }
  200 { status: 'not_saved',    reason }
  200 { status: 'in_progress',  started_at }
```

Scoped to the calling store; a key belonging to another store answers 404 (never leaks).

---

## 5. Till changes

### 5.1 Data-access seam (`frontend/src/lib/data/`)

| Module | Replaces | Notes |
|---|---|---|
| `serverDocuments.ts` | direct `posSalesReturnService`, purchase posting, etc. | one function per command kind; takes `Command<T>` |
| `serverMasters.ts` | `productsStore` writes, party/salesperson writes | reads go through `serverSearch` or cache |
| `serverSearch.ts` | `searchProducts` local authority | products/parties/salespeople; latency instrumented |
| `serverDrafts.ts` | in-memory holds + `distributedHeldBillService` | drafts + held bills |
| `writeResolver.ts` | new | the state machine of §4.2 |
| `serverHealth.ts` | heartbeat in `onlineTransactionService` | latency, drops, last bill/error |
| `cache.ts` (optional) | `sqliteStorage` FTS + tables | read-only, feed-driven; gated by ADR 0004 |

Phase 2 adds `offlineDocuments.ts`, `syncQueue.ts`, `offlineAuth.ts` behind the same interfaces; the
screens do not change.

### 5.2 What is deleted from phase 1 (moved, not lost)

| Deleted | Where it lives after |
|---|---|
| `onlineTransactionService` offline fallback, lease, `offline_durable_queue` write | phase2-offline.md P2-2/P2-3 |
| `counterSequenceService` (takeLeasedNumber, blocks, leaseStatus) | P2-3 |
| `syncQueueService`, `queueV2*`, `recoverAfterRestart` | P2-2 |
| `offlineStaffVault`, `staffCryptoService`, `/staff/offline-cache` | P2-4 |
| `counterLockingService` local hash verify, `counterGraceService` | P2-4 |
| `syncOrchestrator` boot/pull phases for business data | P2-1 (cache refresh replaces it in phase 1) |
| `syncConflictStore`, `conflictResolver`, `SyncCentrePage` queue/conflict tabs | P2-2/P2-5; phase 1 shows ONL-010 |
| `lan/*`, `StoreGatewayPage` | P2-6 |
| Local business tables (invoices, products, stock, parties, FTS) | P2-1; phase 1 keeps only `app_settings` + cache (if chosen) |

`frontend/src-tauri` keeps: secure token store, printer bridge, updater, window/device info. Its SQLite
plugin is retained only if the optional cache is adopted.

### 5.3 Screens

- **Connection** — one store (`connectionStore`) fed by `serverHealth`; three states with measured
  latency; banner component is full-width, non-modal, and only greys out server-dependent buttons.
- **POS** — cart is screen state; a debounced draft writer targets `/api/drafts`; finalize goes through
  `writeResolver`; success renders the server invoice (number, totals, tax, stock effect).
- **Held bills** — list from server, claim via server, respect `held_bill_recall_scope`.
- **Failed and uncertain saves** — new page replacing the sync-centre queue tab; actions retry (same key)
  or open the resolved document.
- **Search** — async with cache overlay if adopted; always shows a freshness marker when serving cache.

### 5.4 Search decision (ADR 0004)

1. Build the benchmark corpus (100k products, 20k parties, 2k salespeople) and a latency harness that hits
   the real endpoint over the store's link profile (LAN and 4G).
2. Measure p50/p95; if p95 < 100 ms, **no cache**; ship server search only.
3. If p95 ≥ 100 ms, ship the read-only cache: full snapshot on first login, incremental by
   `(id, version)` changed-since, live notice channel to wake a refresh; search hits cache, save
   revalidates on the server.
4. Record the measurement and the decision in `specs/adr/0004-search-and-read-cache.md`.

---

## 6. Admin panel changes

| Screen | Delta |
|---|---|
| Counters | Columns: connected (age), latency, last bill time/number, last salesperson, last error, uncertain saves. Remove offline-since/periods and unsynced counts (phase 2). "Blocks" column and per-counter series editor removed. |
| New: Counter health | DEV-002 timeline (drops, failed requests, uncertain resolutions) from `counter_connection_events`. |
| New: Failed and uncertain saves | DEV-003 list with resolve. |
| New: Numbering | SET-001 series editor with live preview and 16-char guard; current/last numbers; gap report; audit; void with reason. |
| Settings | Sequence half removed; links to Numbering. Held-bill recall scope added. |
| Sync centre | Queue/conflicts tabs removed; diagnostics now measured (SYN-004); resync tab only when cache enabled. |
| Devices | Per-counter suffix/width/pad editor removed. |

---

## 7. Server implementation map

| Area | Files |
|---|---|
| Numbering | new `app/Services/DocumentNumbering/NumberAllocator.php`, `SequenceRepository.php`, `NumberFormatter.php`, `FinancialYear.php`; replace `CounterSequenceService` call sites in `InvoiceController`, `AdminTransactionController`, `PurchaseController`, stock controllers |
| Ledger + status | extend `app/Services/Sync/IdempotencyLedger.php`; new `app/Http/Controllers/Api/WriteStatusController.php`; middleware `RequireIdempotencyKey` applied to every live door |
| Live doors | new counter-authenticated methods: `SalesReturnController`, `PurchaseReturnController`, `QuotationController` (draft/issue), `CustomerPaymentController`, `SupplierPaymentController`; extend `StockAdjustmentController`, `StockTransferController` to allocate server numbers |
| Drafts & holds | new `DraftController`, rewrite `HeldBillController::claim` with `lockForUpdate` + scope |
| Search | new `SearchController` with `products|parties|salespeople`, indexed queries, instruments timings |
| Health | extend `DeviceSessionController` heartbeat; new `CounterHealthController` (admin); `CounterConnectionEvent` model + listener |
| Admin | `AdminNumberingController`, `AdminWriteController`, `AdminCounterHealthController`; trim `AdminSyncController` diagnostics |
| Removing | routes for `/api/counter/sequences*`, `/admin/counters/{id}/sequence`, `/counter/unlock/offline-cache`, `/staff/offline-cache`; `CounterSequenceService` lease/adoption methods (keep a read-only adapter for the migration command, then delete) |
| Migration | new commands `numbering:dry-run`, `numbering:migrate`, `numbering:gaps`, `offline:flush-check` |

---

## 8. Migration and rollout

### 8.1 One-time pre-switch

1. `offline:flush-check` on every active till: list queued offline documents, their lease numbers and
   whether the server has them; push or mark for manual handling; refuse the switch while any item is
   unresolved for a store being migrated.
2. `numbering:dry-run` per store/type/FY: highest existing serial (from `counter_sequences.next_number`
   and `max(serial)` in documents), proposed `start = highest + 1`, duplicates across counters, number
   length after re-rendering. **Writes nothing.**
3. Owner review of the report; duplicates stop the switch and are listed.

### 8.2 Switch

```
numbering:migrate --store=… --dry-run=false
  1. backfill document_numbers as legacy=1 for every existing document number (no re-render)
  2. for each (doc_type, FY): INSERT document_sequences(start = highest_existing + 1, next = start)
  3. run the duplicate scan; abort+rollback on any duplicate (store-wide, atomic)
  4. write the proof report: per type/FY, count, min, max, duplicate count = 0
  5. freeze counter_sequences (revoke lease endpoints by deploy)
```

Old numbers keep their text and status; the new sequence continues above them, so a store that reached
`C1-INV-1234` continues at `INV/2026-27/1235` only if the owner chooses the new prefix — the serial
continues, the prefix is the owner's new setting. The proof report is stored and shown in the admin
Numbering screen.

### 8.3 Deploy order

1. Backend: schema, numbering, ledger, doors, health (dark launched — live doors behind a feature flag,
   v1 paths still serving).
2. Backend data: dry-run, review, migrate, proofs.
3. Admin panel: numbering/health/uncertain screens; hide removed columns.
4. Till: release the online-only client with a minimum-version bump; the backend's version gate compels
   the update for billing.
5. Kill switch: until the canary store is clean for 7 days, `numbering.legacy_doors=true` keeps
   `/api/sync/push` document doors alive for stragglers; then disable and remove.
6. Tag `v3.0.0`; `v2.x` tills continue to work read-only against the new backend but cannot bill once
   below the minimum version.

### 8.4 Rollback

The migration is additive (new tables, new columns). Rollback = redeploy the previous backend image and
re-enable legacy doors; documents created under the new sequences remain valid and are still served. No
down-migration deletes numbers. The one-way step is the till update, which is compelled by the version gate
and reversible by raising the minimum back down and shipping the old client.

---

## 9. Performance budgets

| Path | Budget | Measurement |
|---|---|---|
| Invoice commit (server p95) | ≤ 300 ms at 1,000 documents/hour sustained | `NumberingPerfTest`, production telemetry |
| Save → confirmation (till p95) | ≤ 1,500 ms on 4G; ≤ 600 ms on LAN | `SaveConfirmationLatencyTest` |
| Product/party/salesperson search | p95 < 100 ms at the benchmark corpus | `SearchLatencyTest` (and ADR 0004) |
| Draft autosave | ≤ 200 ms server, debounce 2 s, never blocks typing | `DraftAutosaveTest` |
| Sequence lock hold | < 10 ms per allocation; 20-counter concurrency test shows no measurable queueing | `SequenceConcurrencyTest` |
| Write-status poll | ≤ 50 ms | `WriteStatusTest` |

Concurrency reference run: 20 counters × 1,000 invoices (plus 200 returns, 200 purchases) on MySQL 8,
`innodb_flush_log_at_trx_commit=1`; assert 20,000 distinct consecutive numbers in commit order, zero
duplicates, zero gaps, p99 commit ≤ 500 ms.

---

## 10. Test strategy

- **Test-first per task**, as in the CR house style: the named test is written and fails for the right
  reason before the code change.
- **Unit:** formatter, FY resolution, date/lock rules, state machine, banner logic.
- **Feature (PHP):** allocation, rollback, idempotent replay, status, every live door, admin numbering,
  gaps, migration, isolation, gates.
- **Concurrency:** MySQL-only suite (`PERF=1`/`MYSQL=1`), because SQLite `lockForUpdate` is a no-op.
- **Contract:** OpenAPI diff must show every new/removed endpoint; a route-scan test asserts no removed
  route is still registered and no live door lacks `RequireIdempotencyKey`.
- **Till:** Vitest/JSDOM for the seam, resolver, banner, drafts; a Playwright pass for the golden path
  (bill, timeout → resolve, reload draft, cross-counter hold, PIN lockout).
- **Repository scan:** `NoOfflinePathsScanTest` asserts no queue/lease/offline-cache code path remains in
  phase-1 builds (allow-list: `phase2/` folder and migration commands).

---

## 11. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Sequence row becomes a hotspot at high throughput | Critical section is a single indexed row update; measured at 20 counters; if needed, batch-free retry and `innodb_autoinc_lock_mode` review; numbers must not be pre-reserved per DOC-002 |
| Locked FY or back-dated saves surprise operators | Preview shows the resolved FY and number before finalize; explicit error codes; owner-configured FY start |
| Removing offline breaks stores with poor links | This is the CR's intent; ONL-002 keeps the typed bill on screen and ONL-003/004 prevent loss; rollout follows the canary and version gate |
| Legacy duplicate numbers block the switch | Dry-run first, owner resolution, no silent renumber; the switch is refused until the report is clean |
| Credential change regresses a counter | Server-only PINs; the admin can reset; lockout responses carry remaining attempts; tested end-to-end |
| Cache drift after adoption | Cache is disposable and version-checked; ONL-006 mandates server revalidation on save; drift repair is best-effort display only |
