# Removal Inventory — everything offline, with its replacement

**CR:** 2026-12-05 online-only web-app model (supersedes the open parts of 2026-12-04)
**Status:** DRAFT — nothing below has been deleted by this CR yet. Awaiting owner approval.
**Baseline:** `main` @ `a9fe690` (v2.5.8) **plus** the uncommitted 2026-12-04 work in the tree
(185 tracked files changed, +9,845 / −15,547, 71 new files). Rows marked **[WIP gone]** were already
deleted by that uncommitted work; they are listed so the approval covers them too.
**Siblings:** [impact-analysis.md](impact-analysis.md) · [spec-delta.md](spec-delta.md) ·
[plan-delta.md](plan-delta.md) · [task-delta.md](task-delta.md)

Legend for **Action**: **DEL** delete file/route/table · **REW** rewrite to call the server ·
**CUT** remove the offline part, keep the rest · **MIG** temporary, lives only until the flush window
closes (task T9.x), then DEL · **KEEP** stays, listed because a scan will hit it.

Phase-2 home for every deleted design: [`specs/phase2-offline.md`](../../phase2-offline.md) (created by
task T0.5, IDs preserved).

---

## A. Desktop app — local business database (the largest item)

### A1. Storage engine

| # | Item | Where | Action | Replacement |
|---|---|---|---|---|
| A1.1 | `sqliteStorage` (local table API, `lamsuite_tbl_{store}_{table}` browser fallback in localStorage, schema v18, mock IPC) | `frontend/src/lib/db/sqliteStorage.ts`, `mockSqlite.ts`, `invoiceCacheIdentity.ts` + 4 tests | DEL | `lib/data/*` server repositories (exist in WIP: `serverDocuments`, `serverMasters`, `serverSearch`, `serverDrafts`, `serverHeldBills`) + in-memory TTL cache (`lib/data/memoryCache.ts`, new) |
| A1.2 | Rust SQLite engine: `rusqlite` crate; commands `db_migrate`, `db_version`, `db_insert`, `db_insert_batch`, `db_apply`, `db_find_by_id`, `db_find_all`, `db_delete`, `db_execute`, `db_switch_store` | `frontend/src-tauri/Cargo.toml:23`, `src-tauri/src/main.rs` (≈700 of 1,440 lines) | DEL | none — the shell no longer touches business data |
| A1.3 | Per-store database files `lamsuite_desktop.sqlite`, `stores/{id}/store.sqlite` and the path-resolution code | `main.rs:924-1043`; repo-root `lamsuite_desktop.sqlite`, `stores/`, `stores_registry.json` | DEL (code); files handled by the one-time upgrade (T8.3) | store list comes from `GET /api/counter/context` |
| A1.4 | Store registry commands `store_registry_get/save` and `storeRegistryService` | `main.rs`, `lib/auth/storeRegistryService.ts` | REW | registry = preference (store id, display name) + device token per store in OS secure storage |
| A1.5 | Repo-root `lamsuite_desktop.sqlite` (2.3 MB real data) and `stores/` | repo root | DEL from repo after backup (T0.2); add to `.gitignore` | — |

### A2. The 105 production files that read or write the local DB

Counted with `grep -l sqliteStorage` (tests excluded): **487 findAll, 353 insertRecord, 181 findById,
95 clearTable, 37 deleteRecord, 16 updateRecord, 9 insertBatch** call sites. Every one is **REW** to a
server repository. Grouped by the server door that replaces it:

| Group | Files | Server door (exists / new) |
|---|---|---|
| Masters | `lib/masters/{productsStore,partiesStore,partyLedger,salespersonStore,unitsStore,chargeHeadsStore,discountSchemaEngine,storeService,seedProductsData}.ts`, `components/BatchCombobox.tsx`, `pages/MastersPage.tsx` | `/api/products`, `/api/parties`, `/api/salespeople`, `/api/masters/*` (exist); `GET /api/search` (WIP) for typeahead; `seedProductsData` **DEL** (server seeds) |
| Billing | `lib/billing/{billingTenderService,posCartService,invoiceCharges,invoiceManagementService,posSalesReturnService,salesReturnService,customerDebitNoteService,distributedHeldBillService,documentLockService,cashShiftService}.ts`, `pages/BillsPage.tsx` | `/api/invoices`, `/api/returns/sales` (WIP), `/api/customer-debit-notes` (WIP), `/api/held-bills`, `/api/drafts` (WIP), `/api/counter/shift`; `distributedHeldBillService` **DEL**; `documentLockService` **DEL** (server row lock) |
| Purchases | `lib/purchases/{purchaseService,purchaseDraftService,purchaseOrderService,purchaseReturnService,supplierLedgerService,chargePosting,chargeReversal}.ts`, `components/purchases/PurchaseOrderModal.tsx` | `/api/purchases`, `/api/purchase-returns` (new till door), `/api/till/purchase-orders` (WIP), `/api/drafts` for purchase drafts; `chargePosting/Reversal` move server-side (posting already exists in `PurchasePostingService`) |
| Stock | `lib/stock/{inventoryService,multiCounterStockService,stockAdjustmentService,interStoreTransferService}.ts`, `pages/{StockLedgerPage,InterStoreTransferPage}.tsx` | `/api/stock/*` (exist); `multiCounterStockService` **DEL** (server stock is the only stock) |
| Financials / dashboard | `lib/data-layer/financials/{customerCreditService,expenseService,salesMetrics}.ts`, `lib/dashboard/dashboardMetricsService.ts`, `lib/tax-engine/taxReconciliationService.ts` | `/api/reports/*`, `/api/dashboard` (new thin endpoint), `/api/expenses` |
| Reports (31) | `reports/**/index.ts` (customer ×2, gst ×4, inventory ×6, pharmacy ×3, profit ×2, purchase ×5, sales ×4, supplier ×1) and `lib/reports/reportEngine.ts` | server report endpoints; reports already exist server-side for the admin panel (`AdminReportController`) — till calls the same with counter auth. Missing ones listed in T6.6 |
| Data exchange (till) | `lib/data-exchange/engine/{gstExporter,transactionalImporter}.ts`, `registry/definitions/*.ts` (8), `registry/storeScope.ts`, `ui/ImportWizardModal.tsx` | `/api/data-exchange/{preview,commit,export}` (exist) — see Q9 |
| Settings / printing / update | `lib/settings/{companySettingsService,autoUpdateService}.ts`, `lib/printing/printerManagerService.ts`, `pages/SettingsPage.tsx` | business settings → `/api/settings`; printer choice, density, theme → preferences (KEEP, see E) |
| Auth / counter | `lib/auth/{counterLockingService,counterSequenceService,counterSessionService,staffAuthService,storeDeviceService,storeRegistryService}.ts` | see C |
| Sync | `lib/sync/*` | see B |
| LAN | `lib/lan/*` | see B4 |
| Backup | `lib/backup/{backupService,dailyAutoBackup}.ts` | see A3 |

### A3. Local backup / restore

| # | Item | Where | Action | Replacement |
|---|---|---|---|---|
| A3.1 | Daily automatic local backup, manual backup/restore of the local DB, `LAST_AUTO_BACKUP_KEY`, `LAST_FOLDER_KEY` | `lib/backup/backupService.ts`, `dailyAutoBackup.ts`, `App.tsx:117-120`, Settings backup card | DEL | server backups (`backup:database`, scheduled) — KEEP |

---

## B. Desktop app — sync engine, queue, LAN

### B1. Sync modules (`frontend/src/lib/sync/`, all **DEL** unless noted)

