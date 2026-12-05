# Task Delta — Online-only, web-app model

**CR:** 2026-12-05 · **Status:** DRAFT, awaiting approval
**Siblings:** [impact-analysis.md](impact-analysis.md) · [removal-inventory.md](removal-inventory.md) ·
[spec-delta.md](spec-delta.md) · [plan-delta.md](plan-delta.md)

Rules: test first (red → green) per task; one task = one commit on `cr/online-only-web`; backend run with
`php -d memory_limit=2G vendor/bin/phpunit`; MySQL suite with `MYSQL=1`. The order follows the CR
(inventory → behaviour → numbering → server/admin → migration → verification), with removals done only
after the replacement is green. 12-04 tasks already present in the WIP are marked **(WIP: verify)** —
the task is re-reviewing and finishing them, not rewriting.

## W0 — Safety net

| ID | Task | Test / evidence |
|---|---|---|
| T0.1 | Tag `pre-online-only` on `a9fe690`; commit WIP checkpoint; run full vitest + phpunit + admin/mcp tests and record the baseline | `test-reports/online-only/baseline.md` |
| T0.2 | Production DB dump + restore drill on staging; move repo-root `lamsuite_desktop.sqlite`, `stores/` out of the repo (backup kept) | restore log |
| T0.3 | MySQL CI job (concurrency) **(WIP: verify `phpunit.mysql.xml`)** | CI green |
| T0.4 | Fix `phpunit` memory (set `memory_limit` in `phpunit.xml` `<ini>`) | suite runs with default command |
| T0.5 | Write `specs/phase2-offline.md` (complete, IDs + reasons) **before** any removal | doc review: every ID in spec-delta §2.1 present |

## W1 — Server: writes, numbering, notices

| ID | Task | Test |
|---|---|---|
| T1.1 | Numbering core review & finish: allocator, formatter, FY, back-date rule **(WIP: verify)** | `Numbering/*`, `NumberRollbackTest`, `FinancialYearRolloverTest` |
| T1.2 | Every door numbers via the allocator; remove remaining `CounterSequenceService` uses (6 files) except the migration reader | `ServerDoorCoverageTest`, `NoCounterSeriesScanTest` |
| T1.3 | Missing live doors: sales return, purchase return, customer/supplier payment (till auth, idempotent, canonical reply); re-assert rules from the deleted sync ingest tests (charges, identifiers, credit-note stock, edit/cancel) | `ReturnDoorTest`, `PurchaseReturnDoorTest`, `PaymentDoorTest`, `*ParityTest` |
| T1.4 | Reverb notices: `BroadcastsStoreNotice` after commit; channel auth by device token; compose/Traefik `wss` | `StoreNoticeBroadcastTest`, `ChannelAuthTest` |
| T1.5 | `AppVersionGate` on every counter route; counter revoked/locked; store suspended **(WIP: verify)** | `VersionGateTest`, `CounterStatusGateTest`, `SuspensionGateTest` |
| T1.6 | `write_idempotency_keys` rename + outcome columns; `GET /writes/{key}`; reaper **(WIP: verify)** | `WriteStatusTest`, `LedgerReaperTest`, `IdempotencyEveryDoorTest` |
| T1.7 | Search endpoint + indexes; `Server-Timing` | `SearchLatencyTest` (`PERF=1`), `SearchShapeTest` |
| T1.8 | Till report endpoints for the 31 reports (reuse admin report services, counter-scoped) | `TillReportParityTest` (one per report family) |
| T1.9 | `GET /dashboard`, `GET /numbering/series` | feature tests |

## W2 — Desktop: seam, platform, connection

