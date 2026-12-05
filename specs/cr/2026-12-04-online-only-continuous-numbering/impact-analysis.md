# Impact Analysis — Phase 1 becomes online-only; document numbers become one continuous store sequence

**Change request date:** 2026-12-04
**Baseline:** `main` @ `a9fe690` (v2.5.8)
**Status:** DRAFT — no application code written. Awaiting owner approval of this package.
**Siblings:** [spec-delta.md](spec-delta.md) · [plan-delta.md](plan-delta.md) · [task-delta.md](task-delta.md)

---

## 1. What the CR asks for, in one paragraph

Phase 1 stops pretending the till can work alone. The server becomes the only place business data is
created, changed and numbered; every save is a server call that must be confirmed before the screen says
"saved", an idempotency key makes a timed-out save answerable, and a full-width connection banner plus a
server-side draft keep the bill on screen while the link recovers. The local business database, the sync
queue, leased number blocks, offline staff/PIN caches, offline grace and offline conflict handling leave
phase 1 — the design is preserved verbatim in `specs/phase2-offline.md` with its IDs. Invoice and every
other document number becomes one continuous sequence per store, per document type, per financial year,
allocated inside the transaction that commits the document, shared by every counter, never consumed by a
draft or a held bill, never reused after a cancellation, and never gapped. The admin panel replaces the
sync centre with a failed/uncertain-saves list and per-counter connection health, and the counters list
stops showing offline periods and unsynced counts in favour of heartbeat, latency, last bill, last
salesperson and last error.

**This is not a feature patch.** It removes the architecture the till was built on (local-first reads,
offline writes, counter-owned numbering) and replaces it with a client/server architecture. The phrase
"keep clean extension points" is load-bearing: the change feed, versioned records, idempotent commands
and the data-access seam stay, so phase 2 re-attaches an offline engine instead of a rewrite.

---

## 2. Evidence basis

Read end-to-end or by section:

- Specs: [constitution.md](../../constitution.md), [01-overview.md](../../01-overview.md),
  [02-plan.md](../../02-plan.md) §3/§6/§7, [03-tasks.md](../../03-tasks.md),
  [traceability.md](../../traceability.md), [modules/sync-offline-lan.md](../../modules/sync-offline-lan.md),
  [modules/pos-billing.md](../../modules/pos-billing.md),
  [modules/purchase-management.md](../../modules/purchase-management.md),
  [modules/admin-sync.md](../../modules/admin-sync.md),
  [modules/auth-security-settings.md](../../modules/auth-security-settings.md),
  [api/openapi.yaml](../../api/openapi.yaml), [docs/ONLINE_FIRST_SYNC_SPECIFICATION.md](../../../docs/ONLINE_FIRST_SYNC_SPECIFICATION.md).
- Server: `CounterSequenceService.php` (whole file), `InvoiceController.php` (store path),
  `PurchaseController.php`, `StockController.php`, `HeldBillController.php`, `CounterUnlockController.php`,
  `CounterController.php`, `AdminCounterController.php`, `AdminTransactionController.php`,
  `SyncController.php` (renumbering + push), `SyncPushV2Controller.php`, `IdempotencyLedger.php`,
  `ProductController.php`, `AdminSyncController.php`, `DeviceSessionController.php`,
  `SyncVersionGate.php`, `App\Models\Counter.php`; migrations `2026_10_01_000003`,
  `2026_10_01_000004` (`financial_years`), `2026_10_18_233917`, `2026_11_22_110001`,
  `2026_11_29_100200`, `2026_11_29_100300`; routes `backend/routes/api.php`.
- Till: `onlineTransactionService.ts`, `counterSequenceService.ts`, `storeDeviceService.ts`,
  `syncQueueService.ts`, `queueV2.ts`, `queueV2Drain.ts`, `syncRuntime.ts`, `counterSyncRuntime.ts`,
  `staffAuthService.ts`, `offlineStaffVault.ts`, `counterLockingService.ts`, `counterGraceService.ts`,
  `offlineCapabilityGuard.ts`, `syncConflictStore.ts`, `readOnlyMode.ts`, `distributedHeldBillService.ts`,
  `billingTenderService.ts`, `sqliteStorage.ts`, `posSalesReturnService.ts`, `purchaseService.ts`,
  `ProductController` consumers (`productsStore.ts`), `LAN/*`, `pages/SyncCentrePage.tsx`,
  `components/sync/SyncStatusBadge.tsx`, `components/Layout.tsx`, `pages/PosBillingPage.tsx`.
