# Spec Delta — Online-only, web-app model; continuous store numbering

**CR:** 2026-12-05 · **Status:** DRAFT, awaiting approval
**Siblings:** [impact-analysis.md](impact-analysis.md) · [removal-inventory.md](removal-inventory.md) ·
[plan-delta.md](plan-delta.md) · [task-delta.md](task-delta.md)

ID families: **ONL** online-only behaviour · **DOC** document numbering · **WEB** browser parity and
native interface · **PERF** measured targets · **UPG** upgrade of existing installs · **DEV / SYN / SET**
central admin modules. IDs reused from the 12-04 draft keep their number; their text below replaces it.

---

## 1. Constitution delta (`specs/constitution.md`)

### 1.1 New — `P-ONLINE-ONLY` (phase 1)

> The server is the only source of business data and the only place it is created, changed and
> numbered. The desktop app and the browser app are thin clients of the same front end.

| # | Rule | Guard |
|---|---|---|
| R1 | Every read of business data (search, lists, documents, reports, settings, permissions, prices, stock) is a server call. | `dataSeam.contract.test.ts`, repository scan |
| R2 | Every write goes to the server first; the screen shows success only after the server confirms and then renders the stored document (number, totals, tax, stock effect). No optimistic update of money, stock, tax or numbers. | `canonicalRender.test.tsx`, `CanonicalReplyTest` |
| R3 | Every write carries an `Idempotency-Key`; the same key returns the same document; an unknown outcome is resolved by asking the server for the key before any retry. | `IdempotencyEveryDoorTest`, `writeResolver.test.ts` |
| R4 | Without a connection the app cannot bill or enter data; it keeps the bill on screen, disables server actions and reconnects. There is no offline mode and no queue. | `offlineBlocksOnlyServerActions.test.tsx`, scan |
| R5 | Sign-in, unlock, approval, one-time and pharmacist PINs are verified by the server only. No credential or hash is cached or served. | `PinServerOnlyTest`, `HashNeverServedTest` |
| R6 | The app refuses to operate when the store is suspended, the counter is revoked or locked, or the app version is below the minimum. | `CounterStatusGateTest`, `VersionGateTest` |

### 1.2 New — `P-NO-LOCAL-DATA`

| # | Rule | Guard |
|---|---|---|
| R1 | No business data is written to disk, localStorage, IndexedDB, Cache Storage or a service worker. Session data lives in memory with expiry. | disk inspection T9.4, browser-storage scan |
| R2 | Allowed on the device: preferences (`lamsuite_pref_*`), device token(s) in OS secure storage, the WebView static-asset HTTP cache, updater state, and files the user explicitly saves via `platform.saveFile`. | `localStoreInventory.test.ts` |
| R3 | No business logic or screen depends on a local database or on disk; native features sit behind `platform/*` with a browser fallback. | `platformBoundary.test.ts`, browser CI run |
| R4 | CI fails if local-database, sync, queue, lease, offline-mode or offline-first code, settings, strings, endpoints, tables or documentation reappear outside the allow-list (history files, `phase2-offline.md`, migration `down()` bodies). | `no-offline-scan` CI job |

### 1.3 New — `P-DOC-NUMBER`

| # | Rule | Guard |
|---|---|---|
| R1 | One sequence per store × document type × financial year, shared by all counters; the counter is recorded on the document and never affects its number. | `StoreSequenceOwnershipTest` |
| R2 | The number is allocated when the document commits, inside the same transaction, by locking the sequence row; a rollback consumes nothing. Drafts, held bills, carts and unissued quotations never hold a number. | `NumberRollbackTest`, `DraftConsumesNoNumberTest` |
| R3 | Numbers are consecutive in commit order with no gaps or duplicates; cancelled documents keep their number; numbers are never reused or deleted. | `SequenceConcurrencyTest` (MySQL), `CancellationKeepsNumberTest` |
| R4 | Format = prefix + padded serial, tax documents ≤ 16 characters; restart on the FY start (default 1 April) with the year in the prefix; prefix, padding and start are fixed once a document exists — later changes are forward-only and audited. | `NumberFormatLengthTest`, `SeriesLockTest` |
| R5 | Date and time are set by the server in the store time zone; neither numbers nor dates run backwards in a series without an audited override. | `BackdateRefusedTest`, `BackdateOverrideAuditTest` |

