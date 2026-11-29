# Module Spec: Central Admin Sync (SYN)

## 1. Overview

The admin panel's view of the delta-sync engine: what each counter has actually synced, what it is missing, how to repair one counter without touching the others, and the owner-level policy that bounds retention and offline work. Everything here reads the counter's own heartbeat or the store's feed state — no fabricated metric, no random latency. Protocol requirements live in `sync-offline-lan.md` (SYNC-101…114); this module is introduced by CR 2026-11-28 and ships with 2.4.0.

Endpoints (all admin-authenticated, store-scoped, `rbac:sync,*` unless noted):

| Endpoint | Purpose |
|---|---|
| `GET /api/admin/counters` | per-counter health rows (SYN-001), `rbac:devices,view` |
| `POST /api/admin/counters/{id}/resync` | targeted or full resync (SYN-002), `rbac:devices,edit` |
| `GET /api/admin/sync/health` | fleet summary of the same facts |
| `GET /api/admin/sync/diagnostics` | measured latency/backlog/floor (SYN-004) |
| `POST /api/admin/settings` (read back via `GET /api/settings`) | owner sync policy (SYN-003) |
| `POST /api/admin/backups/{id}/restore` | existing restore, now epoch-bumping (SYN-005) |

---

## 2. Requirement Specifications & Acceptance Criteria

### [SYN-001] Per-counter sync health
- **Story:** As an owner, I want to see whether each counter is actually caught up before a cashier discovers it is not.
- **Acceptance Criteria:**
  - **Given** a counter that has reported,
  - **When** the panel reads its sync health,
  - **Then** it shows last successful pull and push (absolute + age), per-type cursor lag, pending items, failures with reasons, open conflicts, offline periods over 24 h/7 d, app and schema version and encryption state.
  - **Then** every figure comes from the counter's heartbeat, never from a random value.
  - **Given** a counter that has never reported,
  - **Then** the fields are blank, not zero — a zero would claim a measurement that never happened.

### [SYN-002] Targeted resync with audit
- **Story:** As an owner, I want to repair one entity type on one counter without reloading its whole cache.
- **Acceptance Criteria:**
  - **Given** an owner or admin,
  - **When** they request resync of one type for one counter,
  - **Then** a `counter_sync_commands` row is written for that counter and type, and the command rides the counter's next heartbeat/feed.
  - **When** the request names a type the feed does not know,
  - **Then** it is refused (422) rather than queued.
  - **When** a full reload is requested,
  - **Then** it requires explicit confirmation, is admin-only, and is audited as a full reload.
  - **Given** the till runs the command,
  - **Then** it acknowledges start and finish (or failure) on its heartbeat, and the audit log records who, what, when and outcome.
  - **Then** a counter cannot be resynced through another store's address (404/403).

### [SYN-003] Owner sync & offline policy
- **Story:** As an owner, I want the till's offline window and what it may do offline to be my decision, changed without a redeploy.
- **Acceptance Criteria:**
  - **Given** the store settings screen,
  - **When** the owner saves the sync policy,
  - **Then** per store it stores: offline grace, days of documents kept locally, operations allowed offline per role, and the retention/compaction window (bounded 7–90 days).
  - **When** a value is outside its bound or an operations list is malformed,
  - **Then** the save is refused (422) and nothing changes.
  - **Then** the change propagates through the normal feed/settings refresh so the till's policy-driven guard follows without reinstalling — the known "feature config freshness" defect is fixed by this path.

### [SYN-004] Real diagnostics
- **Story:** As an operator, I want to know whether sync is slow or broken from measured data.
- **Acceptance Criteria:**
  - **Given** heartbeats and sync traffic,
  - **When** diagnostics are read,
  - **Then** they report measured pull/push latency (p50/p95), error rates, rate-limit hits, feed backlog and the compaction floor.
  - **Given** a window with no samples,
  - **Then** the panel shows "no data", never a fabricated number.
  - **Status 2.4.0:** the diagnostics endpoint exists and health figures are measured; there is no dedicated automated suite for the diagnostics payload beyond the health suites.

### [SYN-005] Feed operations: retention, compaction, epoch
- **Story:** As an admin, I want to know compaction is safe, and a restore to tell every device to start again rather than serve it a broken lineage.
- **Acceptance Criteria:**
  - **Given** a store's change log,
  - **When** the panel reads feed operations,
  - **Then** it shows the compaction floor, the oldest active cursor and whether compaction is safe.
  - **When** nightly compaction runs,
  - **Then** it never moves the floor past a cursor reported within the retention window; a quiet counter past the window is marked for resync instead of being served a gap.
  - **When** a backup restore succeeds,
  - **Then** `sync_epoch` is bumped for every store, the compaction floor resets, `last_seq` is kept, and devices holding the old epoch get `resync_required` (`epoch_mismatch`) on their next pull.
  - **Then** a failed restore leaves epochs untouched.

---

## 3. Known gaps at 2.4.0

- The restore hook is proven against a fake backup service, not a real restored database.
- The compaction floor's safety rule relies on heartbeats; a counter that stops reporting entirely can be marked for resync earlier than a live one.
- Health, resync, policy and compaction have automated coverage but have not been re-driven in a live admin-panel session for this release.
- Encryption state is reported as not shipped until SYNC-114 lands.