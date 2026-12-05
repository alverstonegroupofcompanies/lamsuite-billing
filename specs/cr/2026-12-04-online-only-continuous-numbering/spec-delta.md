# Spec Delta — Online-only phase 1 and continuous store numbering

**CR:** 2026-12-04 · **Baseline:** v2.5.8 (`a9fe690`) · **Status:** DRAFT, awaiting approval
**Siblings:** [impact-analysis.md](impact-analysis.md) · [plan-delta.md](plan-delta.md) · [task-delta.md](task-delta.md)

Read this as the exact text to apply after approval. It adds two new families — `ONL-0xx` (phase-1 online
operation) and `DOC-0xx` (document numbering) — re-scopes `SYNC-0xx`/`SYN-0xx`, creates the DEV and SET
admin modules, and defines `specs/phase2-offline.md` as the complete home of everything moved out of
phase 1. No requirement is renumbered; every offline requirement keeps its ID in its new home.

---

## 1. Taxonomy and placement

| Concern | Today | Delta |
|---|---|---|
| Constitution | `P-STORE-SCOPE`, `P-SYNC-DELTA` | **new `P-ONLINE-ONLY` (8 rules)** and **new `P-DOC-NUMBER` (12 rules)**; `P-SYNC-DELTA` R6/R7/R8/R9/R10 amended; `P-STORE-SCOPE` offline flow line moved |
| Operating model | `modules/sync-offline-lan.md` offline-first SYNC-001…007 | **new `modules/online-only.md` ONL-001…011**; sync module reduced to phase-1 feed contract |
| Numbering | `CounterSequenceService` CNT-014, no spec module | **new `modules/document-numbering.md` DOC-001…014** |
| Central admin — devices | no module file; behaviour in `admin-sync.md` and `DevicesPage` | **new `modules/admin-devices.md` DEV-001…004** |
| Central admin — settings | `CFG-001` sequence half + `SettingsPage` | **new `modules/admin-settings.md` SET-001…004**; `CFG-001` loses the sequence half |
| Central admin — sync | `admin-sync.md` SYN-001…005 | amended: SYN-001, SYN-002 (cache-only), SYN-003 → phase 2, SYN-004 replaced |
| Phase 2 | does not exist | **new `specs/phase2-offline.md`** containing every moved requirement with its ID |
| Plan / data model | `02-plan.md` §3 local schema, §7 delta sync | §3 replaced by the server data model + optional cache; §7 scoped to the cache |
| API contract | `openapi.yaml` v2.5 | new write-status, drafts, live doors, search, numbering and admin endpoints; leases/offline caches removed |
| Build prompt | `docs/ONLINE_FIRST_SYNC_SPECIFICATION.md` describes offline fallback | rewritten for phase 1; §2 preserved in `phase2-offline.md` |
| Traceability | SYNC/SYN rows | ONL/DOC/DEV/SET rows added; SYNC/SYN re-statused |

**ID rules.** `ONL` = phase-1 operating contract. `DOC` = numbering. `DEV` = admin device/counter surface.
`SET` = admin settings. `SYN` stays the admin-sync surface. `SYNC-1xx` stays the feed/cache protocol.
Nothing is renumbered; moved requirements keep their original IDs in `phase2-offline.md`.

---

## 2. Constitution delta

### 2.1 New section — `P-ONLINE-ONLY` (insert after `P-STORE-SCOPE`)

Phase 1 is online-only. These are graded invariants; a test that fails is a release blocker.