### 1.4 Moved / amended

| Section | Change |
|---|---|
| `P-SYNC-DELTA` (R1–R11) | **Moved** verbatim to `phase2-offline.md` §C as `P2-SYNC-DELTA`. Removed from the constitution. |
| `P-STORE-SCOPE` | R5 "Sync upserts are keyed by `(store_id, external_id)`" → "Writes are keyed by `(store_id, external_id)`". Flow "Offline tills" **moved** to phase 2. R12 "delta pull for charge_head" → "charge-head reads return only the store's rows". |

---

## 2. Requirement changes — the change log

### 2.1 Removed from phase 1 and moved to `specs/phase2-offline.md` (IDs preserved)

| ID | Title | Phase-2 section |
|---|---|---|
| SYNC-001 | Offline-first local database | P2 §A |
| SYNC-002 | Asynchronous sync queue | P2 §B |
| SYNC-003 | Cloud master delta pull | P2 §C |
| SYNC-004 | Stock event stream sync | P2 §C |
| SYNC-005 | LAN peer discovery & master snapshot | P2 §F |
| SYNC-006 | Scheduled local DB backup & recovery | P2 §G |
| SYNC-007 | Purchase charge sync payload | P2 §B (rules re-asserted on the live door as PUR rules) |
| SYNC-101 … SYNC-114 | Change feed, cursor pull, resync, atomic apply, launch triggers, durable queue, verdicts & Sync centre, conflict resolution, integrity/repair, status/"Sync now", efficiency, catalogue isolation, encryption at rest | P2 §C–E (SYNC-106 server-first write and the idempotency half of SYNC-110 are **re-homed** in ONL-001/ONL-004) |
| CNT-011 (grace half) | Offline grace deadline, cached-credential manifest | P2 §D |
| CNT-014 | Counter-owned series, leased blocks, `TEMP-*` numbers | P2 §H (replaced in phase 1 by DOC-001…014) |
| SYN-002 | Targeted resync with audit | P2 §E |
| SYN-003 | Owner sync & offline policy | P2 §D |
| SYN-005 | Feed retention, compaction, epoch | P2 §C |
| SEC-001 (offline half) | Offline cashier PIN switch | P2 §D |
| SEC-004 (offline half) | Offline activation fallbacks | P2 §D |
| P-SYNC-DELTA R1–R11 | Constitution section | P2 §C |
| ADR 0003, ADR 0004 | Local DB & sync engine; search read cache | P2 §I (ADR 0004 marked *Rejected for phase 1*) |

### 2.2 Changed

| ID | Was | Now |
|---|---|---|
| CNT-001 | Counter holds idle/grace settings, unlock PIN, cached credentials | Counter holds identity, permission profile, idle-lock policy, unlock PIN (server-verified), current device. |
| CNT-011 | Context returns grace + cached-credential manifest | Context returns counter, profile, defaults, store status, minimum app version, numbering display, held-bill scope. |
| CNT-009 | Counters page shows next number per counter | Counters page shows connection health (DEV-001); numbering lives on the store. |
| SYN-001 | Per-counter sync health | Per-counter connection health (see DEV-001/SYN-001 new text). |
| SYN-004 | Real diagnostics | Measured latency, failed requests, uncertain saves; no synthetic values. |
| SEC-001 | Rapid operator switching with offline PIN | Operator switching with server-verified PIN; lockout counted server-side. |
| SEC-003 | Idle lock unlocks against cached hash when offline | Idle lock unlocks only via `POST /api/counter/unlock`; when disconnected the lock stays shut with the banner. |
| POS-* (save path) | "Bill saved locally, synced later" | Bill saved only on server confirmation; receipt shows the server number. |
| PUR-* (sync ingest rules: charges, identifiers, returns) | asserted on `/sync/push/purchases` | same rules asserted on `/api/purchases` and `/api/purchase-returns`. |

### 2.3 Added