| File(s) | What it is | Replacement |
|---|---|---|
| `cloudDeltaSyncService.ts`, `deltaApply.ts`, `deltaPullService.ts`, `masterDeltaFetch.ts`, `invoicePullService.ts`, `remoteSyncManager.ts`, `syncCursorStore.ts`, `syncOrchestrator.ts`, `syncRuntime.ts`, `counterSyncRuntime.ts`, `syncTriggers.ts`, `syncProtocol.ts`, `syncBackoff.ts`, `resyncReload.ts`, `counterResyncDelivery.ts`, `syncDriftService.ts`, `syncHealthReport.ts`, `syncStatusStore.ts`, `unsyncedGuard.ts` + their 30 tests | pull/apply/cursor/drift/resync/health/triggers/runtime | none — reads are live server calls; freshness from live notices (`lib/data/liveNotices.ts`, new, WebSocket) |
| `noticeChannel.ts` | SSE "something changed" channel | **REW** → `liveNotices.ts` on Reverb WebSocket |
| `onlineTransactionService.ts` (still has `"offline"` state, `is_offline_temp`, "degrades to offline fallback" at `:267`) | invoice submit with fallback | **REW** → `lib/data/commands.ts` + `writeResolver.ts` (WIP); heartbeat moves to `connectionStore.ts` (WIP) |
| `readOnlyMode.ts` | schema/app-version read-only gate | **CUT** → becomes `billingBlock.ts` version gate (WIP); no "schema of local DB" half |
| [WIP gone] `syncQueueService.ts`, `queueV2.ts`, `queueV2Drain.ts`, `pushV2Client.ts`, `syncConflictStore.ts` + 9 tests | durable queue, drain, push client, conflicts | — |

### B2. Sync screens and status

| Item | Where | Action | Replacement |
|---|---|---|---|
| Sync centre page + route `/sync` + menu entry | `pages/SyncCentrePage.tsx` (+test), `App.tsx:19,347`, `components/Layout.tsx` | DEL | "Uncertain saves" panel (`components/UncertainSavesPanel.tsx`, WIP) |
| "Sync now" button, sync pill/badge | `components/sync/SyncStatusBadge.tsx` (+test) | DEL | `ConnectionIndicator` (connected / slow / disconnected) from `connectionStore` |
| [WIP gone] `components/sync/ConflictResolverPanel.tsx` (+test) | offline conflict resolver | — |
| Store gateway (LAN hub) page | `pages/StoreGatewayPage.tsx` | DEL | — |

### B3. Boot wiring

| Item | Where | Action |
|---|---|---|
| `startCounterSyncRuntime` / `stopCounterSyncRuntime`, `cloudDeltaSyncService` catalog pull at boot, `masterDeltaClient`, daily backup check, `catalog_wiped_7`, `lamsuite_invoice_poll_watermark` | `App.tsx:37-41,117-262` | DEL; boot = context → permissions → draft recovery → live notices |

### B4. LAN sharing

| Item | Where | Action |
|---|---|---|
| `lanDiscoveryService.ts`, `lanPeerService.ts`, `lanServerControlService.ts` (+test), keys `lamsuite_hub_ip`, `lamsuite_hub_port`, `lamsuite_lan_adapter_ip`, `LAN_SERVER_STORAGE_KEY` | `lib/lan/` | DEL |
| Tauri `lan_discover_main` | `main.rs` | DEL |
| `windows7PrereqService.ts` | `lib/lan/` | **KEEP, move** to `lib/platform/` (Windows 7 WebView prerequisite, not LAN) |
| `get_device_ipv4`, `deviceIpService`, `publicIpService` | `main.rs`, `lib/network/` | KEEP (IP allow-list and counter diagnostics) |

---

## C. Desktop app — offline credentials, approvals, grace, numbering

| # | Item | Where | Action | Replacement |
|---|---|---|---|---|
| C1 | [WIP gone] `offlineStaffVault.ts`, `staffCryptoService.ts`, `operatorAuthService.ts`, `counterGraceService.ts`, `offlineCapabilityGuard.ts` + 8 tests | `lib/auth/` | — | server sign-in / unlock / approvals |
| C2 | Local unlock-PIN check against cached hash | `lib/auth/counterLockingService.ts` | REW | `POST /api/counter/unlock` only (exists) |
| C3 | Offline staff sign-in branches, cached hashes, `staff_token` in localStorage | `lib/auth/staffAuthService.ts` | CUT | server login; staff token in memory only (re-sign-in after restart) — see Q7 |
| C4 | Counter lease/series client: `takeLeasedNumber`, block refill, per-counter preview numbers | `lib/auth/counterSequenceService.ts` | DEL | number is shown only after the server commits; screen shows "New bill" until then |
| C5 | Local counter session/grace clock | `lib/auth/counterSessionService.ts`, `storeDeviceService.ts` | CUT | counter status from `/api/counter/context` + live notice; billing block on `COUNTER_LOCKED/REVOKED` (WIP `billingBlock.ts`) |
| C6 | Device token fallbacks in localStorage: `lamsuite_vault_device_token`, `lamsuite_vault_{key}`, `lamsuite_vault_store:7:*` | `lib/auth/*`, `lib/ipc/ipcBridge.ts` | CUT | OS secure storage via `credential_vault.rs` (KEEP); browser fallback = in-memory + re-claim (see E2) |
| C7 | `lamsuite_user_prefs_cntr_7` hard-coded key | settings | CUT | generic preference store key |