| Rule | Statement | CI guard |
|---|---|---|
| **R1** | The server is the only writer of business data. Every create, change, cancel, issue and numbering of a sale, return, purchase, purchase return, quotation, receipt, payment, adjustment, transfer or master row happens through a server endpoint. The till holds no authoritative business row. | `OnlineOnlyWriteScanTest` (no local document write path outside the migration flush), `ServerDoorCoverageTest` (one live door per document type) |
| **R2** | The UI reports success only after the server's canonical reply, and then renders the server's document — its number, totals, tax and stock effect — not the locally computed draft. | `ServerFirstWriteTest`, `CanonicalReplyRenderTest` |
| **R3** | Every write carries a unique `Idempotency-Key`. A replay returns the original verdict and document; a status read (`GET /api/writes/{key}`) answers *saved / not saved / in progress*; no key ever creates two documents. | `IdempotencyEveryDoorTest`, `WriteStatusTest`, `DoubleSubmitTest` |
| **R4** | The local store holds only preferences/settings, the device token in OS secure storage, and an optional read-only performance cache. The cache never creates, changes, prices, numbers, allocates stock or authorises. | `LocalStoreInventoryTest` (no business tables), `CacheNeverWritesTest` |
| **R5** | Connection state is measured and shown (connected / slow / disconnected). Loss of connection shows a calm full-width banner, blocks only server-dependent actions, keeps the open cart, and retries with backoff until the link returns. | `ConnectionBannerTest`, `OfflineBlocksOnlyServerActionsTest` |
| **R6** | Counter unlock, approval, pharmacist and one-time PINs are verified only by the server. No credential hash leaves the server for a till to compare. | `PinServerOnlyTest`, `HashNeverServedTest` |
| **R7** | Billing is refused by the server and by the till when the store is suspended, the counter is revoked or locked, or the app version is below the store's minimum. | `SuspensionGateTest`, `CounterStatusGateTest`, `VersionGateTest` |
| **R8** | Held bills and drafts are server records with temporary ids; held bills consume no document number, and recall follows the store's `held_bill_recall_scope` (default store-wide) with an atomic claim. | `HeldBillServerRecordTest`, `HeldBillClaimRaceTest`, `DraftReloadTest` |

### 2.2 New section — `P-DOC-NUMBER` (insert after `P-ONLINE-ONLY`)

| Rule | Statement | CI guard |
|---|---|---|
| **R1** | One continuous sequence per **store**, per **document type**, per **financial year**, shared by every counter. The counter is recorded on the document but never affects its number. | `StoreSequenceOwnershipTest` |
| **R2** | The number is allocated inside the same database transaction that commits the document. A rollback, deadlock or process kill consumes no number. | `NumberRollbackTest`, `KillMidTransactionTest` |
| **R3** | Drafts, held bills, unissued quotations, carts and previews never take a document number; they use temporary ids/UUIDs. | `DraftConsumesNoNumberTest` |
| **R4** | Allocation locks the sequence row and increments it in a short serialized critical section, so concurrent counters receive consecutive numbers in commit order. | `SequenceConcurrencyTest` (20 counters × 1,000 documents, MySQL) |
| **R5** | Format is prefix + padded serial, configurable per store and document type (prefix, padding, start). Tax documents never exceed **16 characters**; the format is set before first use, previewed live, and refused rather than truncated at the limit. | `NumberFormatLengthTest`, `FormatPreviewTest` |
| **R6** | The serial restarts at 1 for each financial year on the store's configured start date (default 1 April). The financial year appears in the prefix, and each year has its own sequence row. | `FinancialYearRolloverTest` |
| **R7** | Prefix, padding and start are locked once the series has issued a document; later changes are forward-only, require a reason and are written to the series audit log. Past numbers are never re-rendered. | `SeriesLockTest`, `SeriesChangeAuditTest` |
| **R8** | A cancelled document keeps its number and shows as cancelled. Numbers are never reused, never reassigned and never deleted; corrections are credit notes or reversing entries. | `CancellationKeepsNumberTest`, `NeverReuseTest` |
| **R9** | The design creates no gaps. A daily report lists any missing serial with its likely cause and alerts the owner. An administrator-approved void of an unused number is recorded with a reason. | `GapDetectionTest`, `VoidNumberAuditTest` |
| **R10** | An idempotent retry returns the same document and number. Two stores have independent sequences. Counters and salespeople never change the sequence. Client-supplied numbers are never adopted for a new document. | `IdempotentSameNumberTest`, `StoreIsolationNumberingTest`, `ClientNumberNotAdoptedTest` |
| **R11** | The server stamps the document date/time in the store's time zone. Back-dating is bounded by period locks and the `numbering.backdate` permission; a document dated before the last document in the same series is refused unless an authorised override with a reason is recorded. | `StoreTimezoneStampTest`, `BackdateRefusedTest`, `BackdateOverrideAuditTest` |
| **R12** | The admin panel shows series settings per store and document type, the current number, the last document, the gap report and the series-change audit. Per-counter series, leased blocks and block "number health" do not exist. | `AdminNumberingSurfaceTest`, `NoCounterSeriesScanTest` |

### 2.3 `P-SYNC-DELTA` amendments