- Admin: `CountersPage.tsx`, `DevicesPage.tsx`, `SyncCenterPage.tsx`, `SettingsPage.tsx`,
  `components/CounterSyncHealthTable.tsx`.

---

## 3. Headline

| CR part | Existing today | Verdict | Size |
|---|---|---|---|
| **D1 Server-authoritative writes** | Only `POST /api/invoices` is a true live document write. Purchases, returns, quotations, payments, adjustments and transfers are created on the till and ingested later (or only exist on admin routes). | **Rework + missing doors** | 2–3 weeks |
| **D2 Continuous numbering** | Counter-owned series (`counter_sequences`), per-counter prefixes, leased blocks of 50, client numbers adopted/replaced, three additional server-side generators in the admin controller. | **Replace** | 2 weeks |
| **D3 Uncertain saves** | `sync_idempotency_keys` exists and is enforced **only** on `/api/sync/push`; `POST /api/invoices` dedupes on `external_id` by hand. No status endpoint, no write log. | **Extend + new contract** | 1–2 weeks |
| **D4 Connection UX, drafts, held bills** | Latency heartbeat + offline fallback exist; the banner is a sync pill; held bills are already server rows but also cached locally; the open cart is **memory only**; no server drafts. | **Rework + new draft store** | 2 weeks |
| **D5 Remove local business DB** | 103 non-test files make ≈630 `sqliteStorage` read/write calls; products/parties/batches/stock/documents/invoices/reports all read locally. | **Largest item** | 3–4 weeks |
| **D6 PINs server-only** | Approvals and pharmacist PINs are server-verified; **counter unlock** and **staff sign-in** fall back to a locally verified bcrypt hash served by the API (`/api/counter/unlock/offline-cache`, `/api/staff/offline-cache`). | **Remove local path** | 1 week |
| **D7 Admin panel** | Counters list exposes offline periods + unsynced count, no latency/last error; Sync centre has queue/conflicts/counters/diagnostics; diagnostics latency is `rand(45,120)`. | **Rework** | 1–1.5 weeks |
| **D8 Migration** | Per-counter series with live data; no store series; tills may hold queues. | **New commands + one-time till flow** | 1.5–2 weeks |
| **D9 Docs/specs** | Constitution has no online-only or numbering section; `phase2-offline.md` does not exist. | **New + amendments** | 1 week |

**Indicative effort:** 8–12 engineering weeks for one experienced full-stack developer, with the
read-model change (D5) and the concurrency/migration proof (D8) on the critical path. The release is
breaking and should be cut as **v3.0.0**, not a patch.

---

## 4. Current state in detail

### 4.1 Numbering is counter-owned, not store-owned

`CounterSequenceService` opens with the rule it enforces: *"document number series are owned by the
counter, not the device and not the store"* (`backend/app/Services/CounterSequenceService.php:11-18`).
The table is keyed `unique(counter_id, doc_type, financial_year)`
(`2026_10_18_233917_create_counters_and_remote_sync_tables.php:43-57`), every counter is seeded all seven
canonical types at `1001` (`CounterSequenceService.php:221-239`), and the prefix is
`{counter_code}-{TAIL}` (`:97-100`).

- **Leasing.** `lease()` hands a counter a block of 50 (`DEFAULT_BLOCK_SIZE`, `:53-55`, `:317-356`) and
  the till takes numbers from it while dark (`frontend/src/lib/auth/counterSequenceService.ts:315-455`).
- **Adoption/replacement.** A live bill's client number is kept only if it is on this counter's own series
  and not already filed; otherwise the counter issues the next number (`numberLiveDocument`,
  `CounterSequenceService.php:446-478`). Synced documents are adopted or renumbered
  (`resolve()`, `:392-420`), and the push response reports `renumberings[]`
  (`SyncController.php:140-155`).
- **Assignment is already inside the invoice transaction** for the live path:
  `DB::transaction` starts at `InvoiceController.php:486`, the FY is computed at `:502`, the number is
  issued at `:517-518`, and the invoice row is inserted later in the same closure. **That property is
  worth keeping; the ownership is not.**
- **Four other numbering paths exist outside the service:**
  - till purchase numbering (`frontend/src/lib/purchases/purchaseService.ts:209-240`);
  - till purchase-return numbering (`purchaseReturnService.ts:113-123`);
  - till quotation numbering (`posSalesReturnService.ts:339`) and the store-level generator
    (`companySettingsService.ts:1791-1870`);
  - admin-side `nextCreditNoteNumber` / `nextInvoiceNumber` / `nextQuotationNumber`
    (`AdminTransactionController.php:413,688,841`).
  The server stores **three names** on a purchase (`document_number`, `supplier_invoice_no`,
  `invoice_number`; migration `2026_11_22_110001`), which is the right model for a store sequence, but the
  till supplies all three today.