| ID | Task | Test |
|---|---|---|
| T2.1 | `platform/` interface + Tauri and browser adapters; lint rule forbidding direct `invoke`/storage outside `platform/` and `lib/prefs` | `platformBoundary.test.ts`, eslint |
| T2.2 | `lib/prefs` (only persistent store) + rename keys to `lamsuite_pref_*` | `localStoreInventory.test.ts` |
| T2.3 | `memoryCache` with TTL and invalidation; `liveNotices` Reverb client | `memoryCache.test.ts`, `liveNotices.test.ts` |
| T2.4 | Connection indicator (`ConnectionIndicator`, header) + banner copy pinned to the approved sentence **(done)** | `connectionBanner.test.tsx`, `offlineBlocksOnlyServerActions.test.tsx`, `connectionIndicator.test.tsx` |
| T2.5 | Write resolver + uncertain saves panel **(verified, kill-mid-save open — see the log row)**; kill-mid-save | `writeResolver.test.ts`, `uncertainSaves.test.tsx`, `killMidSave` (browser e2e, **missing**) |
| T2.6 | Drafts autosave/recovery; held bills server-only with scope **(verified — modules green, wiring owned by T3.2)** | `draftAutosave/Reload`, `heldBillCrossCounter` |
| T2.7 | Server-only staff sign-in & unlock; remove local branches from `staffAuthService`, `counterLockingService` **(done for credentials — the device uuid moved to `lib/prefs`; the roster and lock-setting mirrors die with `lib/db` in T3.2/T4.2)** | `clientDeviceIdentifier.test.ts` + the rules already pinned in `IdleLock.dom.test.tsx`, `staffAuthService.serverOnlyCredentials.test.tsx`, `signinRetired.test.ts` (the row's `signinServerOnly`/`unlockServerOnly` names never existed) |

## W3 — Desktop: read-model rewrite (screen by screen)

Each task: switch the module to `lib/data`, delete its `sqliteStorage` calls, DOM test against a mocked server.

| ID | Module | Files (see inventory A2) |
|---|---|---|
| T3.1 | Masters + search + batch picker **(done — `partyLedger.ts` rides with T3.3/T3.4, `storeService.ts` with T3.10)** | `lib/masters/*`, `BatchCombobox`, `MastersPage` |
| T3.2 | POS billing, settlement, tender, charges, shift **(done in five commits — shift `01b0dcd`, charges `a86ae6e`, tender `3959812`, roster `4f04329`, drafts `6d4ae5f`; the billing screen itself is free of `sqliteStorage`. `invoiceManagementService`, `salesReturnService`, `posSalesReturnService`, `customerDebitNoteService` and `documentLockService` ride with T3.3, and the number-lease client `counterSequenceService.ts` is still open as C4/#29)** | `lib/billing/{billingTender,posCart,invoiceCharges,cashShift}`, `PosBillingPage` |
| T3.3 | Bills list, invoice management, sales return, debit note | `BillsPage`, `invoiceManagement`, `posSalesReturn`, `salesReturn`, `customerDebitNote` |
| T3.4 | Purchases, purchase return, PO, supplier ledger, charges | `lib/purchases/*`, `PurchaseOrderModal`, `PurchasesPage`, `PurchaseReturnPage` |
| T3.5 | Stock: inventory, adjustments, transfers, ledger | `lib/stock/*`, `StockLedgerPage`, `InterStoreTransferPage` |
| T3.6 | Dashboard, financials, tax reconciliation | `lib/dashboard`, `lib/data-layer/financials`, `taxReconciliationService` |
| T3.7 | Reports (31) + report engine | `reports/**`, `lib/reports/reportEngine` |
| T3.8 | Settings, printing settings, company settings (business → server, rest → prefs) | `SettingsPage`, `companySettingsService`, `printerManagerService`, `autoUpdateService` |
| T3.9 | Till import/export → server data-exchange (Q8) | `lib/data-exchange/**` |
| T3.10 | Multi-store switch without per-store DB (Q9) | `storeRegistryService`, `storeDeviceService` |

## W4 — Removal (only after W3 is green)

| ID | Task | Test |
|---|---|---|
| T4.1 | Delete `lib/sync/*` (keep nothing; `noticeChannel` replaced by T2.3), `lib/lan/*` (move `windows7PrereqService`), `lib/backup/*`, `SyncCentrePage`, `StoreGatewayPage`, `SyncStatusBadge`, boot wiring | `noOfflineModules.test.ts` (strict) |
| T4.2 | Delete `lib/db/*`; remove `rusqlite` and DB commands from the shell; shell builds on Windows 7 target | `cargo build`, `tsc` |
| T4.3 | Backend: delete pull/notice/checksum/stream routes, `SyncPullController`, change-feed services and trait, `AdminSyncController`, `AdminCounterSyncController`, resync routes, commands `sync:*`, `data:sync-actual`, `audit:g4-numbering`; schedules | `NoOfflinePathsScanTest` (strict), route-list snapshot |
| T4.4 | Reversible migrations: drop feed tables, `sync_events`, `counter_sync_commands`, offline columns, `users.offline_hash`, offline settings rows; move merge aliases (Q3) | `MigrationRoundTripTest` (up/down/up on MySQL) |
| T4.5 | Delete obsolete tests (inventory M) after their rules are re-asserted (T1.3) | suite green |

## W5 — Admin panel and MCP

| ID | Task | Test |
|---|---|---|
| T5.1 | Counters page: connected/disconnected, latency, last bill, last salesperson, last error; remove offline/unsynced/grace | `CountersPage.dom.test.tsx` |
| T5.2 | Saves & Connection Health page (replaces Sync Center); permission module rename | `SavesHealthPage.dom.test.tsx`, `AdminUncertainSavesTest`, `AdminCounterHealthTest` |
| T5.3 | Numbering page: settings + preview + 16-char guard, series lock/audit, gaps, void with reason | `NumberingPage.dom.test.tsx`, `SeriesLockTest` |
| T5.4 | Devices, Features, Settings, Dashboard, Notifications, AuditLogs, types, i18n: remove offline items; `ConflictModal` → `StaleEditModal` | dom tests + scan |
| T5.5 | Upgrade status view (counters not on 3.0.0 / unsent items) | `UpgradeStatusTest` |
| T5.6 | MCP: counters/dashboard/device tools to connection health; rename `OfflineError` | `mcp-server/tests` |

## W6 — Jobs

| ID | Task | Test |
|---|---|---|
| T6.1 | `numbering:gaps` daily + owner alert, likely-cause classification **(WIP: verify)** | `GapDetectionTest`, `VoidNumberAuditTest` |
| T6.2 | `reconcile:daily` (documents ↔ stock ledger ↔ party ledgers ↔ reports ↔ tax) + alert | `DailyReconciliationTest` |
| T6.3 | Heartbeat → `counter_connection_events`, pruning | `CounterHeartbeatTest` |

## W7 — Migration of existing installs

| ID | Task | Test |
|---|---|---|
| T7.1 | `numbering:dry-run` / `migrate --prove` **(WIP: verify)** on a production copy | `NumberingMigrateTest`, proof report |
| T7.2 | Shell `upgrade/` reader: old DB read-only, queued items with original keys | Rust unit tests on fixture DBs |
| T7.3 | Upgrade screen: flush, report, block on failure, export for support | `upgradeFlush.test.tsx` (queued items / empty queue / failure mid-flush) |
| T7.4 | Secure wipe + keep prefs/token; server records completion | `upgradeWipe.test.ts`, disk inspection on fixture |
| T7.5 | Cutover kit: minimum-version switch, 426 copy, 3.0.1 removal list | `VersionRolloutTest` |

## W8 — Verification

| ID | Task | Evidence |
|---|---|---|
| T8.1 | Strict repository scan in CI (`no-offline-scan`: code, settings, strings, routes, tables, docs) | CI job fails on a planted string |
| T8.2 | Numbering: 20 counters × 1,000 invoices (MySQL) consecutive, no gaps/dupes; forced rollbacks; cancellation; FY rollover; two stores; drafts/held bills consume none | `SequenceConcurrencyTest` report |
| T8.3 | Behaviour per module with network blocked mid-use; reconnect; no loss/duplicate; two counters at once | browser e2e report |
| T8.4 | Disk inspection after every module: only prefs + token | listing in report |
| T8.5 | Performance: targets recorded; load test 20 counters | `test-reports/perf/3.0.0.md` |
| T8.6 | Browser run of the same front end with fallbacks | e2e report |
| T8.7 | Docs: constitution, DEV/SYN/SET, build prompt, plan, data model, API, traceability, change log of IDs | doc diff |
| T8.8 | Verification report | `specs/cr/2026-12-05-online-only-web-app/verification.md` |

## Definition of done

All suites green (SQLite + MySQL + front end + admin + MCP); strict scan clean; disk inspection clean;
targets met and recorded; browser run passes; every ID in spec-delta §2 has a traceability row and a
guarding test; 3.0.1 removal list empty.

---

## Progress log

Approved with defaults on 2026-12-05. Branch `cr/online-only-web`; baseline tag `pre-online-only` (`a9fe690`).

| Date | Task | Commit | State |
|---|---|---|---|
| 2026-12-05 | T0.1 tag, WIP checkpoint, baseline record | `b89afca`, `b546854` | done — `test-reports/online-only/baseline.md` |
| 2026-12-05 | T0.2 production dump + restore drill | — | **owner action** (no production access from here) |
| 2026-12-05 | T0.4 phpunit memory | `b546854` | done |
| 2026-12-05 | T0.5 `specs/phase2-offline.md` | `b546854` | done |
| 2026-12-05 | T1.2 / T1.9 counter series removed; `GET /api/numbering/series` | `9ec4500` | done |
| 2026-12-05 | T1.1 (Q12) compact format `INV/2627/000001`, padding 6, full type set | `9886c88` | done |
| 2026-12-05 | T1.2 POs, requisitions, expenses on the store series | `420892c` | done |
| 2026-12-05 | T1.5 billing gate on every counter write (router scan); version floor refuses reads too; cutover switch | `11b1936` | done |
| 2026-12-05 | T1.4 live notices (StoreNotice on `private-store.{id}`, after commit; device channel auth; context `realtime`) | `ea2aa93` | done |
| 2026-12-05 | T1.7 search: in-stock batch count, limit 20, server budget 50 ms (SQLite p95 45.3 ms) | `f3dcd56` | done — re-measure on MySQL |
| 2026-12-05 | T1.8 all 32 counter reports on `GET /api/till-reports/{key}` | see git log | server done (SQLite only); screens switch in T3.7 |
| 2026-12-05 | T2.1 `lib/platform` seam (print, tokens, files, scanner, updater, window) + browser fallbacks; `platformBoundary.test.ts` and `eslint src` both read `frontend/platformLedger.json` (24 shell + 30 storage files of recorded debt, each with the task that clears it) | `dff4077` | done — adapters built, no consumer rewired yet; `npm run lint` added (eslint 9 + typescript-eslint, boundary rules only) |
| 2026-12-05 | T2.2 `lib/prefs` is the only persistent store: every key carries `lamsuite_pref_`, a 2.5.x key is adopted on first read and deleted behind it; workspace theme, language, per-caller prefs (C7) and `config/env`'s api/hub pointer moved onto it; `localStoreInventory.test.ts` pins the 28 keys a device still holds, each with the task that takes it off the disk; ledger now 23 shell + 26 storage, and its stale W3 hints corrected | `70df175` | done — grid/print/report/import keys stay where they are until their own W3 task moves them, credentials and the store registry under T2.7, DB/feed/LAN under T4.1–T4.2; full vitest 1556 passed, `PosChangeLine.dom` timed out under parallel workers and passes 4/4 alone (known contention flake); no real 2.5.x install was upgraded |
| 2026-12-05 | T2.3 `lib/data/memoryCache.ts` (60 s / 10 s caps the caller cannot extend, tag-based invalidation, an answer in flight when the store switches never lands) + `lib/data/liveNotices.ts` (Reverb over the Pusher protocol, channel signed by `/api/broadcasting/auth`, backoff reconnect, cache emptied across a gap); both exported from the data seam, nothing rewired yet | `adfeeb5` | done — 24 tests fake the socket, so ONL-012's 5 s target is proven at protocol level and still unmeasured against a live Reverb; screens join the cache as their W3 task moves them |
| 2026-12-05 | T2.4 `ConnectionIndicator` mounted in the shell header: connected / slow / no connection plus the latency the probe actually timed, and "Checking link…" until a probe has answered (ONL-002 forbids a guessed state); the banner sentence is now pinned as a literal in `connectionBanner.test.tsx`, not only compared with the constant that renders it | `9b677e0` | done — `posCartService.finalizeCart` refuses with that same sentence, and purchases/returns/debit notes read `connectionStore.serverActionsBlocked()`, so the words are load-bearing; **not** yet seen live: the chip needs an activated counter to reach the shell (the probe path itself was measured against a running backend — 401 in 63 ms, i.e. "answered" not "absent"); `useServerActionsBlocked()` still has no screen consumer |
| 2026-12-05 | T2.5 verified rather than rebuilt: `writeResolver.test.ts` (10) covers straight-through save, refusal-without-polling, ask-before-resend after a `TransportError`, one same-key resend when the server says `not_saved`, the bounded 500 ms → 8 s ladder inside a 60 s deadline, `needs_attention` when the answer never comes, a "saved" that names no document, and a second save refused mid-flight; `uncertainSaves.test.tsx` (5) covers the panel's rows, its same-key retry, and dropping a row once it files; the server half is `WriteStatusTest` + `WriteResolutionTest` (12, green on SQLite) including a stale `processing` row resolving from the document's existence | — | **kill-mid-save is not safe today, and the row's e2e does not exist.** The till mints the bill's key per click (`ext_${Date.now()}_${random}`, `posCartService.ts:921`) and `uncertainSavesStore` is memory-only, so a process killed between send and answer leaves the next boot with no key to ask about: the restored draft, saved again, files a **second** invoice under a fresh key. The server would replay happily — the ledger matches on `request_hash` and answers `IDEMPOTENCY_KEY_REUSED` for a same-key/different-body call — it is only ever given one key inside a session. **Needs the owner's choice:** (A) derive the write key from the draft's server id so a restored cart replays it, or (B) ask the server for the counter's unresolved writes at boot and seed the panel (needs a list endpoint). Also found: `UncertainSavesPanel` is mounted only on `SyncCentrePage`, which **T4.1 deletes** — the panel needs a home before W4; and `Layout`'s exit warning ("Exiting leaves it in Failed saves to retry") promises a list that does not survive the exit, same root cause as (A)/(B) |
| 2026-12-05 | T2.6 verified, nothing rebuilt: `draftAutosave.test.ts` (5) — debounce, version carried forward, adopt-the-newer on conflict, cart kept when the wire fails, flush/dispose; `draftReload.test.ts` (4) — newest open cart restored whole, discarded/expired skipped; `heldBillCrossCounter.test.ts` (4) — hold names no counter, claim on another counter, scope refusal and claim race surfaced as refusals. Backend `DraftServerRecordTest` + `HeldBillServerRecordTest` + `HeldBillClaimRaceTest` + `HeldBillCrossCounterTest` (17) green on SQLite, including "a draft never consumes a number", "drafts don't cross stores" and ten claimants leaving one winner | — | **the till does not reach any of it yet.** POS Hold/Recall still reads `billingTenderService.holdBill`, an in-memory `Map` (`billingTenderService.ts:110`, called at `PosBillingPage.tsx:3060`): a restart drops held bills and a second counter cannot see them, which is the opposite of ONL-009. No screen imports `draftAutosave`/`recoverOpenDraft`, so ONL-003's autosave-and-restore has no boot hook or cart listener either. The move is **T3.2's** (its row names `billingTender` + `PosBillingPage`), and the read side needs a place in the shell start-up that **T4.1** rewrites — both now written as dependencies there rather than left implied |
| 2026-12-05 | T2.7 — the row names `signinServerOnly.test.ts` and `unlockServerOnly.test.ts`, which do not exist; the same rules are already pinned elsewhere and were re-run rather than rewritten: `IdleLock.dom.test.tsx` (12) includes "offline, stays locked: the PIN is checked by the server and by nothing else", "keeps the lock closed when the reached server judged nothing" and "sends nothing but the PIN"; `staffAuthService.serverOnlyCredentials.test.tsx` (4) covers sign-in/admin-unlock/session-unlock refusing without a server and caching no credential; `signinRetired.test.ts` (10) holds SEC-001 (no person signs in at a till). The one local branch still standing was the fallback device uuid written straight to `localStorage` — it is a `lib/prefs` value now, adopted from `lamsuite_client_device_uuid` on first read (`clientDeviceIdentifier.test.ts`, 4), inventory down to 27 keys, ledger 23 shell + 25 storage | `c6044a2` | done for credentials — **two local reads survive on purpose, and both die with `lib/db`:** `staffAuthService` mirrors the roster into `staff_users` (with `password_hash`/`pin_hash` written empty, overwriting whatever 2.5.x cached) and reads it back for `findStaff`/roster lists, and `counterLockingService.hydrate()` reads `counter_locking` so an offline boot still locks on the owner's minutes. Neither holds a credential, so ONL-008 is met; both are the till's own answers, so **T3.2 takes the roster off the mirror and T4.2 takes the table with the database** — the same tables the open "unlock PIN is read once at boot" defect lives on. The `active_staff_session`/`staff_token` entries in the inventory are the wipe that clears them, not writes |
| 2026-12-05 | T3.1 masters read and write through the server: `productsStore`, `partiesStore`, `unitsStore`, `chargeHeadsStore`, `salespersonStore` and `discountSchemaEngine` now answer from `lib/data` (ONL-013 clocks, no device table) and author every row on a till door under an idempotency key, so nothing they send names a `store_id` — the counter's token is the store (R12). Party kinds beyond customers (supplier/doctor/patient) got their doors: `TillMasterController` `storeParty`/`updateParty`/`deleteParty` delegating through `bound()` onto `AdminMasterController` so the panel's rules are the server's rules once, `sort=frequent` from the invoice count, and `default_discount_percent`/`meta` on the row (two migrations). A scanned or unknown id is answered as **missing**, not as a failed request. `BatchCombobox` reads batches on the stock clock; `MastersPage` re-reads after a save and reports a refusal instead of half-writing; `seedProductsData.ts` (1787 lines) is deleted, so a store the backend has no catalog for is an empty store | `b6cbd7b` | done — `serverMasters.test.ts` (19), `partiesStore.test.ts` (14), `unitsStore.lifecycle.dom.test.ts` (7), `chargeHeadsStore.lifecycle.dom.test.ts` (9), `productsAvailability.test.ts` (5), `discountSchemaEngine.lookup.dom.test.ts` (6), `partiesStore.partyState.test.ts` (6), `partiesStore.test.ts` paging fallback; the three `.storeScope.dom` suites died with the scoping they pinned, which the server owns now. The shared fake is `test/mastersServer.ts` (records every call and its key) with `test/mastersFixture.ts` bridging suites whose own module still reads SQLite — **both removed at T4.2**. Two files in the row's set stay on the device on purpose: `partyLedger.ts` builds a balance out of bills, payments and purchase documents, which are **T3.3/T3.4** held-bill reads, and `storeService.ts` mirrors the branch register, which is **T3.10**. Seven modules that keep a ledger of their own (stock decrement, transfers, adjustments, a peer snapshot, cloud delta) now write their device row through `lib/db/legacyMirror.ts` before folding the cache, so ownership moved without a stock figure silently stopping — that file dies with `lib/db`. Found and fixed on the way: `BillDiscountModal` re-seeded itself whenever the bill re-rendered (`currentDiscount` arrives as a fresh object literal), so any background refresh erased the amount the cashier had typed — pinned by `PurchaseEntryBillDiscount.dom.test.tsx`. Ledger: storage debt 25 → 23, shell debt unchanged; backend 77 related tests + the full suite green on SQLite; `tsc --noEmit` and `npm run lint` clean. **Not proven:** a second counter seeing a panel edit (needs two live tills), and MySQL — the whole-suite run still drops one load-dependent test each time, in a different file (`PosChangeLine.dom`, then `ProductPickerModal`), each green alone and green as `src/pages`; 1623 of 1631 passed with the flake excluded |
| 2026-12-05 | T3.2 (shift) — the drawer is the store's: `cashShiftService` no longer mints its own shift id, adds up its own tenders or names the counter it is standing at. Open, close, a drawer movement and the read of the running shift go through `/api/counter/shift/*` behind `lib/data/serverShift.ts`, where the device token picks the counter and that counter's own PIN proves a person stood there. `liveExpectedCash` derives money taken in and paid out from the server's documents, so a float the till never booked cannot inflate a close, and a cash expense — itself a drawer movement (EXP-01) — is deducted once instead of twice. `CashShiftPanel` renders the store's answer; the store-wide day-close consolidation the till used to compute locally is gone | `01b0dcd` | done — `cashShiftServer.test.ts` (11) plus `CashShiftPanel.dom.test.tsx` and `multiCounterSimulation.test.ts` (11) green against a mocked server; all three shift writes carry the till's command id, so the transitional unkeyed list went 28 → 26 (`CounterShiftOpenCloseTest` extended, the `approvalGate`/`pharmacistGate` rows moved onto the server's answers, `expenseService` follows the drawer). **Not proven:** a live open/close on the dev backend with real tenders behind it — the panel is tested against a mocked store — and the till's own shift rows still sit in SQLite until T4. |
| 2026-12-05 | T3.2 (charges) — a reopened bill reads its ledgers from the server: `invoiceCharges.ts` lost its direct charge-mirror reads and the priced rows come back from `GET /api/invoices/{id}` through `lib/data/serverInvoice.ts`, so an edit that cannot read them **stops** instead of re-billing a sale without its charges. The two writers that fold charge rows into the invoice cache moved out to `lib/db/invoiceChargeMirror.ts`, named for what they are so T4.2 deletes them with the rest of `lib/db` | `a86ae6e` | done — `invoiceCharges.test.ts`, `serverInvoice.test.ts` and `PosBillingPage.charges.dom.test.tsx` (13 together) green; `invoiceCacheIdentity`, `invoicePullService` and `onlineTransactionService` point at the mirror. No change to the unkeyed list — this is a read path. **Not proven:** a bill created by the legacy intake and reopened after migration, where the server has no charge rows unless the migration carried them (T7). |
| 2026-12-05 | T3.2 (tender) — the tender screen kept three kinds of local truth, all wrong once the store had a second till: its own held-cart list, a duplicate-reference check that only ever saw this counter's invoices, and a day close built from local shift rows. Hold, recall and drop are `lib/data/serverHeldBills` calls; the reference check asks the store over a new `GET /api/payments/reference-usage`, declared `pos.tender` in the action registry so it answers to the screen that tenders; a till that cannot reach the store validates and lets the server refuse the reused reference at save rather than guessing. `lib/billing/distributedHeldBillService.ts` deleted. The store-wide day close carries a command id, so a close that timed out and is asked about again returns the first total instead of re-counting bills that arrived since | `3959812` | done — `billingTenderService.test.ts`, `serverTender.test.ts`, `PosHeldBills.dom.test.tsx` (36 together) green; `HeldBillKeyedWriteTest`, `DayCloseKeyedWriteTest` and `PaymentReferenceUsageTest` added; 4 routes off `KEY_AFTER_TILL_REWRITE` (26 → 22); the dashboard cash-up reads the server's shifts. **Not proven:** two counters recalling the same hold at once on one live backend (the claim refusal is DOM-tested with a mocked 409), and the staff roster still read the `staff_users` mirror until the next slice. |
| 2026-12-05 | T3.2 (roster) — the till held a copy of its staff table, bcrypt hashes and an attempt counter it judged itself. The roster is now a paged server read (`lib/data/serverStaff.ts`) and create, edit, delete, unlock and PIN reset are keyed writes, so a command that timed out can be asked about through `/api/writes/{key}` and never runs twice; a refused one leaves nothing queued and no local copy to be mistaken for the store's answer. A weak credential is still rejected before it leaves the machine. The manager-credential gate in `staffAuthService` pairs the terminal to a counter on the device token alone, and the guard rewritten in `signinRetired.test.ts` asserts that structurally — no `Authorization`, no `Bearer`, `X-Device-Token` on the way out and `/api/till/staff` on the way in | `4f04329` | done — `serverStaff.test.ts` + `staffAuthService.dom.test.ts` (14 together) green; `StaffKeyedWriteTest` (4) covers a create with no key, a retried create making one account, a retried unlock unlocking once, and a refused create retrying under the same key; 5 routes off the unkeyed list (22 → 17). **Not proven:** the known PIN-staleness defect (the till reads `pin_set` once at boot — separate open item, untouched here) and a live reset against the dev backend from a second counter. |
| 2026-12-05 | T3.2 (drafts) — the cart the cashier is typing is the store's draft, not this machine's memory: `lib/billing/posDraftService.ts` owns the lifecycle (a debounced autosave of `posCartService.getDraftSnapshot()`, a boot-time `restore()` through `recoverOpenDraft`, a discard when the cart empties and a fresh client-minted `cart-<uuid>` after that), `applyDraftSnapshot` re-resolves each line against the current master but never drops a line, and `PosBillingPage` hangs it on `refreshCartState()` — the one function every cart change and every reset already ends in — instead of ~15 call sites. A draft never draws a number, and a cart loaded from a numbered document (invoice edit, quotation→bill, sales-order recall, all through `hydrateCartFromDocument`) is never drafted, so a reboot cannot resurrect half an edit as a duplicate bill; once the till goes blank it is the operator's own again. A version conflict notifies and stops autosaving rather than overwriting the newer copy | `6d4ae5f` | done — server side: `PUT`/`DELETE /api/drafts/{id}` now run the idempotency door (unkeyed list 17 → **15**, which must reach 0 before T4.1) and `DraftKeyedWriteTest` (6, 42 assertions) covers autosave-without-key → 422 with no row, a retried autosave moving the cart once, the next keystroke being a new command, a retried discard discarding once, and a stale 409 `DRAFT_VERSION_STALE` whose key `/api/writes/{key}` reports `not_saved` before the corrected save reuses it. Client side: `posDraftService.test.ts` (7), `PosCartDraft.dom.test.tsx` (4 — driven by a real barcode scan so `refreshCartState()` actually fires), `draftAutosave.test.ts` (7), `dataSeam.contract.test.ts` (12). Backend full suite 1784 tests / 18020 assertions (4 skipped), the T3.2 door + keyed suites 37 / 246, `tsc --noEmit` clean, eslint clean but for three pre-existing `noInlineConfig` warnings, frontend suite 240 of 241 files green — the failure is the load-dependent scan-perf test in `posCartService.test.ts`, green when run alone. **Not proven:** two counters autosaving the same draft at once (the version guard is unit-tested, never race-tested live), a draft expiring server-side while a till still holds it, and recovery after a real reboot of the Tauri build — the boot path is tested against a mocked store. |
| 2026-12-05 | T3.3 (register) — the bills list is one store page: `BillsPage.tsx` asks `GET /api/invoices` once with the cashier's own filters (`search`, `payment_mode`, `status`, `counter_code`, the store's calendar-day window), shows the store's `total` and `total_store_invoices` on the bar, and a store that will not answer is a failed load instead of the device's cache. Gone with it: the unsynced badge, the "waiting to sync" banner, the button that downloaded twelve months of history onto one machine, the pending-sync count, and the empty state that named one of the developer's own stores. Pinned by `BillsPage.bills.dom.test.tsx` (4), whose last test reads the page's source so the cache and the pull service cannot come back | `570ab4f` | done — see the chunk below for the drawer |
| 2026-12-05 | T3.3 (management) — a bill's detail, trail and receipt are the store's: `invoiceManagementService.ts` is free of `sqliteStorage` (0 references). The detail, the compliance registry and the charge ledger all come from the one `GET /api/invoices/{ref}` — so the POS edit screen stopped asking the same door twice and refuses to open a bill it cannot read — and the revision history the drawer renders is the store's `AuditLog` trail, which `InvoiceController` now answers (actor = the operator at the keyboard, else the approver, else the account; the reason and the money before/after filed with it, mirrored by `InvoiceCancellationService` on a void). The three money/shape writes each go through `writeResolver` on their own key: `inv_edit_*` → `PUT /api/invoices/{id}`, `inv_cnl_*` → `POST /api/invoices/{id}/cancel`, `inv_rcpt_*` → `POST /api/payments/customer`, and lock/unlock through `apiRequest` with the counter's own headers, so no body names a `store_id` (R12). The shared fake `test/billServer.ts` mirrors the controller's filters, paging, receipt refusals and trail wording, so a test asserts **which door the till asked** rather than what its own database held | `dd74a23` | done — `invoiceManagementService.test.ts` (16: register paging, date-shaped searches becoming a same-day window, `computeDiff`, revision with the store's re-priced total, EXP-02 charge re-post, a revision that sends no charges re-posts the store's ₹100 courier, cancel + refund, `DAY_CLOSED` refusal with no retry and nothing held, an unanswered write held under the same key, receipt happy path, walk-in receipt refused before any door, 404 vs 502, unlock), `invoiceComplianceRefresh.test.ts` (4, re-reads on demand and shows a withdrawn IRN), `BillsPageReliability.test.ts` (7), `BillsPage.drawer.dom.test.tsx` (3, mounted page: the store's trail on screen, a receipt filed under `inv_rcpt_till_key_drawer_*` with the tenders re-read to (2) and no `PUT`/`DELETE` at all, and the store's 422 shown with the figures unchanged), `backend/tests/Feature/InvoiceEditTrailTest.php` (6/35). Ledger: storage debt 23 → 22, `pages/BillsPage.tsx` dropped from `platformLedger.json`. Frontend `tsc --noEmit` clean, `eslint` clean, full suite 1698 passed / 7 skipped; backend `phpunit` 1790 tests, 4 skipped (MySQL-gated). **Not proven:** everything here runs against the fake, not a live `127.0.0.1:8000` — the printed PDF of a revised bill, a receipt against a real customer account, and a second counter's edit appearing on this register are still only T8 evidence; MySQL untested (T0.3 blocked). Four modules in this row's set stay on the device and are the next chunks: `salesReturnService.ts` (18 `sqliteStorage` references), `customerDebitNoteService.ts` (18), `documentLockService.ts` (5, to delete) and `posSalesReturnService.ts` (3) |
| 2026-12-05 | T0.3 MySQL concurrency gate | — | **blocked**: local Homebrew `mysqld` fails to load `libprotobuf-lite.28.2.0` (needs `brew reinstall mysql` or a CI/staging MySQL) |
| — | T1.6 rename `sync_idempotency_keys` → `write_idempotency_keys` | — | deferred to W4 so the legacy intake keeps working through the flush window |

