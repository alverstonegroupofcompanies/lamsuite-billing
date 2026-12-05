# Task Delta — Online-only phase 1 and continuous store numbering

**CR:** 2026-12-04 · **Baseline:** v2.5.8 · **Release:** 3.0.0 · **Status:** DRAFT, awaiting approval
**Rule for every task: the named test is written first and must fail for the right reason before the code change.**
**Siblings:** [impact-analysis.md](impact-analysis.md) · [spec-delta.md](spec-delta.md) · [plan-delta.md](plan-delta.md)

---

## 1. Waves

| Wave | Theme | Requirements | Ships |
|---|---|---|---|
| **W0** | Spikes and safety net | — | MySQL concurrency rig, benchmark corpus, legacy-door kill switch, offline flush-check |
| **W1** | Server numbering core | DOC-001…011, P-DOC-NUMBER R1–R11 | tables, allocator, formatter, gap command, rollback safety |
| **W2** | Live doors and the write ledger | ONL-001, ONL-004, ONL-011; R2, R3 | `RequireIdempotencyKey`, write status, live doors for every document type |
| **W3** | Till seam, connection and drafts | ONL-002, ONL-003, ONL-005, ONL-010 | data seam, banner, drafts, resolver, failed/uncertain list |
| **W4** | Holds, credentials, gates | ONL-007, ONL-008, ONL-009 | server held bills, server-only PINs, blocking gates |
| **W5** | Removal and cache decision | ONL-006, ONL-011; DOC-013 | delete offline paths, search measurement, ADR 0004, optional cache |
| **W6** | Admin surface | DOC-012, DEV-001…004, SET-001…004, SYN amendments | numbering screen, counter health, uncertain saves |
| **W7** | Migration, canary, close-out | DOC-014; all | dry-run/migrate/proofs, version gate rollout, verification report |

W1–W2 gate everything; W3 needs W2's contract; W4 needs W3's seam; W5 needs W3 alive; W6 needs W1/W2 data;
W7 last.

---

## 2. Tasks

### W0 — Spikes and safety net

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T0.1 | MySQL concurrency rig: 20 parallel workers, isolated schema, `innodb_flush_log_at_trx_commit=1`, CI job | `backend/tests/Concurrency/RigTest.php` (skipped without `MYSQL=1`) | 20 workers commit; harness reports distinct/ordered counts |
| T0.2 | Benchmark corpus command (100k products, 20k parties, 2k salespeople) for search and numbering load | `backend/tests/Feature/Perf/CorpusCommandTest.php` (skipped without `PERF=1`) | corpus seeded; counts asserted; rerunnable |
| T0.3 | Legacy-door kill switch (`numbering.legacy_doors`) around `/api/sync/push` document doors | `LegacyDoorSwitchTest.php` | doors 410 when off, work when on; other push types unaffected |
| T0.4 | `offline:flush-check` command (read-only report of queued offline documents and their lease numbers) | `OfflineFlushCheckTest.php` | report lists each item with server-presence verdict; changes nothing |

### W1 — Server numbering core

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T1.1 | `document_sequences`, `document_numbers`, `document_sequence_changes` migrations and models | `DocumentSchemaTest.php` | constraints: unique (store,type,FY,number), unique serial, indexes present |
| T1.2 | `FinancialYear` resolver and `NumberFormatter` (prefix rendered per FY, padding, no truncation, 16-char guard) | `NumberFormatLengthTest.php`, `FinancialYearTest.php` | 16/17-char cases exact; serial overflow keeps digits; refusal code exact |
| T1.3 | `NumberAllocator` inside the caller's transaction; `ensure` seeds from SET-001 settings | `NumberAllocationTest.php` | first issue locks series; next number correct; settings honoured |
| T1.4 | Rollback safety: exception after increment, deadlock retry, simulated kill | `NumberRollbackTest.php` (kills a child process mid-txn on MySQL) | serial unconsumed; no registry row; gap report clean |
| T1.5 | Concurrency: 20 × 1,000 invoices plus returns/purchases | `SequenceConcurrencyTest.php` (`MYSQL=1`) | 20,000+ distinct consecutive in commit order, zero gaps/dupes; p99 recorded |
| T1.6 | Store isolation and counter independence | `StoreIsolationNumberingTest.php`, `StoreSequenceOwnershipTest.php` | two stores overlap freely; counter change doesn't move numbers |
| T1.7 | FY rollover across 31 Mar → 1 Apr; configured start date; locked previous FY | `FinancialYearRolloverTest.php` | serial restarts, prefix changes, old FY refuses |
| T1.8 | Date rules: server TZ stamp, back-date below last, override with permission + reason, GST/FY lock | `BackdateRefusedTest.php`, `BackdateOverrideAuditTest.php`, `StoreTimezoneStampTest.php` | exact error codes; audit rows; TZ respected |
| T1.9 | Canonical document types/aliases; draft/held/quotation-draft take no number | `DraftConsumesNoNumberTest.php`, `DocTypeAliasTest.php` | registry unchanged; aliases normalised |
| T1.10 | Cancellation keeps number, status flips; client number never adopted | `CancellationKeepsNumberTest.php`, `ClientNumberNotAdoptedTest.php` | registry `cancelled`; server number returned regardless of payload |
| T1.11 | Wire allocator into invoices, sales returns, quotations (issue), purchases, purchase returns, payments, adjustments, transfers | `ServerDoorCoverageTest.php` | one server number per door; no client-number path remains |
| T1.12 | `numbering:gaps` daily command + owner alert | `GapDetectionTest.php`, `VoidNumberAuditTest.php` | holes listed with cause; void with reason explains the hole |