- **No authoritative registry.** `invoices.invoice_number` is indexed, not unique
  (`2026_10_01_000003_create_transactions_tables.php:17,44`); duplicates can exist and there is no table
  that lists every issued number. Gap detection is a dry-run command
  (`AuditG4NumberingCommand`) that reconstructs ranges per counter.

### 4.2 Only one document type has a full live write door

| Document | Till path today | Server door | Server numbers it? |
|---|---|---|---|
| Sales invoice | Online-first `POST /api/invoices`, offline fallback | `POST /api/invoices` | Yes (counter series) |
| Sales return / credit note | Written locally as `module_key=credit_note`, pushed later (`posSalesReturnService.ts:193`) | Admin `POST /admin/returns/sales` only | Admin helper `nextCreditNoteNumber` |
| Quotation | Written locally as `module_key=quotation`, pushed later (`:375`) | Admin `POST /admin/quotations` only | Admin helper `nextQuotationNumber` |
| Purchase bill | Written locally, pushed via sync (`SyncController` purchase ingest) | `POST /api/purchases` | No — client sends `invoice_number` |
| Purchase return / debit note | Local + sync, same purchases table with `module_key` (`SyncController.php:2165`) | Admin `POST /admin/returns/purchase` | No |
| Stock adjustment | Local + sync | `POST /api/stock/adjustments` | No number on the header |
| Stock transfer | Local + sync | `POST /api/stock/transfers` | Client supplies `transfer_number` |
| Customer receipt / supplier payment | Local + sync | Admin `POST /admin/payments/*` only | No |

Consequence: **online-only requires new counter-authenticated live doors for returns, quotations,
payments, adjustments and transfers, plus server numbering on every one of them.** Today a till that
cannot reach the server can still create most of these; after this CR it cannot.

### 4.3 The till is still offline-first underneath

- `onlineTransactionService.submitAuthoritativeInvoice` tries the server for 6 s and then **falls back to
  an offline bill** (`:366-452`), leasing a number from the counter block and refusing to bill when the
  block is spent (`:461-488`). It writes an `offline_durable_queue` row before local success (`:664`).
- The queue (`syncQueueService.ts`, `queueV2.ts`, `queueV2Drain.ts`, `syncRuntime.ts`,
  `counterSyncRuntime.ts`) is durable, ordered, retried and started from `App.tsx:42`.
- Offline staff sign-in caches bcrypt hashes in an encrypted local vault
  (`staffAuthService.ts:160-190,505-532`, `offlineStaffVault.ts`), and the counter's idle-lock PIN is
  verified locally against a cached hash (`counterLockingService.ts:1-27`) that the server **serves** as
  the bcrypt hash itself (`CounterUnlockController.php:63-85`). That is acceptable only while offline
  billing exists; CR part 1.8 forbids it.
- Offline grace (`counterGraceService.ts`), offline capability policy
  (`offlineCapabilityGuard.ts`), conflict store/resolver (`syncConflictStore.ts`,
  `ConflictResolverPanel.tsx`), LAN server/peer/discovery (`frontend/src/lib/lan/*`,
  `StoreGatewayPage.tsx`) all belong to the same offline engine.
- Local business storage is broad: `sqliteStorage.ts` declares invoices, items, products, batches, stock
  transactions, parties, held bills, quotations, purchase documents/drafts, counters, staff, sync
  cursors/versions/conflicts/runs, `offline_durable_queue`. **103 non-test files make ≈630 storage calls**
  (`grep` count of `sqliteStorage.findAll|findById|query|insertRecord|updateRecord`).
- Local reads are not a thin cache: product search, batch picker, party lookup, held bills, reports and
  invoice history all read SQLite. `productsStore.searchProducts` (`productsStore.ts:207`) is the POS
  search authority.

### 4.4 Uncertain saves have no answer path

- `IdempotencyLedger` (`backend/app/Services/Sync/IdempotencyLedger.php:22-105`) is sound: store-scoped
  key, request hash, replay, in-progress conflict, 30-day expiry. But it is wired **only** to
  `POST /api/sync/push` (`SyncPushV2Controller.php:36-43`). The live invoice door does a hand-rolled
  lookup by `external_id` (`InvoiceController.php:317-334`).