Corrections to the approved package found while implementing:

- **Q12 "CDN" withdrawn.** The customer debit note is the customer's own document and number (registered
  like a supplier bill); the store does not number it. The credit notes the store issues against it use
  the SRN series. Added instead: purchase requisition (`PRQ`), which had its own MAX+1 numbering.
- **Q12 tails as built:** INV, SRN, PUR, PRN, QUO, PO, PRQ, RCT, PAY, ADJ, TRF, EXP. `{FY}` prints the
  compact year (2627); `{FY_LONG}` prints 2026-27.
- **Transitional idempotency list.** `CounterWriteDoorCoverageTest::KEY_AFTER_TILL_REWRITE` names 27 counter
  writes that are gated but still accept a call without an idempotency key, because today's till calls them
  with a plain fetch. Each comes off the list as its screen moves to the keyed transport (W2/W3); the list
  must be empty before W4.
- **Report figures that differ from the till's local versions** (intended; confirm on real data in T3.7):
  - sales register "All bills" includes cancelled bills;
  - GSTR-1 B2C Large uses `gst.b2cl_threshold`, default ₹1,00,000 (till: ₹2,50,000) — owner's accountant to confirm;
  - GSTR-1 header-only bills report the rate their header implies (till: assumed 12%);
  - item-wise purchase takes a return's tax off the cost (till added it when the line stored no `total_tax`);
  - gross and daily profit cost a line from its product's batch (till fell back to 70% of selling rate when the line had no batch id);
  - purchase register lists supplier bills only (returns have their own register);
  - supplier and customer ledgers count a recorded payment once and open with the prior balance;
  - stock movement ledger reads the server stock ledger, so adjustments, transfers and opening stock appear;
  - GSTR-3B and GST slab figures come from the admin panel's working paper.