| Rule | Today | Phase 1 wording |
|---|---|---|
| R1–R5 | versions, change log, seq, tombstones, isolation | **unchanged** — the feed stays and serves the optional cache |
| **R6** | "Reads always come from the local DB, never from a network response directly." | **Amended:** documents and every decision (price, tax, stock, credit, permission, number) come from the server. If a read-only cache exists, it is non-authoritative and never used to price, number, allocate stock or authorise. Its pages apply atomically with their cursor. |
| **R7** | online writes server-first with a key | **Strengthened:** every live write door (invoices, returns, quotations, purchases, purchase returns, payments, adjustments, transfers, master edits) carries an `Idempotency-Key`; a failed response is resolved through the status endpoint before any retry. |
| **R8** | offline durable queue and verdicts | **Moved to phase 2** (unchanged text there). Phase 1 has no offline write queue. |
| **R9** | append-only merge; offline master merge rules | **Split:** append-only documents and stock-ledger authority stay in phase 1; field-level offline merge moves to phase 2. |
| **R10** | local data encrypted at rest | **Moved to phase 2** with the local business DB. Phase 1 keeps OS-secure device token storage. |
| **R11** | schema/app version refusal | **unchanged** and now also blocks billing through `P-ONLINE-ONLY` R7. |

### 2.4 `P-STORE-SCOPE` amendment

The flow line **"Offline tills"** (products created offline, waiting-to-sync state, conflicts to the sync
centre) moves to `phase2-offline.md` as **P2-OFF-01**. Phase 1 replaces it with: a till cannot create
products offline; a product created on a till is a server write with a key and a canonical reply.

---

## 3. New module — `specs/modules/online-only.md`

### [ONL-001] Server-authoritative save
- **Story:** As a cashier, the bill I print is the bill the server holds.
- **AC:**
  - **Given** any create/change/cancel of a sale, return, quotation issue, purchase, purchase return,
    receipt, payment, adjustment, transfer or master row,
  - **When** the operator confirms,
  - **Then** the client sends one request carrying a UUID `Idempotency-Key`, shows success only after the
    server's canonical reply, and renders the server's document (number, totals, tax, stock effect).
  - **Then** no local document is written as authoritative; the local store may only cache it for display.
  - **When** the server refuses (4xx/422), **Then** the refusal's reason and field errors are shown and
    nothing is reported as saved.

### [ONL-002] Connection state, banner and blocking
- **AC:**
  - **Then** the indicator is one of **connected** (measured latency), **slow** (> 800 ms), **disconnected**
    (probe failed), always from measurements, never a guess.
  - **When** the connection drops, **Then** a calm full-width banner reads **"No connection. Your bill is
    kept on screen. Reconnecting…"**, only server-dependent actions are blocked (finalize, hold, return,
    purchase post, payment, adjustment, transfer, master write, sign-in, unlock, approvals), and typing,
    scanning and cart editing continue.
  - **Then** probes retry with jittered exponential backoff (1 s → 30 s) and the app resumes automatically;
    a slow link is not treated as disconnected until a write or probe actually fails.
  - **Then** a failed write is not retried blindly — it is resolved first (ONL-004).

### [ONL-003] Drafts — never lose the bill being typed
- **AC:**
  - **Given** an open cart, **When** it changes, **Then** it is autosaved to the server as a draft
    (debounced, ≤ 2 s after the last change) with a temporary id and a monotonically increasing version;
    no invoice number is consumed.
  - **When** the app closes or crashes, **Then** the next start reloads the newest draft for that
    store/counter and restores the cart exactly (lines, quantities, discounts, customer, doctor/patient,
    payments in progress).
  - **When** the connection is down, **Then** the draft stays in memory, the banner says it is not yet
    saved, and a reconnect saves it before any other action.
  - **Then** drafts expire after the configured retention (default 7 days) and are removed after a
    successful save.

### [ONL-004] Uncertain saves resolve before retry
- **AC:**
  - **Given** a write that timed out, was aborted or lost its response,
  - **When** the client asks `GET /api/writes/{key}` (polled with backoff),
  - **Then** the answer is exactly one of **saved** (document type, id, number, status), **not saved**,
    or **in progress**.
  - **When** saved, **Then** the client shows that document and does not re-submit; **when** not saved,
    **Then** it retries the same key; **when** in progress, **Then** it keeps waiting (bounded, then
    resolves to saved/not saved).
  - **Then** a document is never created twice, and a bill is never silently lost.
  - **Then** the server reaps a `processing` ledger row older than the cutoff and the status read answers
    from the document's existence, so a process kill cannot leave a permanent "in progress".