- There is **no endpoint that answers "what happened to key K?"**, and no server record of a write that
  timed out before it started. A client that loses the response has no safe way to distinguish "not
  saved" from "saved, response lost" except by re-submitting and hoping `external_id` matches.
- The ledger row is created **before** the document transaction and deleted on exception, but a process
  kill between row creation and commit leaves a `processing` row with no verdict and no reaper.

### 4.5 Approvals are server-side; two PIN paths are not

- Approval grants are always `POST /api/approvals/grant` (`approvalGateService.ts`), and pharmacist
  confirmation is server-side (`PharmacistGate` in `InvoiceController`). One-time approvals are
  server-issued. These already meet CR part 1.8.
- Counter unlock and staff sign-in do not. Both cache a credential hash locally and compare it when the
  server is unreachable. Removing offline billing removes the need for both caches.

### 4.6 Drafts and held bills

- Held bills already have a server table and endpoints (`held_bills`, `POST /api/held-bills`,
  `.../claim`, `DELETE`; `HeldBillController.php:29-140`) and broadcast claim events. But the till also
  keeps a local `distributed_held_bills` copy (`distributedHeldBillService.ts:24-67`), the claim path is a
  read-then-update without a row lock (two counters can race), and there is no store setting to restrict
  recall to the holding counter.
- The open cart is **memory only** (`billingTenderService.ts:110,567-597`; `posCartService` charge
  drafts). A crash loses everything typed since the last completed line. Purchase entry has a local
  `purchase_drafts` table (`sqliteStorage.ts:315`), sales does not.
- Quotations are written straight into the local `invoices` table with `status='issued'` and a number.

### 4.7 Admin surface

- `GET /admin/counters` returns `is_online`, `last_bill_number`, `last_bill_at`, `last_salesperson_name`,
  `unsynced_items_count`, `offline_since`, `offline_periods`, sync health
  (`CounterController::index`; `CountersPage.tsx:40-54,597-616`). The CR removes the offline period and
  unsynced columns and adds measured latency and last error.
- `SyncCenterPage` has queue/conflicts/counters/diagnostics tabs (`:30`) and a resync action; its
  diagnostics latency is still `rand(45,120)` (`AdminSyncController.php:148`). The CR replaces this screen
  in phase 1 with failed/uncertain saves and connection health.
- `DevicesPage` edits a counter's per-series suffix/width/pad (`:321-354`); `SettingsPage` edits store
  invoice prefix and next number (`:621-710`). Both are the old numbering model and must go.

### 4.8 Search and reads are fast today because they are local

- POS search runs over local SQLite/FTS (`productsStore.ts:207`). The server endpoint is
  `GET /api/products?query=` with `LIKE %q%` on name/barcode, `with('batches')` and `paginate(25)`
  (`ProductController.php:21-38`). That is fine for a first page on a small store and is **not** a
  100 ms p95 search at 100k SKUs; it is also not the shape the POS needs (price, tax, stock snapshot,
  batch list, party credit, salesperson).
- The CR's performance cache is therefore very likely to be needed, but the decision must be made on
  measurements (CR 1.6), not on this estimate; the plan builds the harness and the ADR gate first.

### 4.9 What already supports the new model

- **Financial years are first-class per store**: `financial_years(store_id, year_code, start_date,
  end_date, is_locked)` (`2026_10_01_000004:22-33`) and GST period locks already gate invoices
  (`InvoiceController.php:341-350`). The numbering restart date can come from here.
- **Store time zone exists** (`stores.timezone`, default `Asia/Kolkata`; migration
  `2026_11_05_150000`), so "server sets the document date/time in the store's zone" has a home.
- **Change feed and versions exist** for products, batches, parties, salespeople, lookups, price lists and
  settings (`change_log`, `SyncEntityRegistry`, `EmitsSyncChange`), with per-type cursors and tombstones.
  The optional read cache and phase 2 reuse them.
- **Version gate exists** (`SyncVersionGate`, `readOnlyMode.ts`), and store suspension is enforced on
  invoice creation (`STORE_DISABLED`, `InvoiceController.php:219-226`) and device auth
  (`AuthenticateDevice.php:49`). Counter `status` includes `locked` and `revoked`
  (`Counter.php:61-62`).
- **Held bills, drafts and documents have server tables**; the missing piece is the draft store and the
  write door consolidation.
- **`(store_id, external_id)` upserts** and the idempotency ledger are reusable as-is.

---

## 5. Defect register