- **Filter names for T3.7.** The server takes `from`, `to`, `q`, `sort`, `dir`, `page`, `page_size` and
  snake_case filters (`payment_mode`, `payment_status`, `has_charges`, `stock_filter`, `threshold_days`,
  `dormancy_days`, `movement_type`, `itc_eligibility`, `section`, `supplier_id`, `customer_id`, `patient`).
- **Version floor now covers reads.** The 12-04 build let an old build read; CR 2026-12-05 Step 2.9 says it
  must not operate, so reads below the floor get 426 too (heartbeat and counter context stay open).
- **T2.4 copy: the row's ASCII ellipsis is a typo, not a change.** The row writes
  `Reconnecting...` while ONL-002 in the 12-04 spec and the shipped
  `OFFLINE_BANNER_TEXT` both use `Reconnecting…` (U+2026). The requirement's wording was
  kept and pinned as a literal; say the word if the three dots are wanted instead.
- **T2.4 left alone: ONL-002 calls a link slow above 800 ms, the probe says 1500**
  (`DEFAULT_SLOW_AFTER_MS`, `lib/data/serverHealth.ts`, from the 12-04 build). The chip only
  reports what the probe decided, so this is a threshold decision for the owner rather than
  a bug in the indicator — changing it moves when operators start seeing the amber banner.
- **Defect fixed in legacy intake:** a pushed bill with its own identity was matched on a number another
  document already held and overwrote it. It now matches on identity, and on the number only for rows
  without one.