### W2 — Live doors and the write ledger

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T2.1 | Extend `sync_idempotency_keys` with outcome/document pointer; `RequireIdempotencyKey` middleware on every live door | `IdempotencyEveryDoorTest.php` (route scan) | every door 422 without the header; none missing |
| T2.2 | Ledger lifecycle change: keep `in_progress` on exception + reaper; saved/not_saved outcomes | `LedgerCrashRowTest.php`, `LedgerReaperTest.php` | kill mid-write leaves resolvable row; reaped after cutoff |
| T2.3 | `GET /api/writes/{key}`: saved/not_saved/in_progress, store-scoped, document pointer | `WriteStatusTest.php` | exact bodies; cross-store 404; no leak |
| T2.4 | Replay identical key → same document + number; changed body → 409 | `IdempotentReplayTest.php`, `DoubleSubmitTest.php` | one row; same number; 409 code |
| T2.5 | Counter-authenticated doors: sales return, purchase return, quotation draft/issue, customer/supplier payment | `ReturnDoorTest.php`, `QuotationDoorTest.php`, `PaymentDoorTest.php` | device auth enforced; numbers server-assigned; v1 routes untouched |
| T2.6 | Invoice/purchase/stock doors: ignore client number, return canonical doc with stock effect | `CanonicalReplyTest.php`, `ServerAssignedNumberTest.php` | reply matches DB; stock ledger rows in same txn |
| T2.7 | Two tabs / double click on finalize | `TwoTabsTest.php` | one invoice, second shows the same document |
| T2.8 | Timeout/drop simulation → status resolves saved or retries safely (server side) | `WriteResolutionTest.php` | no duplicate; status truthful |

### W3 — Till seam, connection, drafts

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T3.1 | Data seam interfaces + `serverDocuments`/`serverMasters`/`serverSearch` implementations; screens migrated | `dataSeam.contract.test.ts` | screens compile against the seam only; no direct fetch in pages |
| T3.2 | `writeResolver` state machine (sending → resolving → saved/not_saved/needs_attention) | `writeResolver.test.ts` | every transition and deadline asserted; no blind retry |
| T3.3 | Connection store + full-width banner, exact copy, only server actions blocked | `connectionBanner.test.tsx`, `offlineBlocksOnlyServerActions.test.tsx` | banner copy exact; typing works offline; buttons disabled |
| T3.4 | Backoff with jitter, auto-resume, slow ≠ disconnected | `connectionBackoff.test.ts` | schedule within bounds; resume flips to connected |
| T3.5 | Drafts: debounced autosave, versioning, reload after restart/crash, expiry | `draftAutosave.test.ts`, `draftReload.test.ts` | cart restored exactly; no number consumed (server test T1.9) |
| T3.6 | Save renders canonical reply (number, totals, tax, stock effect) | `canonicalRender.test.tsx` | local preview replaced; receipt uses server number |
| T3.7 | Failed/uncertain list with outcomes and retry (same key) | `uncertainSaves.test.tsx` | rows, reasons, actions; resolved row links to document |
| T3.8 | Local store inventory: prefs + token + optional cache only | `localStoreInventory.test.ts` | no business tables; token from secure storage |
| T3.9 | Kill the app mid-save, reopen | `killMidSave.test.ts` (Playwright) | draft restored; status resolves; no duplicate |