### [ONL-005] Local store boundaries
- **AC:**
  - **Then** the till's local store contains only: app preferences/settings (shortcuts, printers, density,
    theme, connection/draft policy), the device token in OS secure storage, and — only if ONL-006 chooses
    it — a read-only performance cache.
  - **Then** there is no local invoice/product/stock/party/document table, no sync queue, no offline
    approval cache and no leased number state.
  - **Then** the cache is rebuilt from the change feed, carries a freshness marker, and can be deleted at
    any time without losing a document.

### [ONL-006] Search budget and optional read cache
- **AC:**
  - **Then** product, party and salesperson search answers in **< 100 ms p95** on the store's normal link
    against a benchmark corpus (100,000 products, 20,000 parties, 2,000 salespeople).
  - **Then** the latency of server search is measured first and recorded in **ADR 0004**.
  - **When** the target is missed, **Then** a read-only cache of the store's search data is kept, refreshed
    incrementally (changed-since) and by live notices; it serves suggestions only.
  - **Then** price, stock, tax, credit and permissions are revalidated by the server on every save; the
    cache is never used to create or change data.

### [ONL-007] Billing blocks
- **AC:**
  - **Given** a suspended store, a revoked or locked counter, or an app below the store's minimum version,
  - **When** billing is attempted, **Then** the server refuses and the till shows the reason; the server
    enforces the same rule regardless of the client.
  - **Then** reads that do not create business data may continue; no write is allowed.

### [ONL-008] Server-only credentials
- **AC:**
  - **Then** counter unlock, approval, pharmacist and one-time PINs are compared only on the server; the
    attempt count and lockout live server-side; the response carries the remaining attempts/lockout.
  - **Then** no endpoint returns a credential hash to a till, and the till keeps no credential cache or
    vault for these PINs.
  - **Then** an unreachable server means the locked action stays locked, never a local comparison.

### [ONL-009] Held bills
- **AC:**
  - **Then** a held bill is a server record with a temporary id, the holding counter, the cart payload,
    the item count, total and hold time; it consumes no document number.
  - **When** listed, **Then** held bills are read from the server (with a freshness marker) and can be
    claimed atomically by another counter of the same store unless `held_bill_recall_scope = counter`.
  - **Then** two counters cannot claim the same bill; the losing claim gets the winner's counter and time.
  - **Then** a recall restores the cart into the claiming counter's draft.

### [ONL-010] Failed and uncertain saves
- **AC:**
  - **Then** the till shows a "Failed and uncertain saves" list with, per item: document type, temporary
    id, reason, time, and outcome (**saved**, **not saved**, **retried**, **needs attention**).
  - **Then** nothing is dropped silently; a saved item links to the document, a not-saved item can be
    retried with the same key, and an unresolved item blocks closing the till's day cleanly.

### [ONL-011] No offline business operations
- **AC:**
  - **Then** with no connection, every business write (sale, return, purchase, purchase return, quotation
    issue, receipt, payment, adjustment, transfer, master change) is refused with the banner message and no
    local document is created.
  - **Then** the only permitted local work is editing the open cart/draft in memory and viewing cached
    read-only data.

---

## 4. New module — `specs/modules/document-numbering.md`

**Canonical document types** (`doc_type`): `sales_invoice`, `sales_return` (credit note),
`purchase_bill`, `purchase_return` (debit note), `quotation`, `customer_receipt`, `supplier_payment`,
`stock_adjustment`, `stock_transfer`. Aliases map to these (`credit_note` → `sales_return`,
`debit_note` → `purchase_return`, `receipt` → `customer_receipt`, `payment` → `supplier_payment`,
`adjustment` → `stock_adjustment`, `transfer` → `stock_transfer`). Quotations are numbered only when
issued (DOC-003).

### [DOC-001] One store sequence per type and year
- **AC:** Given two counters of one store billing at the same time, **Then** both draw from the same
  sequence; the counter is stored on the document but the number contains no counter identity and never
  depends on it. Two stores have independent sequences (DOC-010).

### [DOC-002] Allocation inside the committing transaction
- **AC:** Given a save, **When** the document is committed, **Then** the number is allocated in the same
  transaction; **When** the transaction rolls back or the process is killed before commit, **Then** the
  serial is not consumed and the next document receives it.

### [DOC-003] No numbers for non-documents
- **AC:** Given a draft, held bill, open cart, preview or unissued quotation, **Then** it carries a
  temporary id/UUID and no document number; issuing it allocates a number at that moment.