| # | Defect | Evidence | Broken by rule |
|---|---|---|---|
| D1 | A live invoice is numbered by the **counter's** series, so two counters interleave and no store-wide sequence exists | `CounterSequenceService.php:11-18,97-100`; table unique on `counter_id` | CR D3 / DOC-001 |
| D2 | Numbers are pre-leased in blocks; a block the till does not use leaves a hole in the counter's series | `CounterSequenceService.php:317-356`; `counterSequenceService.ts:315-455` | DOC-009 |
| D3 | Client-supplied numbers are adopted when they look right, so the book depends on what the till sent | `numberLiveDocument` `:446-478`; `resolve` `:392-420` | DOC-010 |
| D4 | Four independent numbering implementations (till invoice/quote/purchase/return, store settings, admin helpers) cannot agree on one sequence | `purchaseService.ts:209-240`; `AdminTransactionController.php:413,688,841` | DOC-001 |
| D5 | Returns, quotations, payments, adjustments and transfers have **no counter-authenticated live door**; they are local-first or admin-only | routes `api.php:301-322,348-353,537-540` | ONL-001 |
| D6 | A save that times out mid-flight has no status endpoint; the client cannot tell saved from not saved | no route; ledger only on sync push | ONL-004 |
| D7 | The idempotency ledger's `processing` row can survive a crash forever (no reaper, no status read) | `IdempotencyLedger.php:36-80` | ONL-004 |
| D8 | The open cart is memory-only; a crash loses the bill being typed | `billingTenderService.ts:110,567-597` | ONL-003 |
| D9 | Counter unlock and staff sign-in verify a locally cached bcrypt hash; the API serves the hash | `CounterUnlockController.php:63-85`; `staffAuthService.ts:505-532` | ONL-008 |
| D10 | Held-bill claim is a non-atomic read-then-write; two counters can claim the same bill | `HeldBillController.php:97-140` | ONL-009 |
| D11 | Held-bill recall has no same-counter restriction setting | no setting found | ONL-009 |
| D12 | Counters list shows offline periods and unsynced counts instead of measured latency/last error | `CountersPage.tsx:40-54,597-616` | DEV-001 |
| D13 | Admin diagnostics fabricates latency | `AdminSyncController.php:148` | DEV-002 |
| D14 | Invoice numbers have no uniqueness constraint and no registry, so duplicates cannot be proven absent | `2026_10_01_000003:17,44` | DOC-009/014 |
| D15 | Back-dating is not constrained against the last document in a series; an older date can be filed after a newer one | no check found in `InvoiceController` | DOC-011 |
| D16 | Offline queue, leases, grace, offline staff, conflicts and LAN are all active code paths | see §4.3 | CR D2 |
| D17 | Search is local; the server search shape (`LIKE %q%`, eager batches, 25/page) is not a POS search | `ProductController.php:21-38` | ONL-006 |

---

## 6. What can be kept (and must be, to avoid a rewrite)

| Asset | Why it matters |
|---|---|
| Same-transaction number allocation | The invoice path already issues inside `DB::transaction`; the new service only changes ownership and adds a registry. |
| `(store_id, external_id)` document identity + `IdempotencyLedger` | The retry contract is already designed; phase 1 widens it to every live door and adds the status read. |
| `change_log`, versions, per-type cursors, tombstones | Feeds the optional search cache now and the whole phase-2 offline read model later. |
| `financial_years` + `gst_lock_periods` | FY restart date, period locks and "back-dating limited by period locks" already have tables. |
| `stores.timezone` | Server-stamped document date/time needs no new column. |
| Server held bills + claim endpoint | Only needs an atomic claim and a recall-scope setting; the record already lives server-side. |
| Approval and pharmacist gates | Already server-only; no change beyond deleting offline fallbacks. |
| `readOnlyMode`, `SyncVersionGate`, `STORE_DISABLED` guard | Version/store gating already exists; add counter revoked/locked to the same gate. |
| `SyncStatusBadge` shell and `Layout` banner slot | The connection indicator is a re-purpose, not a new UI system. |
| Response shape of `POST /api/invoices` (canonical invoice + affected batches) | The screen already displays the server's document; make every door return the same shape. |
| Local settings/preferences store and Tauri secure vault | The CR explicitly keeps them. |

---

## 7. Blast radius

### Server (Laravel)

- **New:** `DocumentNumberService`, `DocumentNumberRegistry`, `NumberFormat` (parse/validate/render),
  `StoreNumberingSettings` (read model), `DocumentDraftController`, `WriteStatusController`,
  `SearchController`, `CounterHealthController`, `UncertainWriteController`, numbering commands
  (`numbering:migrate-counter-series`, `numbering:detect-gaps`, `numbering:void`).