### W4 — Holds, credentials, gates

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T4.1 | Server held bills: create/list/claim with row lock and scope | `HeldBillServerRecordTest.php`, `HeldBillClaimRaceTest.php` | one winner under concurrency; scope `counter` refuses other counters |
| T4.2 | Recall on another counter restores a draft | `HeldBillCrossCounterTest.ts` + backend test | cart restored; hold row consumed |
| T4.3 | Server-only unlock/approval/pharmacist/one-time PINs; remove offline-cache endpoints | `PinServerOnlyTest.php`, `HashNeverServedTest.php` | no hash in any response; lockout + remaining attempts server-side |
| T4.4 | Suspension, counter revoked/locked, below-minimum version block billing (server + till) | `SuspensionGateTest.php`, `CounterStatusGateTest.php`, `VersionGateTest.php`, `blockedBilling.test.tsx` | exact codes `STORE_DISABLED`, `COUNTER_REVOKED`, `COUNTER_LOCKED`, `APP_VERSION_TOO_OLD`; reads still allowed |

### W5 — Removal, search decision, no-offline proof

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T5.1 | Remove offline write paths and lease/queue/offline-auth modules from the till; unregister routes | `NoOfflinePathsScanTest.php` + `noOfflineModules.test.ts` | scan allow-lists only `phase2/` and migration commands |
| T5.2 | Delete `counter_sequences` write paths; keep read-only adapter for migration | `NoCounterSeriesScanTest.php` | no lease endpoint registered; adapter reads only |
| T5.3 | Search endpoint (products/parties/salespeople) with timings instrumented | `SearchLatencyTest.php` (`PERF=1`) | p95 < 100 ms on corpus; query plan indexed |
| T5.4 | ADR 0004 measurement run — decide cache on/off | `searchDecision.test.ts` contract + recorded report | decision and numbers in the ADR; endpoint unchanged if server passes |
| T5.5 | If cache adopted: snapshot + changed-since + notice refresh, read-only | `readCache.test.ts`, `cacheNeverWritesTest.ts` | save revalidates on server; cache delete loses nothing |
| T5.6 | Repository-wide scan: no `takeLeasedNumber`, `offline_durable_queue`, `offlineStaffVault`, `counterGrace` in phase-1 code | `NoOfflinePathsScanTest.php` expanded | zero hits outside `phase2/` |

### W6 — Admin surface

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T6.1 | Numbering settings screen with live preview and 16-char refusal | `NumberingSettingsPage.test.tsx`, `FormatPreviewTest.php` | preview matches allocator; over-limit refused |
| T6.2 | Series lock + audited change + void with reason | `SeriesLockTest.php`, `SeriesChangeAuditTest.php` | edit refused after first issue; reason required |
| T6.3 | Counters list phase-1 columns from heartbeat | `CountersPage.test.tsx`, `CounterPayloadTest.php` | connected age, latency, last bill/salesperson/error; no offline columns |
| T6.4 | Counter health timeline from `counter_connection_events` | `AdminCounterHealthTest.php`, `CounterHealthPage.test.tsx` | drops/failures/uncertain resolutions with times |
| T6.5 | Failed and uncertain saves screen + resolve | `AdminUncertainSavesTest.php` | outcome filter; resolve action audited |
| T6.6 | Diagnostics measured, not random | `AdminDiagnosticsTest.php` | no `rand(` in the payload; values from telemetry |
| T6.7 | Remove per-counter series editor; held-bill recall scope setting | `DevicesPage.test.tsx`, `AdminSyncSettingsTest.php` | editor gone; scope enforced in claim |

### W7 — Migration, canary, close-out

| ID | Task | Test (first) | Verify |
|---|---|---|---|
| T7.1 | `numbering:dry-run` report (highest serial, proposed start, duplicates) | `NumberingDryRunTest.php` | writes nothing; report exact |
| T7.2 | Duplicate legacy numbers abort the switch atomically | `NumberingMigrateDuplicateTest.php` | rollback; store untouched; rows listed |
| T7.3 | `numbering:migrate` backfills legacy registry, seeds sequences above highest, proves no duplicates | `NumberingMigrateTest.php` | old numbers unchanged; next allocation = highest+1; proof file |
| T7.4 | `offline:flush-check` gate blocks a store with unresolved offline items | `OfflineFlushGateTest.php` | switch refused with item list |
| T7.5 | Version gate rollout: v2 client blocked from billing, allowed reads; kill switch restores legacy doors | `VersionRolloutTest.php` | 426 on billing; legacy doors when switch on |
| T7.6 | Canary store end-to-end (live) | manual + `CanaryChecklist.md` | bill, return, purchase, hold cross-counter, timeout resolve, admin screens |
| T7.7 | Docs and traceability merged; verification report | doc diff | every ID has a status and a test link |