| ID | Title (one line) |
|---|---|
| ONL-001 | Server-authoritative save: confirm, then render the stored document |
| ONL-002 | Connection state (connected / slow / disconnected) and calm full-width banner; only server actions disabled |
| ONL-003 | Draft autosave to the server and reload after crash/restart |
| ONL-004 | Uncertain saves: idempotency key, status lookup, safe retry; never duplicated, never silently lost |
| ONL-005 | Local store boundaries (= P-NO-LOCAL-DATA) |
| ONL-006 | Server-side search with indexes; debounced, cancelling requests; pagination |
| ONL-007 | Billing blocks: store suspended, counter revoked/locked, version below minimum |
| ONL-008 | Server-only credentials and PINs |
| ONL-009 | Held bills and drafts are server records; recall on any counter of the store, setting to restrict to the same counter; atomic claim |
| ONL-010 | Failed and uncertain saves list on the counter |
| ONL-011 | No offline business operation of any kind |
| ONL-012 | Live notices over WebSocket; lists and counters refresh within 5 s of a change |
| ONL-013 | In-memory caches only: TTL ≤ 60 s for masters, ≤ 10 s for stock/price; explicit refresh after any change; cleared on store switch/sign-out |
| ONL-014 | Transport: keep-alive/HTTP2, compressed responses, request cancellation, retry with backoff only for idempotent requests |
| DOC-001 … DOC-014 | As in the 12-04 draft (store sequence, allocation in transaction, no numbers for non-documents, serialized allocation, format/16 chars, FY restart, series lock & audit, cancellation, gaps report + void with reason, idempotency/isolation, server time & back-dating, admin surface, removal of counter series, migration from counter series) |
| DOC-015 | Daily gap-detection report with likely cause and owner alert (split out of DOC-009) |
| DOC-016 | Reconciliation job: documents ↔ stock ledger ↔ party ledgers ↔ reports ↔ tax, daily, with alert |
| WEB-001 | One front end, two hosts: Tauri shell and browser (`app.DOMAIN` later) |
| WEB-002 | `platform/` interface: `print`, `deviceToken`, `saveFile`, `scanner`, `updater`, `windowState`; Tauri adapter + browser fallback |
| WEB-003 | Browser fallbacks: print via `window.print`/PDF, token in memory + claim per session, `saveFile` via download, scanner as keyboard-wedge input, updater disabled |
| WEB-004 | CI runs the front end in a headless browser against a test server |
| PERF-001 | Product and party suggestions p95 < 150 ms end-to-end (server ≤ 50 ms) |
| PERF-002 | Bill save confirmation p95 < 1 s (server ≤ 300 ms) |
| PERF-003 | Screen load p95 < 2 s (server ≤ 500 ms) |
| PERF-004 | Results recorded per release in `test-reports/perf/`; a miss is fixed on the server side first |
| UPG-001 | One-time upgrade check flushes queued changes with their original idempotency keys and shows a report |
| UPG-002 | Upgrade blocked with manual-handling instructions if any item cannot be sent |
| UPG-003 | After a verified flush, local business DB and caches are securely deleted; preferences and device token kept |
| UPG-004 | Store sequences seeded above the highest existing number per series; existing numbers unchanged; no-duplicates proof report |
| UPG-005 | Version cutover: server rejects versions below the minimum with "update required"; flush window then minimum raised |
| UPG-006 | Backup + git tag before removal; documented rollback plan |
| DEV-001 … DEV-004 | Admin counters: connected/disconnected (heartbeat), latency, last bill time, last salesperson, last error; health drawer; revoke/lock; no offline columns |
| SYN-006 | Failed and uncertain saves (reason, outcome, resolve action, audit) |
| SYN-007 | Connection health view (recent drops, failed requests, resolved uncertain saves) |
| SET-001 … SET-004 | Numbering settings with preview and 16-char guard; series lock & audited change; held-bill recall scope; minimum app version. No offline settings exist. |

---

## 3. Module files

