# Impact Analysis — Online-only, web-app model; continuous store numbering

**Change request date:** 2026-12-05
**Baseline:** `main` @ `a9fe690` (v2.5.8) + uncommitted 2026-12-04 work in the tree
**Status:** DRAFT — no application code changed by this CR. Awaiting owner approval.
**Siblings:** [removal-inventory.md](removal-inventory.md) · [spec-delta.md](spec-delta.md) ·
[plan-delta.md](plan-delta.md) · [task-delta.md](task-delta.md)
**Supersedes:** the open parts of [`cr/2026-12-04-online-only-continuous-numbering`](../2026-12-04-online-only-continuous-numbering/impact-analysis.md)

---

## 1. Why a second CR one day after the first

The 2026-12-04 CR made phase 1 online-only for **writes** but deliberately kept three offline remnants:

| Kept by 2026-12-04 | This CR (2026-12-05) says |
|---|---|
| An optional read-only **local cache** of products, batches, parties, salespeople, gated by ADR 0004 | **No business data on disk at all.** Only in-memory caches with expiry. (Decision 2, Step 2.2) |
| The **change feed** (`change_log`, cursors, epochs) as the phase-2 hook and cache source | **Remove** change-log and cursor endpoints and tables. Live freshness comes from WebSocket notices. (Step 4) |
| Queue tables and offline policy keys "as schema only", legacy push doors behind a kill switch | **Nothing offline stays switched off or hidden.** Removed after the flush window. (Decision 2) |
| No requirement that the front end runs in a browser | **The same front end must run in a browser**; native features behind an interface with browser fallbacks. (Decision 5) |
| Search p95 < 100 ms (server), save p95 ≤ 1.5 s | Search suggestions p95 < **150 ms**, save confirm < **1 s**, screen load < **2 s**, recorded. (Step 2.4) |

Everything else in the 12-04 package — store numbering, live doors, idempotency status, drafts, held
bills, server-only PINs, billing blocks, admin health — is **carried over** with its resolved answers
(MySQL concurrency gate; server decides the date; back-dating rule; DEV/SET module files).

## 2. Where the code actually is today

### 2.1 The 12-04 work is half done and uncommitted

`git status`: 165 modified, 30 deleted, 2 renamed, 71 untracked; **+9,845 / −15,547** lines. Nothing of
it is committed or tagged. Measured on this tree, 2026-12-05:

| Check | Result |
|---|---|
| `tsc --noEmit` (desktop front end) | **passes** |
| Backend `phpunit` (needs `memory_limit=2G`; default 128 MB dies in `RetiredRegistrationPathsTest`) | **1,690 tests, 7 failures, 1 error, 4 skipped.** All 8 are old counter-series tests (`CounterNumberingTest` ×5, `CounterSeriesIntakeTest`, `OnlineFirstBillingTest::test_counter_sequence_block_leasing`, `RemoteCounterSyncTest`) — the series this CR removes. |
| Front-end vitest | not run in this pass (task T0.1) |

What the WIP already contains (verified by file presence, not yet by review):

- **Server numbering core**: `Services/DocumentNumbering/{NumberAllocator, NumberFormatter, FinancialYearResolver, GapReporter, NumberingSettings, LegacyNumberMigrator, LegacyNumberSurvey, DocumentTypes}`, tables `document_sequences`, `document_numbers`, `document_sequence_changes`, commands `numbering:{dry-run,migrate,gaps}`, concurrency tests under `tests/Feature/Concurrency/` and `tests/Feature/Numbering/`. Wired into invoices, purchases, adjustments, transfers, quotations and the admin transaction controller. **`CounterSequenceService` is still referenced by 6 files.**
- **Live doors**: drafts, write status (`GET /api/writes/{key}`), quotations, customer debit notes, till purchase orders, search; `RequireIdempotencyKey`, `EnsureBillingAllowed`; held-bill recall scope; reaper `writes:reap`.
- **Till seam**: `lib/data/*` (connection store + backoff, write resolver, drafts autosave/recovery, server repositories, uncertain-saves store), `ConnectionBanner`, `UncertainSavesPanel`, `BillingBlockNotice`, `CanonicalReceiptView`. Offline queue, lease, grace and credential modules deleted.
- **Not started**: the read model. **105 production files still call `sqliteStorage` (≈1,180 call sites)**; boot still starts the sync runtime and the catalog pull; the Tauri shell still embeds a SQLite engine; `onlineTransactionService` still has an `offline` state; the Sync centre page and LAN code still exist; the admin panel is unchanged.

