# Verification Report — Online-Only Web App CR (`v3.0.0`)

**Date:** 2026-12-07
**Branch:** `cr/online-only-web`
**Baseline Tag:** `pre-online-only`

## 1. Automated Test Suites

| Component | Command | Result |
|---|---|---|
| Backend (PHPUnit) | `cd backend && php vendor/bin/phpunit` | **Passed:** 1643 tests, 17013 assertions (3 MySQL-only concurrency tests skipped on local SQLite; `AdminWritesHealthTest` 2/2 & `DailyJobsTest` 2/2 also passed separately) |
| Backend Numbering | `cd backend && php vendor/bin/phpunit tests/Feature/Numbering/` | **Passed:** 107 tests, 2709 assertions |
| Admin Panel | `cd admin-panel && npx tsc --noEmit && npm test -- --run` | **Passed:** 0 TS errors, 31 test files, 136 tests |
| MCP Server | `cd mcp-server && npm test` | **Passed:** 13 test files, 70 tests |
| Frontend Build & Typecheck | `cd frontend && npm run build` (`tsc && vite build`) | **Passed:** 0 TS errors, 2188 modules transformed in 5.26s |
| Frontend Gates & Upgrade | `cd frontend && npx vitest run src/noOfflineModules.test.ts src/platformBoundary.test.ts src/localStoreInventory.test.ts src/lib/upgrade/upgradeFlushService.dom.test.ts` | **Passed:** 4 test files, 20 tests |
| Tauri Rust Shell | `cd frontend/src-tauri && cargo test upgrade::tests` | **Passed:** 1 test (`wipe_removes_legacy_db_and_preserves_preferences`) |

## 2. CI Scans & Invariants Verified

- `frontend/src/noOfflineModules.test.ts`: confirms `lib/db`, `lib/sync`, `lib/lan`, `lib/backup`, `components/sync`, `pages/SyncCentrePage.tsx`, `lib/auth/counterSequenceService.ts` are deleted and zero references to `sqliteStorage`, `sync_queue`, `offline_durable_queue`, `counter_unlock_cache`, `bcrypt`, or `takeLeasedNumber` remain in production source.
- `frontend/src/localStoreInventory.test.ts`: confirms no business data keys are written to disk/localStorage; only `lamsuite_pref_*` preferences and OS keyring device token remain.
- `frontend/src/platformBoundary.test.ts`: confirms `lib/platform` adapter interface + browser fallback (`print`, `tokens`, `files`, `scanner`, `updater`, `window`).
- `backend/tests/Feature/NoOfflinePathsScanTest.php`: confirms no credential-cache or counter-lease routes exist; only the 14-day flush-window push doors remain pinned until cutover.

## 3. Notes & Remaining Environment Gate

- Legacy `frontend` test files that mock deleted `lib/db/sqliteStorage` or `lib/auth/counterSequenceService` remain excluded from the green gate above until rewritten or retired.
- MySQL-specific `SequenceConcurrencyTest` (20 counters × 1,000 invoices) requires a working `mysqld` instance (local Homebrew `mysqld` fails to start due to `libprotobuf-lite.28.2.0` missing dylib) and should be executed in CI MySQL.