---

## D. Desktop app — settings, permissions, strings

| Item | Where | Action |
|---|---|---|
| Settings cards: offline sign-in, offline grace, allowed offline actions, local retention days, local backup, LAN hub, "sync interval" | `pages/SettingsPage.tsx`, `lib/settings/companySettingsService.ts` | DEL |
| Permission menu entry `sync` and its screen gate | `App.tsx:347`, `SCREENS_PERMISSIONS_MATRIX.md` | DEL; add `uncertain_saves` view (counter role) |
| User-visible strings containing *offline mode*, *waiting to sync*, *synced*, *Sync now*, *local-first*, *offline-first* | i18n + components (scan T9.2) | DEL / reworded to connection wording |
| Keyboard shortcut for "Sync now" | `specs/keyboard-shortcuts.json`, `docs/KEYBOARD_SHORTCUTS.md` | DEL |

---

## E. What the desktop app keeps on disk (allow-list for the disk inspection)

| Kept | Store | Why |
|---|---|---|
| E1 Preferences: shortcuts, printer choice and format (`lamsuite_print_fmt_*`, `lamsuite_named_print_templates`), density, theme, window state, report favourites/recents (`lamsuite_report_*`), `print_preview_fullscreen`, custom API URL (`lamsuite_custom_api_url`), active store id (`lamsuite_active_store_id`) | WebView localStorage under one `lamsuite_pref_*` namespace (rename in T5.4) | CR decision 2 |
| E2 Device token(s), one per store the device is claimed for | OS secure storage (`credential_vault.rs`); browser build: memory only | CR decision 2 |
| E3 WebView HTTP cache for static assets | WebView profile | CR decision 2 |
| E4 Updater state | Tauri updater | not business data |

Anything else found in the app data folder after a full module walk fails test T9.4.

---

## F. Backend — routes, controllers, middleware

| # | Route(s) | Controller / middleware | Action | Replacement |
|---|---|---|---|---|
| F1 | `POST /api/sync/push` (v2), `/sync/push/batch`, `/sync/push/{invoices,stock-events,purchases,parties,products,adjustments,transfers,staff,security-audit}` | `SyncPushV2Controller`, `SyncController` (push half), `EnsureLegacyDocumentDoorsEnabled` (`legacy.doors`) | **MIG** then DEL | live doors per document type (WIP + T4.x). Kept only for the flush window (§K) |
| F2 | `POST /api/sync/push/stranded` | `StrandedSyncController`, `AuthenticateRetiredDevice` (`retired.device`) | **MIG** then DEL | — |
| F3 | `GET /api/sync/pull`, `/sync/notice`, `/sync/checksums`, `/sync/pull/deltas` | `SyncPullController`, `SyncController::pullDeltas` | DEL | `GET` list/search endpoints; live notices on Reverb |
| F4 | `GET /api/sync/stream` (SSE, two groups) | `SyncController::streamSSE` | DEL | Reverb private channel `store.{id}` |
| F5 | `GET /api/counter/sequences` | `CounterSequenceController` | DEL | `GET /api/numbering/series` (read-only, for display) |
| F6 | `PUT /admin/counters/{id}/sequence` | `AdminCounterController::updateSequence` | DEL | admin Numbering page (`/admin/numbering/*`, WIP/T7.3) |
| F7 | `POST /admin/counters/{id}/resync`, `POST /admin/devices/{id}/force-resync` | `AdminCounterSyncController`, `AdminDeviceController::forceResync` | DEL | — (nothing to resync) |
| F8 | `GET /admin/sync/events`, `POST …/{id}/resolve`, `POST …/{id}/retry`, `GET /admin/sync/diagnostics`, `GET /admin/sync/health` | `AdminSyncController` | DEL | `GET /admin/writes` (failed & uncertain saves), `GET /admin/counters/{id}/health` |
| F9 | `/api/counter/unlock/offline-cache`, `/api/staff/offline-cache` | [WIP gone] | — | — |
| F10 | `SyncVersionGate` | `Services/Sync/SyncVersionGate.php` | **REW** → `AppVersionGate` (minimum app version on every counter request, `426 APP_VERSION_TOO_OLD`) |
| F11 | Remaining push/pull ingest code inside `SyncController` (≈2,000+ lines incl. purchase/credit-note/stock ingest) | `SyncController.php` | **MIG** then DEL (file deleted) | live doors |