### [DOC-004] Serialized, ordered allocation
- **AC:** Given concurrent saves, **When** they commit, **Then** numbers are consecutive in commit order,
  with no duplicates and no gaps; the sequence row is locked for the increment only.

### [DOC-005] Format and the 16-character ceiling
- **AC:** Given a store's series settings (prefix, padding width, pad-zeros, start), **Then** the number is
  `prefix + padded serial`, the owner sees a live preview, and a tax document (invoice, credit note, debit
  note, purchase bill/return, receipt) is refused at settings save or at allocation if the rendered number
  would exceed **16 characters**. A serial that outgrows its padding keeps every digit and is never
  truncated; if that would break the ceiling, allocation is refused with a clear message.

### [DOC-006] Financial-year restart
- **AC:** Given the store's financial-year start (default 1 April), **When** the date crosses it, **Then**
  the serial restarts at the configured start for the new year, the prefix's financial-year part changes,
  and the previous year's series is frozen. A document dated into a previous year is governed by DOC-011.

### [DOC-007] Series lock and audited change
- **AC:** Given a series that has issued at least one document, **Then** prefix/padding/start cannot be
  changed as a routine edit; an authorised forward-only change (never re-rendering past numbers) requires
  a reason and is recorded in the series audit log with actor and time.

### [DOC-008] Cancellation
- **AC:** Given a cancelled invoice/credit note/debit note/purchase/return, **Then** it keeps its number
  and shows as cancelled; the serial is not reused or reassigned and the document row is not deleted;
  corrections are new credit notes or reversing entries.

### [DOC-009] No gaps, daily report, void with reason
- **AC:** Then the design creates no gaps; a daily command compares each series' issued registry against
  its expected serial range, lists any missing serial with the likely cause and alerts the owner through
  the admin notification channel. An administrator may void an unused serial only with a reason; the void
  is recorded and the gap report shows it as explained.

### [DOC-010] Idempotency, isolation, no counter effect
- **AC:** Given the same `Idempotency-Key`, **Then** the same document and number return. Two stores never
  share a sequence. Counters and salespeople never change a number. A client-supplied number is never
  adopted for a new document; the server's number is the one shown and printed.

### [DOC-011] Server time and back-dating
- **AC:** Then the server sets the document date (date) in the store's time zone and the issue time
  (timestamp); a document dated before the last committed document in the same series is refused unless
  the actor holds `numbering.backdate` and gives a reason, which is audited; a locked financial year or GST
  period refuses the document as it does today.

### [DOC-012] Admin surface
- **AC:** Then the panel shows, per store and document type: the series settings (locked/editable), the
  current number (next to be issued), the last issued document and number, the gap report, and the audit
  log of series changes and voids. The counters list shows no number blocks.

### [DOC-013] Removal of counter series and blocks
- **AC:** Then there are no per-counter series, leased blocks, block-exhaustion errors, block "number
  health", adoption/renumbering of client numbers, or per-counter series screens; the till requests no
  lease. The legacy table and controls are retired per the migration plan.

### [DOC-014] Migration from counter series
- **AC:** Given existing per-counter series with documents, **When** the migration runs, **Then** each new
  store sequence starts **above the highest existing serial** for that document type and financial year,
  every old number is left unchanged, and a report proves no duplicate number exists afterwards. A
  duplicate found in legacy data stops the switch and is listed for owner resolution; history is never
  renumbered silently.

---

## 5. Admin modules

### 5.1 New — `specs/modules/admin-devices.md` (DEV)

| ID | Requirement | AC summary |
|---|---|---|
| **DEV-001** | Counters list, phase-1 columns | Connected/disconnected from the heartbeat (with age), measured latency, last bill time and number, last salesperson, last error. Offline-period and unsynced-item columns are removed in phase 1. Blank, never zero, when never reported. |
| **DEV-002** | Connection health per counter | Recent drops/reconnects, failed requests, uncertain saves that were resolved, with times and reasons; sourced from heartbeats and the write ledger, never fabricated. |
| **DEV-003** | Failed and uncertain saves (admin) | A list across counters of writes that failed or were uncertain, with reason, counter, document type, outcome (saved / not saved / retried) and a resolve action; replaces the sync-centre queue/conflicts tabs. |
| **DEV-004** | Status enforcement visibility | Suspended store, revoked counter, locked counter and below-minimum version are shown with the reason and the time the server refused; the same state is enforced server-side on every write. |

