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
| T3.2 | POS billing, settlement, tender, charges, shift | `lib/billing/{billingTender,posCart,invoiceCharges,cashShift}`, `PosBillingPage` |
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