---

## 3. Required-test coverage map (CR §Tests)

| CR test | Tasks |
|---|---|
| 20 counters, 1,000 invoices parallel, gapless/duplicate-free | T1.5, T0.1 |
| Returns and purchases under concurrency | T1.5, T2.5 |
| Two stores independent | T1.6 |
| Kill server/DB mid-transaction | T1.4, T2.2 |
| Timeout/dropped response + idempotent retry | T2.3, T2.8, T3.2 |
| Double submit / two tabs | T2.4, T2.7 |
| Cancellation keeps number | T1.10 |
| FY rollover 31 Mar → 1 Apr, prefix change | T1.7 |
| 16-character limit | T1.2, T6.1 |
| Drafts/held bills consume no number | T1.9, T4.1 |
| Held bill recalled on another counter | T4.1, T4.2 |
| Connection loss while typing: cart stays, banner, resume, no loss/duplicate | T3.3, T3.4, T3.9 |
| Crash/restart reloads draft | T3.5, T3.9 |
| Server-only PINs | T4.3 |
| Suspended store / revoked counter / old version block | T4.4 |
| Search < 100 ms | T5.3, T5.4 |
| Save-to-confirmation target | T2.6, plan §9 harness |
| Load with many counters | T1.5, T0.1 |
| Repository scan proving no leftover queue/lease/offline paths | T5.1, T5.2, T5.6 |

---

## 4. Verification report template

```markdown
# Verification — phase 1 online-only / <date> / <commit>

## Scope
Requirements: ONL-001…011, DOC-001…014, DEV-001…004, SET-001…004. Tasks: <IDs>.

## Automated
- <suite> — <passed/failed> (<n>), command: <command>
- Concurrency gate: 20 × 1,000 on MySQL — <distinct/gaps/dupes, p99>
- New tests first-failed evidence: <sha or log excerpt>

## Live evidence
| Check | How | Result |
|---|---|---|
| 20 counters bill concurrently | script | numbers consecutive, 0 gaps |
| Kill -9 mid-save → reopen | till log + status call | draft restored, one document |
| Drop network while typing | devtools throttle | banner copy exact, cart intact, resumes |
| Hold on counter A, recall on B | steps | cart restored, claim atomic |
| Wrong PIN 5× | steps | server lockout, no hash on the wire |
| Suspended store bills | toggle | refused, reason shown |
| FY rollover | clock override | serial restarts, prefix changes |
| Admin numbering/gaps/audit | screens | matches DB |

## DB evidence
document_sequences next_number; document_numbers ranges and duplicate count = 0;
sync_idempotency_keys outcomes; counter_connection_events sample.

## Performance
search p95, save p95, commit p95 vs budgets (plan §9).

## Not tested / known gaps
- <explicit list>

## Sign-off
Owner: ______  Date: ______
```

---

## 5. Dependencies and ordering

- W1 blocks W2 (allocator before doors), W2 blocks W3 (contract before client), W3 blocks W4 (seam before
  holds/PINs), W3 blocks W5 (remove only what the seam replaced), W1/W2 block W6, everything blocks W7.
- T0.1 must be green before T1.5 is attempted; T0.3 before T4.4; T0.4 before T7.4.
- Removing `counter_sequences` writes (T5.2) cannot land before T7.3 proves the migration, or a rollback
  loses the only numbering source. Sequence: migrate on staging → canary → remove.

---

## 6. Definition of done (whole CR)

1. Every ONL/DOC/DEV/SET requirement and every P-ONLINE-ONLY/P-DOC-NUMBER rule has a passing test named
   above, including failure injection and the MySQL concurrency gate.
2. No phase-1 build contains an offline business write path, lease, queue or credential cache; the scan
   proves it.
3. Live verification recorded for each scenario in §3 on till A, till B, admin panel and server DB.
4. Performance budgets in plan §9 measured and met on the reference machine.
5. Migration run on a copied production dataset with a duplicate-free proof report; old numbers unchanged.
6. Constitution, specs, module docs, OpenAPI and traceability merged; `phase2-offline.md` complete with
   every moved ID.
7. Verification report signed; untested items listed honestly.
8. No application code merged before this CR is approved.