### 5.2 Amendments — `specs/modules/admin-sync.md` (SYN)

| ID | Delta |
|---|---|
| **SYN-001** | Payload re-scoped to phase 1: heartbeat freshness, latency, last bill/salesperson/error, uncertain-write count; offline periods and unsynced counts move to phase 2. |
| **SYN-002** | Targeted resync applies **only while the optional read cache is enabled**; otherwise the requirement is inactive and the screen is absent. |
| **SYN-003** | Owner offline policy (grace, offline operations per role, document retention) **moves to phase 2**; phase 1 keeps only cache retention when a cache exists. |
| **SYN-004** | Diagnostics must be **measured**; the fabricated `rand(45,120)` latency is removed and replaced by the DEV-002 feed. |
| **SYN-005** | Feed operations (retention, compaction, epoch) stay; they serve the optional cache and phase 2. |

### 5.3 New — `specs/modules/admin-settings.md` (SET)

| ID | Requirement | AC summary |
|---|---|---|
| **SET-001** | Numbering policy per store and document type | Prefix, padding, start and financial-year start date; live preview; 16-character validation; saved by the owner; locked after first issue (DOC-005/007). |
| **SET-002** | Series change/void audit | Every series change and unused-number void requires a reason and appears in the audit log with actor/time. |
| **SET-003** | Held-bill recall scope | `held_bill_recall_scope = store | counter`, default `store`; the till and the claim endpoint both enforce it. |
| **SET-004** | Draft retention and connection policy | Draft retention days (default 7) and the slow/disconnected thresholds surfaced to the till; never a licence to write offline. |

---

## 6. Amendments to existing requirements

| ID | Amendment |
|---|---|
| **POS-001** | Lookup resolves from the server search (or the read-only cache when ONL-006 chooses one); the `< 30 ms` target applies to cache hits and barcode resolution; the save path is ONL-001. |
| **POS-006** | Held bills are server records (ONL-009), recalled across counters unless restricted; no number is consumed. |
| **POS-003/004/005/007** | Arithmetic unchanged. The engine still computes the preview; the server's canonical totals replace it on success. |
| **RET-001** | A sales return is posted through a counter-authenticated server door with a server-assigned credit-note number; the till no longer writes a local credit note. |
| **RET-002** | An issued quotation takes a quotation-series number at issue; an unissued quotation is a draft with a temporary id. Conversion creates a new invoice with its own number. |
| **PUR-001** | The server assigns `document_number`; `supplier_invoice_no` stays exactly as the supplier billed; the client never supplies the store's document number. |
| **PUR-003** | Purchase returns/debit notes take a server number from the purchase-return series. |
| **PUR-017 / SYNC-007** | Charge parity still required; charges travel inside the document save, not a queue entry. |
| **STK-001** | Stock ledger is written server-side in the document transaction; the till never posts a local ledger entry. |
| **STK-004** | Transfers take a server number from the transfer series. |
| **SEC-001** | Staff sign-in is server-verified; the offline hash cache and vault are removed in phase 1 (restored in phase 2 with offline mode). |
| **SEC-003** | Idle lock and lockout remain; counter unlock is server-verified (ONL-008). |
| **CFG-001** | The sequence half is replaced by SET-001; store profile, tax mode and menu visibility stay. |
| **NFR-OFF-01** | Retired for phase 1; preserved in `phase2-offline.md` as P2-NFR-01. |
| **NFR-PERF-01** | Amended: `< 30 ms` line entry from the server-confirmed document/cache; search target moves to NFR-PERF-02. |
| **NFR-ONL-01** (new) | Online-only operation is the phase-1 contract; every business write requires the server. |
| **NFR-PERF-02** (new) | Product/party/salesperson search p95 < 100 ms at the ONL-006 corpus. |
| **NFR-PERF-03** (new) | Save-to-confirmation p95 ≤ 1,500 ms end-to-end, server processing p95 ≤ 300 ms, p99 ≤ 3,000 ms. |
| **SYNC-001/002/004** | Offline halves move to phase 2; the online halves remain as SYNC-106 and are strengthened by ONL-001/004. |
| **SYNC-005/006** | LAN sharing and local backup/restore move to phase 2; server backups stay. |
| **SYNC-101…106, 110 (gate), 111 (status), 112 (efficiency), 113 (isolation)** | Stay for the optional cache and phase 2; SYNC-111's wording changes from queue counts to connection/uncertain-save status in phase 1. |
| **SYNC-107, 108 (queue half), 109, 114** | Move to phase 2 unchanged. |

