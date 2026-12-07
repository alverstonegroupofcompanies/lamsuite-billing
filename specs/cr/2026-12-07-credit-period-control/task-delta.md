# Task Delta — Credit Period Control (Test-First / TDD)

**CR:** 2026-12-07 · **Spec:** [spec-delta.md](spec-delta.md) · **Plan:** [plan-delta.md](plan-delta.md)

> **Rule:** Every workstream follows strict **test-first (TDD)**: write failing tests for the requirement's acceptance criteria before writing implementation code, then make them pass.

---

## Workstreams

| Wave | Workstream | Requirements | Key Deliverables |
|---|---|---|---|
| **W1** | Schema, Migrations & Models | `CRD-001`, `SET-007`, `NTF-001`, `P-CREDIT-CONTROL` R1 | Migrations for `organization_credit_settings`, `credit_control_settings`, `credit_control_setting_versions`, `credit_overrides`, `credit_notification_logs`, and `parties`/`invoices`/`notifications` columns + indexes; `CreditControlSchemaTest` |
| **W2** | Core Credit Control Engine | `CRD-001..004`, `NFR-CRD-01..03` | `CreditControlService` (due date snapshot, day-by-day status, 6-bucket aging, payment/credit-note/advance reconciliation, 100k chunked sweep); `CreditPeriodEngineTest`, `CreditControlScaleTest` |
| **W3** | Billing Gate, Overrides & Till API | `CRD-005..007`, `P-CREDIT-CONTROL` R2–R4 | `InvoiceController` & `QuotationWriter` commit-time block (`CREDIT_PERIOD_BLOCKED`), `CreditOverrideController` (single-bill & until-date PIN override), `GET /till/customers/{id}/credit-status`; `CreditBlockServerEnforcementTest`, `CreditOverrideTest` |
| **W4** | Settings, Org Defaults, Locks & Preview | `SET-005..007` | `AdminCreditSettingsController` (store & org defaults, owner field locks, versioned snapshots, audit logs, impact preview, enforcement start date); `CreditSettingsTest` |
| **W5** | Daily Sweep, Notifications, Quiet Hours & Consent | `NTF-001..003`, `CRD-004` | `CreditNotificationService`, `CreditSweepCommand` (scheduled daily in store TZ), deduplication, digest, quiet-hours deferral, escalation, consented customer reminders; `CreditNotificationTest` |
| **W6** | Admin Panel UI (`ACC`, `SET`, `NTF`) | `ACC-001..003`, `SET-005..007`, `NTF-002` | `CreditControlPage` (dashboard, aging, overrides, reports + CSV/Excel/PDF), `MastersPage` credit profile + hold/release + consent, `SettingsPage` credit control tab + preview, `NotificationDrawer` ack; Vitest DOM tests |
| **W7** | POS Billing Screen UI (`CRD-005`) | `CRD-005`, `CRD-007`, `NTF-002` | `CreditStatusBanner`, keyboard-only `CreditBlockedDialog` (receipt without cart loss, manager PIN override, cash-only, change customer), `TopNav` notification bell; Vitest DOM tests |
| **W8** | MCP Server Parity & Final Verification | `NFR-CRD-04`, `P-CREDIT-CONTROL` | MCP read/write credit tools, `CreditControlTenantIsolationTest`, `CreditAuditTest`, full backend + frontend + admin-panel + mcp-server test suites |