## G. Backend — services, models, commands, jobs

| Item | Action | Note |
|---|---|---|
| `Services/Sync/ChangeFeedWriter`, `SyncEntityRegistry`, `SyncEpochService`, `SyncChecksumService`, `SyncRetentionService`, `MasterMergeService` | DEL | `MasterMergeService` field-merge only exists for offline edits; online master edits use `version` optimistic lock (see Q2) |
| `EmitsSyncChange` trait on 8 models; 16 files calling the feed writer | CUT | replaced by `BroadcastsStoreNotice` (after-commit Reverb event, no table) |
| `Services/Sync/IdempotencyLedger` | **KEEP** (rename namespace `Services/Writes/`) | CR STEP 4 keeps the idempotency store |
| `Services/Sync/OfflineFlushGate`, `OfflineWorkOutstanding`, command `offline:flush-check` | **MIG** | used by the cutover; deleted with F1 |
| `CounterSequenceService`, model `CounterSequence` | DEL after numbering migration (T8.1) | `Services/DocumentNumbering/*` (WIP) |
| Models `ChangeLog`, `StoreSyncState`, `SyncEpoch`, `SyncEntityAlias`, `SyncEvent`, `CounterSyncCommand` | DEL | `SyncEntityAlias` is also read by `AdminMasterController` (merge alias display) — replaced by `master_merge_aliases`? see Q3 |
| Model `SyncIdempotencyKey` | **KEEP**, rename table → `write_idempotency_keys` (reversible) | |
| Commands `sync:deep-check`, `sync:compact`, `sync:backfill-feed` (`BackfillSyncFeedCommand`), `data:sync-actual` (`SyncActualDataCommand`), `audit:g4-numbering` (`AuditG4NumberingCommand`) | DEL | `numbering:gaps` (WIP) replaces the G4 audit; `data:sync-actual` imports a local SQLite — gone with the local DB |
| Schedules `sync:deep-check`, `sync:compact` | DEL | add `numbering:gaps` daily, `reconcile:daily` (T7.5) |
| Schedules `writes:reap`, `backup:database`, `alerts:sweep`, `reports:send-scheduled`, `webhooks:dispatch` | KEEP | |
| `Counter.php` grace fields/accessors, `OperationalAlertService` offline alerts, `AdminSettingController` offline keys | CUT | |

## H. Backend — database (all via reversible migrations, T7.x)

| Table / column | Created in | Action |
|---|---|---|
| `change_log`, `store_sync_states`, `sync_epochs`, `sync_entity_aliases` | `2026_11_29_100000_create_sync_change_feed_tables` | DROP |
| `counter_sync_commands` (+ `sync_command_acks` if present) | `2026_11_29_100400` | DROP |
| `sync_events` | `2026_10_01_000005` (shares file with `audit_logs`, which **stays**) | DROP |
| `counter_sequences` | `2026_10_18_233917`, `2026_11_27_090001` | DROP after `numbering:migrate` proof on every store |
| `device_sessions.unsynced_items_count` | `2026_11_02_061139` | DROP |
| `device_sessions.sync_pull_seq, sync_pull_age_seconds, sync_push_age_seconds, sync_pending, sync_failures, sync_conflicts, sync_reported_at` | `2026_11_29_100300` | DROP; add `latency_ms`, `last_error_code`, `last_error_at` (WIP partly) |
| `counters.last_sync_at`, `counters.last_synced_watermark`, grace columns (`grace_hours`, `grace_until`), `offline_since`, `offline_periods` (JSON) | `2026_10_18_233917` and later | DROP; `last_seen_at` KEEP (heartbeat) |
| `users.offline_hash` | `2026_11_05_182000` | DROP |
| `version` columns on masters | `2026_11_29_100100` | **KEEP** as optimistic-lock version (Q2) |
| Settings keys `offline_permissions`, `grace_hours`, `offline_payment_policy`, `offline_bill_policy_exception`, `offline_verification`, `offline_till`, `offline_sync`, `sync_retention_days`, `sync_deep_check`, `allowed offline actions`, `local retention days` | `store_settings` / `company_settings` rows | data migration deletes rows (backed up in migration `down()` payload table) |
| `sync_idempotency_keys` | `2026_11_29_100200` | KEEP → rename `write_idempotency_keys` |
| `audit_logs` | — | KEEP |