- **Changed:** `InvoiceController` (number source, registry row, no client-number adoption),
  `PurchaseController`, `StockController`, `SyncController` document ingest (number must come from the new
  service; renumbering of accepted client numbers disappears), `AdminTransactionController` (remove its
  three helpers; use the service), `CounterController`/`AdminCounterController` (remove per-counter
  sequence routes), `CounterUnlockController` (delete `offlineCache`), `StaffAuthController` (delete
  offline cache), `AdminSyncController` (remove fake diagnostics, add uncertain saves), `HeldBillController`
  (atomic claim, recall scope), `RequestTenant`/counter auth (block revoked/locked counters),
  `DeviceSessionController` heartbeat (latency + last error), `routes/api.php`, `openapi.yaml`.
- **New migrations:** `document_sequences`, `document_numbers`, `document_sequence_changes`,
  `document_drafts`, `counter_connection_events`, `counter_write_attempts` (or extend
  `sync_idempotency_keys` with status/outcome), document-number columns on adjustment/payment headers,
  unique indexes per document table (after the duplicate report passes), `stores`/`company_settings`
  numbering policy and `held_bill_recall_scope`.
- **Removed/retired:** `counter_sequences` (after migration + dry-run), `/api/counter/sequences*`,
  `/admin/counters/{id}/sequence`. Sync push document doors remain server-side but are no longer used by
  the till; they are documented as phase-2 legacy.
- **Jobs:** daily gap report + owner alert, stale idempotency reaper, connection-event pruning.

### Till (React + Tauri)

- **New:** `lib/data/*` (repositories for catalog, parties, documents, drafts, numbering preview,
  reports), `lib/writes/writeClient` (idempotent submit + uncertain resolution), `lib/connection/`
  (monitor, banner state), `draftService`, held-bill server client, `SearchApi` fallbacks.
- **Changed:** POS save path (remove offline fallback), purchase save path, return/quote/payment/
  adjustment/transfer save paths (all call live doors), staff sign-in, counter unlock, search/scan,
  invoice history, reports (server), held bill drawer, status badge, `App.tsx` boot (no queue runtime).
- **Removed:** `syncQueueService`, `queueV2*`, `syncRuntime`, `counterSyncRuntime`, offline fallback in
  `onlineTransactionService`, `offline_durable_queue`, `syncConflictStore`/resolver UI, `SyncCentrePage`,
  offline staff vault/cache, `counterGraceService`, `offlineCapabilityGuard`, `counterSequenceService`
  lease paths, LAN services + `StoreGatewayPage`, local business tables and their call sites.
- **Retained:** settings/preferences kv, device token vault, optional read cache (ADR-gated), change-feed
  client for that cache, `readOnlyMode`, printing engine.

### Admin panel

- Counters: new columns (connected, latency, last bill, last salesperson, last error), remove offline
  period/unsynced.
- Connection health drawer per counter (recent drops, failed requests, uncertain saves resolved).
- Sync centre → "Failed and uncertain saves" (reason, outcome, retry/resolve), no queue/conflicts tabs.
- New Numbering page/section: series per store + doc type, current number, last document, gap report,
  series-change audit log. Remove per-counter series editing and the old prefix/next-number fields.

### Data

- Existing document numbers are untouched. New store sequences start above the highest existing serial per
  doc type/FY. The registry backfills existing numbers with `legacy=true`.
- Local till business tables are wiped only after a one-time flush (queue, held bills, purchase drafts) has
  been confirmed or reported.

---

## 8. Scale, cost and risk

| Risk | Why it is real | Mitigation |
|---|---|---|
| **Read-model rewrite is the largest change** | ≈630 storage call sites in 103 files; screens were built on synchronous local reads | Introduce the repository seam first (mechanical), then flip implementations per feature flag; keep the optional cache behind the same seam so screens never know the source. |
| **Online-only means the POS is down when the server or network is** | A store with a flaky link cannot bill; the CR accepts this for phase 1 | Connection banner + auto-retry; measure save p95; keep phase 2 design intact. The owner accepts the business risk explicitly (Q3). |
| **Concurrency proof cannot run on the dev SQLite DB** | `lockForUpdate()` is a no-op on SQLite; the 20×1,000 test needs InnoDB row locks | Run the gate on MySQL (docker/staging) in CI; SQLite tests cover logic/rollback only. Needs an owner confirmation (Q2). |
| **Migration can strand a till's queue** | Old builds may hold bills the new build cannot read | One-time flush/restore flow in the new build before wipe; admin report of counters reporting pending items; billing blocked until resolved. |
| **Numbering migration may find legacy duplicates** | `invoice_number` is not unique today | Dry-run report; refuse the switch and list duplicates for owner resolution; never silently renumber history. |
| **16-character ceiling** | `{store}-{doc}-{fy}-{serial}` can exceed 16 | Validate at settings save with a live preview; refuse at allocation rather than truncate; document typical formats. |
| **Search may exceed 100 ms** | Cloud RTT alone can approach the budget | Measurement gate first; ADR 0004 decides between optimized server search and a read-only local cache. |
| **Removing PIN caches weakens offline lock UX** | Unlocking a till needs the server | Acceptable while billing needs the server; on loss of connection the till already cannot bill, so the lock can stay shut. |