### 2.2 Consequence

The fastest safe path is to **keep the WIP as the baseline** (commit it on a branch after tagging
v2.5.8), finish the server side, and then do the read-model rewrite screen by screen. Starting again from
`a9fe690` would throw away ~2 weeks of server work that matches this CR. → **Q1**.

## 3. Headline impact

| Area | Today (tree) | Change | Size |
|---|---|---|---|
| **R1 Read model (desktop)** | Every screen reads local SQLite | 105 files → server repositories + in-memory TTL cache + paging; 31 reports to server endpoints | **4–5 wks** (critical path) |
| **R2 Write doors** | Invoice, purchase, adjust, transfer, quotation, debit note, PO live; sales return / purchase return / payments partly | finish doors, every door idempotent and canonical reply | 1–1.5 wks |
| **R3 Numbering** | Store allocator exists; counter series still live in 6 files | finish wiring, delete counter series after migration proof | 1 wk |
| **R4 Live notices** | SSE `/sync/stream`, `/sync/notice`; Reverb installed (`config/reverb.php`) and used for held-bill claims | after-commit Reverb events per store; till subscribes; lists refresh within seconds | 1 wk |
| **R5 Browser parity** | Front end calls Tauri `invoke` directly in places; browser build wipes localStorage and holds the token in memory | `platform/` interface (print, device token, file save, scanner, updater) with Tauri and browser adapters; CI browser run | 1–1.5 wks |
| **R6 Removal (sync engine, change feed, LAN, backup, Tauri DB)** | all live | delete per inventory; reversible migrations | 1.5 wks |
| **R7 Admin panel** | Sync centre, offline columns | Saves & connection health page, counter health columns, numbering page | 1–1.5 wks |
| **R8 MCP server** | sync/offline fields | reword to connection health | 2 days |
| **R9 Upgrade of existing installs** | tills may hold queued bills | one-time flush with original keys, report, secure wipe; numbering migration proof; version cutover | 1.5 wks |
| **R10 Perf + verification** | none recorded | harness, load test 20 counters, recorded targets, CI scan, disk inspection | 1 wk |
| **R11 Docs** | constitution has P-SYNC-DELTA | phase2-offline.md, constitution, DEV/SYN/SET, build prompt, plan, data model, API, traceability | 1 wk |

**Indicative effort: 12–15 engineer-weeks** for one experienced full-stack developer, ~8–9 calendar weeks
with two. Release as **v3.0.0** (breaking).

## 4. Risks

| Risk | Why real | Mitigation |
|---|---|---|
| Store cannot bill when the link or server is down | By design (Decision 1) | Calm banner, cart kept on screen and as server draft, backoff reconnect; owner accepts the risk (stated in constitution). Recommend a second ISP/4G failover per store (ops, not code). |
| 150 ms search p95 over the internet | Server is remote; India→host RTT alone can be 40–80 ms | Server budget ≤ 50 ms p95 (indexed prefix search, narrow projection, no eager batches), keep-alive + HTTP/2, gzip/br, debounce 120 ms with cancel; measure from a real counter link. If missed, fix query/API shape — no local data (Step 2.4). → **Q5** |
| Read-model rewrite breaks screens | 1,180 call sites | Screen-by-screen behind the `lib/data` seam, each with a DOM test against a mocked server; delete `sqliteStorage` last so the compiler lists the leftovers. |
| Existing tills hold unsent bills | Offline billing was live up to v2.5.8 | Flush window with original idempotency keys before cutover; flush report; block wipe on any failure (§STEP 5). → **Q4** |
| Numbering migration finds legacy duplicates | `invoices.invoice_number` not unique historically | dry-run report first; abort per store; never renumber history (`numbering:dry-run` in WIP). |
| Removing the change feed removes the phase-2 hook | 12-04 kept it deliberately | Design fully preserved in `phase2-offline.md` (Decision 3); phase 2 re-adds it. |
| Concurrency proof needs MySQL | `FOR UPDATE` is a no-op in SQLite | MySQL CI job (resolved 12-04 Q2). |
| Shared checkout with parallel sessions | memory note: fix sessions edit the same tree | one CR branch; check `git status`/peers before each task. |

## 5. What stays (kept on purpose)