---

## 7. `specs/phase2-offline.md` — content map (complete, IDs preserved)

The new file opens with: *"Phase 2 re-attaches an offline engine to the phase-1 online-only client. Nothing
here is active in phase 1. Extension points already kept in phase 1: the data-access seam, idempotent
command keys, server-issued numbers, versioned records and the change feed."*

| Section | Contents (IDs) |
|---|---|
| P2-1 Local database & encryption | SYNC-001 (offline half), SYNC-104, SYNC-114 / P-SYNC-DELTA R10; local schema from `02-plan.md` §3; key recovery |
| P2-2 Offline queue & verdicts | SYNC-002 (offline half), SYNC-107, SYNC-108, P-SYNC-DELTA R8; durability, ordering, `accepted/duplicate/rejected/conflict`, till Sync centre |
| P2-3 Offline numbering | CNT-014 counter series, leased blocks (`DEFAULT_BLOCK_SIZE`, block health, exhaustion), adoption/renumbering, temporary-number markers |
| P2-4 Offline staff & credentials | `SEC-001` offline cache, offline staff vault, counter unlock cached hash (`CounterUnlockController::offlineCache`), grace (`CNT-011`), offline approvals policy |
| P2-5 Conflicts | SYNC-109 / P-SYNC-DELTA R9 offline half; field-level master merge, duplicate barcode merge, deleted-on-server |
| P2-6 LAN & local backup | SYNC-005, SYNC-006, LAN server/peer/discovery, `StoreGatewayPage`; local encrypted snapshots |
| P2-7 Policy & visibility | SYN-003 owner offline policy, offline periods and unsynced counts in the counters list, Sync centre tabs |
| P2-8 Operating doc | `docs/ONLINE_FIRST_SYNC_SPECIFICATION.md` §2 (offline fallback, tiers) preserved verbatim with a phase-2 banner |
| P2-9 Re-attachment contract | Where phase 2 plugs into the phase-1 seam: repository implementations, command envelope, number lease protocol (server-issued blocks), change-feed cursors, version gate |

---

## 8. API contract delta (`specs/api/openapi.yaml`)

**New — till (`counter.auth`):**

| Endpoint | Purpose | Requirements |
|---|---|---|
| `GET /api/writes/{key}` | Write status: `saved` (document type/id/number/status) / `not_saved` / `in_progress` | ONL-004 |
| `PUT /api/drafts/{id}` · `GET /api/drafts` · `GET /api/drafts/{id}` · `DELETE /api/drafts/{id}` | Server drafts with version and temp id | ONL-003 |
| `POST /api/returns/sales` | Live sales return / credit note | ONL-001, RET-001, DOC-002 |
| `POST /api/returns/purchase` | Live purchase return / debit note | ONL-001, PUR-003, DOC-002 |
| `POST /api/quotations` · `POST /api/quotations/{id}/issue` | Draft and issue a quotation | RET-002, DOC-003 |
| `POST /api/payments/customer` · `POST /api/payments/supplier` | Receipts and payments | ONL-001, DOC-001 |
| `GET /api/search/products` · `/parties` · `/salespeople` | POS search shape | ONL-006 |
| `POST /api/device-sessions/heartbeat` (extended body) | Latency, last bill, last salesperson, last error, uncertain count | DEV-001/002 |
| `GET /api/held-bills` · `POST /api/held-bills` · `POST /api/held-bills/{id}/claim` (atomic; scope enforced) | Server held bills | ONL-009 |

**New — admin:**

| Endpoint | Purpose |
|---|---|
| `GET/PUT /api/admin/numbering/series` | Series settings per store + doc type (SET-001, DOC-005/007) |
| `GET /api/admin/numbering/gaps` | Gap report (DOC-009) |
| `GET /api/admin/numbering/audit` | Series change/void audit (DOC-007/009) |
| `POST /api/admin/numbering/void` | Void an unused serial with a reason (DOC-009) |
| `GET /api/admin/counters/{id}/health` | Connection health (DEV-002) |
| `GET /api/admin/writes/uncertain` · `POST /api/admin/writes/{key}/resolve` | Failed/uncertain saves (DEV-003) |

**Changed:** `POST /api/invoices`, `POST /api/purchases`, `POST /api/stock/adjustments`,
`POST /api/stock/transfers` — require `Idempotency-Key`, ignore any client document number for new
documents, and return the canonical document with its server number and stock effect.
`GET /api/admin/counters` — phase-1 columns.