---

## 9. Migration strategy (outline; detail in the plan delta)

1. **Server, offline (no till change):** dry-run the numbering migration; produce the duplicate report,
   the per-store/per-type start numbers and the "old numbers untouched" proof.
2. **Server, ship:** add tables/endpoints, dual-read numbering preview; keep per-counter series frozen
   (read-only) for one release while the new store series is seeded above the highest existing number.
   New live writes use the store sequence immediately; nothing is renumbered.
3. **Till, ship:** on first start of the new build, run a blocking migration screen:
   - flush any queued writes (they land server-side under idempotency keys);
   - push local held bills and purchase drafts to the server;
   - if any item still fails, show the report and keep the local data — do not wipe, do not bill;
   - only after a clean report, drop the local business tables.
4. **Admin report:** counters that have not completed the flush are listed as "not migrated", with counts
   and reasons. After the release window, the legacy push doors are retired with phase 2.
5. **Cutover:** drop `counter_sequences` and the per-counter admin controls once the report is clean on
   every active store.

---

## 10. What moves to phase 2 (no design deleted)

| Requirement family | Destination | Note |
|---|---|---|
| SYNC-001/002 offline halves, SYNC-004 delivery detail | `phase2-offline.md` | IDs kept; phase 1 pointers added |
| SYNC-107 offline durable queue | `phase2-offline.md` | queue schema and verdicts preserved |
| SYNC-108 verdicts + till Sync centre | `phase2-offline.md` | phase 1 keeps only failed/uncertain saves |
| SYNC-109 offline conflict resolution | `phase2-offline.md` | field-level merge rules preserved |
| SYNC-110 read-only/drift halves tied to offline cache | `phase2-offline.md` | version gate stays in phase 1 |
| SYNC-114 local encryption at rest | `phase2-offline.md` | no local business DB in phase 1 |
| SYNC-005 LAN discovery/share, SYNC-006 local backup/restore | `phase2-offline.md` | server backups stay |
| CNT-011 grace, CNT-014 counter series/lease blocks, offline numbering | `phase2-offline.md` | replaced in phase 1 by DOC-001…014 |
| Offline staff login, counter unlock cache, offline approvals | `phase2-offline.md` | approvals were already server-only |
| `docs/ONLINE_FIRST_SYNC_SPECIFICATION.md` §2 (offline fallback, tiers) | rewritten in phase 1, preserved in phase 2 | doc itself is phase-1 rewritten |

---

## 11. Clarification questions (one batch; recommended defaults)

Defaults apply unless the owner overrides them. The four highest-impact questions are asked in the
approval batch; the rest are settled here.