`IdempotencyLedger` (renamed `write_idempotency_keys`), `audit_logs`, `stores.timezone`, `financial_years`
and GST locks, held-bill server table, approval/pharmacist gates, Reverb, OS credential vault, printing
engine and print spooler, updater, server backups, `version` columns on masters (optimistic locking for
concurrent online edits — not an offline feature; → **Q2**).

## 6. Clarification questions (one batch, recommended defaults)

Defaults apply if you approve without overriding. Carried-over answers from 12-04 are listed in §6.2.

### 6.1 New questions

| # | Question | Recommended default |
|---|---|---|
| **Q1** | The 12-04 work (185 files) is uncommitted. Baseline for this CR? | Tag `v2.5.8` on `a9fe690` as `pre-online-only`, take a DB backup, commit the WIP as one checkpoint on branch `cr/online-only-web` and continue there. Mark 12-04 CR *superseded*. |
| **Q2** | The `version` columns on masters came with delta sync. Remove them too? | **Keep** them as optimistic locking for two people editing the same product/party online (409 → "changed by someone else, reload"). Drop the field-merge service. |
| **Q3** | `sync_entity_aliases` also records barcode-merge aliases that `AdminMasterController` shows. | Move the merge alias rows into a new `master_merge_aliases` table (no sync semantics), then drop the sync table. |
| **Q4** | How long may old versions flush their queues before cutover? | **14 days** from the v3.0.0 server release. Cut over earlier for a store once the flush report shows every counter at zero. Day 15: minimum version → 3.0.0, legacy push doors and queue code deleted (release 3.0.1). Unsent items after that need manual handling from the exported till file. |
| **Q5** | Where are the targets measured? | End-to-end at a real counter on the store's normal link (p95 over ≥ 1,000 samples), with server-side budgets recorded alongside: search ≤ 50 ms, save ≤ 300 ms, screen data ≤ 500 ms. Load test: 20 counters, 1 store, 100k products. |
| **Q6** | User-initiated file saves (PDF, CSV/Excel exports, printed receipts to file) write business data to disk. Allowed? | **Allowed only as an explicit user action** through the `platform.saveFile` interface (dialog each time); nothing automatic, nothing the app reads back. Local backups are removed. |
| **Q7** | Staff sign-in after an app restart | Staff session token in memory only; a restart asks for the PIN again (server-verified). The counter device token stays in secure storage. |
| **Q8** | Till-side imports (items, parties, opening stock, transactions) write the local DB today. | Till import wizard calls the existing server `/api/data-exchange/{preview,commit}`; any definition without a server handler is removed from the till and remains in the admin panel. |
| **Q9** | Multi-store on one device (store switcher, per-store DB files) | Keep switching; each store = device token in secure storage + preference entry; switching reloads context from the server. No per-store files. |
| **Q10** | Draft autosave | Debounced 1.5 s after the last change and on every line add/remove; one active draft per counter per document type; drafts expire after 7 days; recall restricted by the held-bill scope setting. |
| **Q11** | Heartbeat and "slow" threshold | Heartbeat every 10 s over the WebSocket (HTTP fallback); *slow* = p50 of last 5 round trips > 800 ms; *disconnected* = 2 missed heartbeats or a failed request; backoff 1, 2, 4, 8, 15 s (cap) with jitter. |
| **Q12** | Numbering format defaults | `{TYPE}/{FY}/{SERIAL}` e.g. `INV/2526/000123` (15 chars); padding 6; FY restart 1 April; types: INV, SRN (sales return/credit note), CDN (customer debit note), PUR, PRN (purchase return/debit note), RCT, PAY, ADJ, TRF, QUO, PO, EXP. |

### 6.2 Carried over from 2026-12-04 (already answered by you)

| 12-04 Q | Decision kept |
|---|---|
| Q1 | DEV and SET module files are created; SYN stays in `admin-sync.md`; "master build prompt" = `docs/ONLINE_FIRST_SYNC_SPECIFICATION.md`, now rewritten as `docs/ONLINE_ONLY_BUILD_PROMPT.md`. |
| Q2 | MySQL CI job is the release-blocking concurrency gate. |
| Q3/Q4/Q11 | Server sets date/time in `stores.timezone`; sequence = FY of the document date; back-dating below the last document refused unless `numbering.backdate` + audited reason; locked FY/GST period always refuses. |
| Q5 | **Replaced** by this CR: no read cache in any case. |