| File | Change |
|---|---|
| `specs/modules/online-only.md` | **New** — ONL-001…014, PERF-001…004 |
| `specs/modules/document-numbering.md` | **New** — DOC-001…016 |
| `specs/modules/web-platform.md` | **New** — WEB-001…004 |
| `specs/modules/upgrade-online-only.md` | **New** — UPG-001…006 (deleted after the cutover release, moved to `specs/cr/…`) |
| `specs/modules/admin-devices.md` | **New** — DEV-001…004 |
| `specs/modules/admin-settings.md` | **New** — SET-001…004 |
| `specs/modules/admin-sync.md` | **Rewritten** → title "Central Admin: Saves & Connection Health (SYN)"; SYN-001/004 changed, SYN-006/007 added, SYN-002/003/005 moved |
| `specs/modules/sync-offline-lan.md` | **Deleted** (content in `phase2-offline.md`) |
| `specs/modules/{pos-billing, purchase-management, inventory-stock, master-data, auth-security-settings, printing-pdf, reports-gst}.md` | offline sentences cut; IDs in §2.2 updated |
| `specs/phase2-offline.md` | **New** — §A local DB, §B queue & push, §C change feed & P2-SYNC-DELTA, §D offline auth/grace/policy, §E conflicts & Sync centre & resync, §F LAN, §G local backup, §H counter series & leases, §I ADRs 0003/0004, §J reasons each was removed from phase 1 and the clean re-attachment points (live doors + idempotency keys + `external_id` are the phase-2 push target) |

## 4. API contract delta (`specs/api/openapi.yaml`)

**Removed:** `/sync/push`, `/sync/push/batch`, `/sync/push/{invoices,stock-events,purchases,parties,products,adjustments,transfers,staff,security-audit}`, `/sync/push/stranded` (after the flush window), `/sync/pull`, `/sync/pull/deltas`, `/sync/notice`, `/sync/checksums`, `/sync/stream`, `/counter/sequences`, `/admin/counters/{id}/sequence`, `/admin/counters/{id}/resync`, `/admin/devices/{id}/force-resync`, `/admin/sync/*`.

**Added / formalised:** `GET /writes/{key}`; `GET|PUT|DELETE /drafts[/{id}]`; `POST /returns/sales`, `POST /purchase-returns`, `POST /payments/{customer,supplier}`, `POST /quotations[/{id}/issue]`, `POST /customer-debit-notes`, `POST /till/purchase-orders`; `GET /search?type=product|party|salesperson&q=&limit=` (projection: id, name, code, barcode, price, tax, stock snapshot, batch count); `GET /numbering/series`; `GET /dashboard`; till report endpoints; `GET /admin/writes`, `POST /admin/writes/{key}/resolve`; `GET /admin/counters/{id}/health`; `GET|PUT /admin/numbering/settings`, `POST /admin/numbering/void`, `GET /admin/numbering/gaps`; WebSocket channel `private-store.{id}` events `document.committed`, `master.changed`, `stock.changed`, `held_bill.changed`, `counter.status`, `settings.changed`.

**Common contract:** every write requires `Idempotency-Key` (422 `IDEMPOTENCY_KEY_REQUIRED`); same key + same body → original 2xx; same key + other body → 409 `IDEMPOTENCY_KEY_REUSED`; in progress → 409 `WRITE_IN_PROGRESS` with `Retry-After`. Block codes: 423 `STORE_DISABLED`, 403 `COUNTER_REVOKED`, 423 `COUNTER_LOCKED`, 426 `APP_VERSION_TOO_OLD`. Every write reply = canonical document (number, date, totals, tax lines, stock effects).

## 5. Data model delta

**Drop** (reversible): `change_log`, `store_sync_states`, `sync_epochs`, `sync_entity_aliases` (after alias move, Q3), `counter_sync_commands`, `sync_events`, `counter_sequences` (after migration proof); columns `users.offline_hash`, `device_sessions.{unsynced_items_count, sync_*}`, `counters.{last_sync_at, last_synced_watermark, grace_*, offline_*}`; offline settings rows.
**Rename:** `sync_idempotency_keys` → `write_idempotency_keys` (+ `outcome`, `document_type`, `document_id`, `resolved_at`).
**Add** (WIP has most): `document_sequences`, `document_numbers`, `document_sequence_changes`, `document_drafts`, `counter_connection_events`, `master_merge_aliases`, `device_sessions.{latency_ms, last_error_code, last_error_at}`, `counters.last_bill_at/last_salesperson_id` (or derived), document-number columns on adjustment/payment headers, unique `(store_id, doc_type, fy, number)` on `document_numbers`, search indexes (prefix/name, barcode, code) on products, parties, salespeople.

## 6. Traceability delta

Every ID in §2 gets a row in `specs/traceability.md` with status (`removed→P2`, `changed`, `added`), the task (task-delta) and the guarding test. Removed IDs keep a row pointing to `phase2-offline.md` so no ID silently disappears.