## I. Admin panel

| Item | Where | Action | Replacement |
|---|---|---|---|
| Sync Center page, route, sidebar entry, permission module `sync` | `pages/SyncCenterPage.tsx` (+ `.counters.dom.test.tsx`), `App.tsx`, `components/Sidebar.tsx`, `lib/permissionModules.ts` | DEL | `pages/SavesHealthPage.tsx`: tabs **Failed & uncertain saves** and **Connection health** |
| `CounterSyncHealthTable.tsx` (resync, `offline_since`, `sync_pending`) | components | DEL | `CounterHealthTable` (connected, latency, last bill, last salesperson, last error) |
| `ConflictModal.tsx` ("offline sync cycle or another user") | components; used by `MastersPage`, `TransactionsPage` | **REW** → `StaleEditModal` (409 version conflict from another admin; not offline) |
| Counters page: "Offline for", "Offline since", offline period history, "Unsynced", "Offline grace hours" | `pages/CountersPage.tsx` | CUT | new columns per DEV-001 |
| Devices page: Offline badges, "Offline Only", unsynced count, per-counter series editor (suffix/width/pad) | `pages/DevicesPage.tsx` | CUT | — |
| Features page: "Offline Local SQLite Billing" (`offline_billing`) | `pages/FeaturesPage.tsx` | DEL | — |
| Settings page: Offline sign-in, Grace, `offlineGraceHours`, `counter_sequence`, "offline till syncs later" | `pages/SettingsPage.tsx` | CUT | Numbering settings (SET-001), held-bill recall scope (SET-003) |
| Dashboard "Offline" counter tile, NotificationDrawer offline alerts, AuditLogs "Resync" filter, Reports "offline or wrote before…" note, `types/index.ts` offline/resync types, i18n strings | various | CUT / reword to *disconnected* | |

## J. MCP server