**Removed from phase 1:** `GET/POST /api/counter/sequences*` (lease), `PUT /api/admin/counters/{id}/sequence`,
`GET /api/counter/unlock/offline-cache`, `GET /api/staff/offline-cache`. **Deprecated (kept for the one-time
migration only):** `/api/sync/push/*` document doors.

---

## 9. Data model delta

```sql
-- One row per store, document type and financial year.
document_sequences (
  id, store_id, doc_type, financial_year, prefix, padding, pad_zeros,
  start_number, next_number, locked_at NULL, version, timestamps,
  UNIQUE (store_id, doc_type, financial_year)
)

-- Every issued number, written in the same transaction as its document.
document_numbers (
  id, store_id, doc_type, financial_year, serial, number,
  document_table, document_id, document_date, issued_at,
  status ENUM('issued','cancelled','voided'),
  legacy BOOL DEFAULT 0, void_reason NULL, actor_id NULL, timestamps,
  UNIQUE (store_id, doc_type, financial_year, number),
  INDEX (document_table, document_id), INDEX (store_id, doc_type, issued_at)
)

document_sequence_changes (
  id, store_id, doc_type, financial_year, changed_fields JSON,
  reason, actor_id, created_at
)

-- Open cart / purchase / return drafts. Temporary ids only.
document_drafts (
  id CHAR(36) PK, store_id, counter_id NULL, kind, payload JSON,
  version, updated_at, expires_at, INDEX (store_id, counter_id, kind)
)

-- Connection health (pruned to 30 days) and write outcomes.
counter_connection_events (
  id, store_id, counter_id, kind ('disconnect','reconnect','request_failed','uncertain_resolved'),
  detail JSON, occurred_at, INDEX (store_id, counter_id, occurred_at)
)
```

`sync_idempotency_keys` gains `outcome` (`saved|not_saved|in_progress`), `document_table`,
`document_id`, `document_number`, `status` already exists. Document tables gain the numeric part where
missing (adjustment headers, payment headers) and a unique `(store_id, number)` index **only after** the
migration duplicate report passes.

`stores`/`company_settings` keys: `numbering.{doc_type}.{prefix,padding,pad_zeros,start}`,
`numbering.financial_year_start` (month/day), `held_bill_recall_scope`, `drafts.retention_days`.
`financial_years.start_date` remains the authority for the FY boundary and lock.

---

## 10. Traceability delta

Rows to **add**: `ONL-001…011`, `DOC-001…014`, `DEV-001…004`, `SET-001…004`, `NFR-ONL-01`,
`NFR-PERF-02`, `NFR-PERF-03`, constitution rules `P-ONLINE-ONLY R1–R8`, `P-DOC-NUMBER R1–R12`,
`P2-OFF-01`, and the phase-2 row block.

Rows to **re-status**: `SYNC-001`, `SYNC-002`, `SYNC-004`, `SYNC-005`, `SYNC-006` (offline halves →
phase 2; online halves → ONL/DOC tests), `SYNC-107…114` (phase 2), `SYN-001…005`, `POS-001`, `POS-006`,
`RET-001`, `RET-002`, `PUR-001`, `PUR-003`, `STK-001`, `STK-004`, `SEC-001`, `SEC-003`, `CFG-001`,
`NFR-OFF-01`.

---

## 11. Documents to update when this delta is applied

`specs/constitution.md` (§2), `specs/01-overview.md` (goal 1, ID table, NFRs),
`specs/02-plan.md` (§3 local schema → phase-1 server model + optional cache; §7 scope),
`specs/03-tasks.md` (phase-1 tasks), `specs/traceability.md`, `specs/modules/pos-billing.md`,
`purchase-management.md`, `inventory-stock.md`, `auth-security-settings.md`, `sync-offline-lan.md`,
`admin-sync.md`, new `online-only.md`, `document-numbering.md`, `admin-devices.md`, `admin-settings.md`,
new `specs/phase2-offline.md`, `specs/api/openapi.yaml`, `docs/ONLINE_FIRST_SYNC_SPECIFICATION.md`,
`docs/REMOTE_COUNTER_SETUP_GUIDE.md` (number/lease language), `README.md`, `CHANGELOG.md`.

**Non-goals of this delta:** no e-invoice/GSP work, no change to GST arithmetic, no new report, no
reintroduction of offline billing in phase 1.