| # | Question | Recommended default |
|---|---|---|
| Q1 | The CR names **DEV, SYN and SET** modules, but only SYN exists (`admin-sync.md`). There is no DEV or SET module spec and no "master build prompt" in the repo; `docs/ONLINE_FIRST_SYNC_SPECIFICATION.md` is the closest architecture prompt. | Create `modules/admin-devices.md` (DEV-001…005), `modules/admin-settings.md` (SET-001…004), and rewrite `docs/ONLINE_FIRST_SYNC_SPECIFICATION.md` as the phase-1 build prompt; keep SYN in `admin-sync.md`. |
| Q2 | The 20-counter/1,000-invoice concurrency gate cannot be proven on the dev SQLite database (`FOR UPDATE` is a no-op). | Run the gate on MySQL (docker/staging) in CI; keep SQLite tests for logic, rollback and rendering. |
| Q3 | Which sequence does a back-dated document use, and when is back-dating allowed? | Sequence = financial year of the **document date**; a date earlier than the last committed document in that series is rejected unless the actor has a new `numbering.backdate` permission and gives a reason (audited). Closed FYs (`financial_years.is_locked`) reject by default. |
| Q4 | Which financial year does a document committed after 31 March but dated before it use? | The document date's FY, and only if that FY is open; otherwise reject with a clear message. Numbers never move backwards between series. |
| Q5 | Does the optional read cache include batches/stock for the batch picker, or only text-search rows? | Cache products, batches (stock snapshot), parties and salespeople as **read-only** rows with a stale marker; price, tax, stock, credit and PINs are revalidated on save. If measurement shows server search < 100 ms, skip the cache entirely. |
| Q6 | When does the legacy `counter_sequences` table and per-counter sequence UI disappear? | Seed the store sequence above the highest existing serial, freeze legacy series read-only for one release, drop after the migration report is clean on every store. |
| Q7 | Quotations: today a quotation consumes a number at creation. | Issued quotations get a `QUO` number from the quotation sequence; unissued drafts use a temp id and consume nothing. |
| Q8 | Held-bill recall: store-wide by default? | Store-wide recall by default; a per-store `held_bill_recall_scope = store|counter` setting can restrict it. Claim is atomic and audited. |
| Q9 | Release framing | v3.0.0, one release, behind no feature flag for the write path; the optional cache is the only feature-flagged piece. |
| Q10 | What is the save-to-confirmation target? | p95 ≤ 1,500 ms end-to-end over the store's normal link (server processing p95 ≤ 300 ms), p99 ≤ 3,000 ms; measured in the perf harness. |
| Q11 | Server time zone for document stamps | `stores.timezone` (default `Asia/Kolkata`); store `document_date` (date) and `issued_at` (timestamp) separately. |
| Q12 | What happens to a device that never runs the migration flush? | It cannot bill; the admin lists it as "not migrated" with the last reported pending count. No server-side deletion of its data. |

### 11.1 Resolved 2026-12-04 (owner answered)

| Q | Decision |
|---|---|
| Q1 | **Create** `modules/admin-devices.md` (DEV-001…004) and `modules/admin-settings.md` (SET-001…004); keep SYN in `admin-sync.md`; **rewrite** `docs/ONLINE_FIRST_SYNC_SPECIFICATION.md` as the phase-1 online-only build prompt and preserve its offline sections in `specs/phase2-offline.md`. |
| Q2 | **MySQL job in CI** is the release-blocking concurrency gate (`MYSQL=1`, `innodb_flush_log_at_trx_commit=1`); SQLite dev tests cover logic, rollback and rendering only. |
| Q3 (and Q4/Q11) | **Server decides the date.** Sequence = document-date FY. A document dated before the last in its series is **refused** unless the actor holds `numbering.backdate` and gives an audited reason; locked FY/GST period always refuses. Date (date) and issue time (timestamp) stamped from `stores.timezone`. |
| Q5 | **Measure first.** Build the latency harness and ADR 0004; ship server-only search if p95 < 100 ms. Adopt the read-only cache (products, batch stock snapshot, parties, salespeople) only if the measurement misses the target. |

---

## 12. Recommended sequencing

| Wave | Outcome |
|---|---|
| W1 | Numbering core + registry + concurrency/rollback proof + migration dry-run |
| W2 | Every live write door numbered and idempotent; write-status endpoint; uncertain-save resolution |
| W3 | Connection monitor + banner + server drafts + held-bill atomic claim/recall scope |
| W4 | Data-access seam; reads move to the server feature by feature; search measurement + ADR |
| W5 | Remove offline paths and local business tables; PINs server-only |
| W6 | Admin counters/health/failed-saves/numbering screens; remove sync centre and per-counter series |
| W7 | Migration commands + one-time till flush; phase2 spec; docs, traceability, verification report |

W1–W2 make the server the authority. W3–W4 make the till usable online. W5–W6 remove the old world.
W7 makes it operable and closes the release.

---

## 13. Verification plan summary

The CR's test list is adopted verbatim in [task-delta.md](task-delta.md) §4, with two environments:
MySQL for concurrency/isolation and SQLite for logic. The release gate requires: numbers exactly
consecutive and gapless under 20 counters; no number consumed by a rollback/kill; one document per
idempotency key across timeouts; cancellation retains the number; 31 March→1 April rollover; ≤16
characters; drafts/held bills consume nothing; a held bill recalled on another counter; connection loss
during typing keeps the cart and resumes without loss or duplicate; crash/restart reloads the draft;
server-only PINs; suspended store/revoked counter/old version block billing; search < 100 ms with the
chosen approach; save-to-confirmation within budget; and a repository scan proving no queue, lease or
offline code path remains active.