| Item | Where | Action |
|---|---|---|
| `OfflineError` / `OFFLINE` error code (means *server unreachable*) | `src/client/{apiClient,errors}.ts` | **KEEP, rename** → `ServerUnreachableError` (it is about the MCP's own connection, not offline billing) |
| Counter tool fields `offline`, `sync` status | `src/tools/read/counters.ts`, `deviceSessions.ts` | CUT → connected/latency/last error |
| Dashboard tool `sync_health`, `last_sync_at` | `src/tools/read/dashboard.ts` | CUT → connection health summary |
| Resources/prompts mentioning sync/lease | `src/resources/index.ts`, `src/prompts/index.ts` | CUT |
| `mcp-server/README.md` sync wording, `mcp-server/audit.log` | | reword; `audit.log` is runtime output — add to `.gitignore` |

## K. Installers, CI, configuration

| Item | Action |
|---|---|
| `tauri.conf.json` / `tauri.legacy.conf.json`: no SQL plugin is declared (engine is in-house `rusqlite`), so the change is in `Cargo.toml` + `main.rs` only; drop any `fs` scope that exists only for the DB/backup folder | CUT |
| `.github/workflows/deploy.yml`: add `no-offline-scan` job and MySQL concurrency job; remove any sync smoke step | CUT/ADD |
| `.env.example`, `config/*.php`: `SYNC_*`, `LEGACY_DOORS`, `OFFLINE_*` keys | DEL after window; `REVERB_*` KEEP |
| `docker-compose*.yml`: Reverb service present? confirm and expose `wss` via Traefik | CHECK (T1.4) |

## L. Documents

| Document | Action |
|---|---|
| `specs/modules/sync-offline-lan.md` | **MOVE** whole content to `specs/phase2-offline.md`; file deleted |
| `specs/adr/0003-local-database-and-sync-engine.md` | status → *Superseded for phase 1 by ADR 0005*; moved under `specs/phase2/adr/` |
| `specs/adr/0004-search-and-read-cache.md` | status → *Rejected (no business data on disk)*; superseded by ADR 0005 |
| `docs/ONLINE_FIRST_SYNC_SPECIFICATION.md` | rewrite as `docs/ONLINE_ONLY_BUILD_PROMPT.md` (the "master build prompt"); offline half → phase 2 |
| `specs/constitution.md` P-SYNC-DELTA, P-STORE-SCOPE "Offline tills" flow | MOVE to phase 2; new P-ONLINE-ONLY, P-DOC-NUMBER, P-NO-LOCAL-DATA |
| `specs/modules/admin-sync.md` | rewrite (SYN = saves & connection health) |
| `specs/modules/{pos-billing,purchase-management,inventory-stock,master-data,auth-security-settings}.md`, `00-discovery`, `01-overview`, `02-plan`, `03-tasks`, `traceability`, `DATA_MIGRATION_GUIDE`, `data-exchange-templates`, `README.md`, `RELEASING.md`, `SCREENS_PERMISSIONS_MATRIX.md`, `docs/REMOTE_COUNTER_SETUP_GUIDE.md`, `docs/STORE_OWNER_MULTI_STORE_GUIDE.md`, `docs/KEYBOARD_SHORTCUTS.md`, `PLAN_PHASE2.md`, `mcp-server/README.md` | CUT offline wording |
| `CHANGELOG.md`, `AUDIT_REPORT_PHASE1.md`, `specs/cr/2026-11-*`, `specs/cr/2026-12-04-*`, `test-reports/**` | **KEEP** (history; allow-listed by the scan) |

## M. Tests

| Area | Action |
|---|---|
| `backend/tests/Feature/Sync/*` (35 files) | DEL except `IdempotencyEveryDoorTest`, `IdempotencyReplayTest`, `SequenceAllocationTest` → move to `tests/Feature/Writes/` and `Numbering/` |
| `backend/tests/Feature/{CounterGraceOfflineTest,PurchaseSyncQaReplayTest,RemoteCounterSyncTest,SecurityAuditSyncTest,StoreSettingsDbSyncTest,SyncControllerIntegrityTest,SyncCreditNoteIngestTest,SyncDocumentStockTest,SyncInvoiceEditCancelTest,SyncInvoicePaymentsTest,SyncPurchaseChargesIngestTest,SyncPurchaseIdentifiersTest,SyncPurchaseIngestTest,SyncPurchaseReturnIngestTest,SyncStrandedDocumentsTest,CounterSeriesIntakeTest}.php` | DEL — but each business rule they prove (charges, identifiers, credit-note stock, edit/cancel) is **re-asserted against the live door** before deletion (T4.x "parity" tests) |
| `frontend/src/lib/sync/*.test.ts` (30), `lib/db/*.test.ts`, `components/sync/*.test.tsx`, `SyncCentrePage.test.tsx`, `lib/lan/*.test.ts`, `lib/backup/*.test.ts` | DEL with their modules |
| `tests/qa/**` journeys that drive offline flows (J-offline, sync recheck scripts) | DEL / rewrite for online flows |
| `NoOfflinePathsScanTest.php`, `noOfflineModules.test.ts` (WIP; currently **allow** queue tables and offline policy keys) | **REW** into the strict repository scan (T9.1) with no exceptions except §L history files and migration `down()` bodies |

---

## Totals (to be re-counted by the scan at close-out)

| App | Delete | Rewrite / cut |
|---|---|---|
| Desktop front end | ~50 modules + ~45 tests | 105 files (≈1,180 call sites) |
| Tauri shell | ~700 lines, 1 crate | store registry |
| Backend | 9 controllers, 8 services, 6 models, 5 commands, 6 tables, ~14 columns, ~50 tests | 16 feed-writer call sites, 8 models, 5 controllers |
| Admin panel | 2 pages/components | 9 pages |
| MCP server | — | 6 files |
| Docs/specs | 1 module + 2 ADRs moved | ~22 documents |
