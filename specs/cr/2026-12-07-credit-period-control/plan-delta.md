# Plan Delta — Credit Period Control (Architecture, Data Model & API Contract)

**CR:** 2026-12-07 · **Status:** DRAFT — Awaiting Plan Approval (Gate 2)
**Spec:** [spec-delta.md](spec-delta.md) · **Tasks:** [task-delta.md](task-delta.md)

---

## 1. Architecture Overview

Credit Period Control is implemented as a server-authoritative domain engine in the Laravel backend (`CreditControlService`, `CreditNotificationService`, `CreditSweepCommand`) consumed uniformly by the POS Billing Screen (`frontend`), Central Admin Panel (`admin-panel`), and MCP Server (`mcp-server`).

```mermaid
flowchart LR
    POS["POS Billing Screen"] -->|Select customer / Commit / Override| API["Laravel API"]
    Admin["Admin Panel (ACC / SET / NTF)"] -->|Dashboard / Settings / Reports| API
    MCP["MCP Server Tools"] -->|API Parity| API
    Scheduler["Daily Scheduler (StoreClock)"] -->|credit:sweep| Engine["CreditControlService"]
    API --> Engine
    Engine --> DB[(MySQL / SQLite)]
    Engine --> Notify["CreditNotificationService"]
    Notify --> Channels["In-App Bell · Email · SMS · WhatsApp"]
```

### Core Design Principles
1. **Single Server Truth (`P-ONLINE-ONLY`, `P-CREDIT-CONTROL`):** `due_date` is calculated and persisted at invoice commit time using `StoreClock::storeDate($invoiceDate, $store)` + `effective_credit_days`.
2. **Paisa-Exact Overdue Calculation:**
   - For each non-cancelled `invoice` (`module_key = 'invoice'`) belonging to `(store_id, customer_id)`:
     - `allocated_paid` = sum of `payment_allocations.allocated_amount` + direct `paid_amount` not covered by allocations + linked credit notes (`sales_returns` / `credit_notes`).
     - `unpaid` = `max(0, round(grand_total - paid_amount - credited_amount, 2))` (reconciling with `PaymentAllocationService` and `CustomerLedgerReport`).
   - `overdue_gross` = sum of `unpaid` where `due_date < today` (in store timezone).
   - `unallocated_credit` = customer unallocated payment receipts + unallocated credit notes.
   - `overdue_net` = `max(0, round(overdue_gross - unallocated_credit, 2))`.
   - Note: `PaymentAllocationService::allocateCustomerPayment()` already allocates receipts oldest-first by default or to explicit invoices; we extend `Invoice` unpaid tracking so sales returns/credit notes and unallocated advances are accounted for consistently to the paisa.
3. **100,000-Customer Scale (`NFR-CRD-01`):**
   - Composite indexes on `invoices(store_id, customer_id, status, due_date)` and `parties(store_id, type, credit_status)`.
   - Daily sweep and dashboard aging queries use set-based SQL `GROUP BY` aggregations and `chunkById(500)` rather than per-customer Eloquent loops.

---

## 2. Data Model

### 2.1 New Tables

1. **`organization_credit_settings`** (Org-level defaults & owner locks)
   - `id` (PK)
   - `owner_user_id` (FK → `users.id`, indexed; resolves store's organization owner)
   - `settings` (JSON: all credit control policy fields)
   - `locked_fields` (JSON array of field keys locked by owner)
   - `version` (unsigned int, default `1`)
   - `updated_by` (FK → `users.id`, nullable)
   - `timestamps`

2. **`credit_control_settings`** (Per-store effective/override settings)
   - `id` (PK)
   - `store_id` (unique FK → `stores.id`)
   - `credit_control_enabled` (boolean, default `false`)
   - `default_credit_days` (unsigned int, default `30`)
   - `default_grace_days` (unsigned int, default `15`)
   - `block_after_grace` (boolean, default `true`)
   - `block_scope` (enum `credit_sales_only`, `all_sales`, default `credit_sales_only`)
   - `min_overdue_amount` (decimal(12,2), default `0.00`)
   - `allow_override` (boolean, default `true`)
   - `override_approver_roles` (JSON, default `['store_owner','admin','manager']`)
   - `override_reason_required` (boolean, default `true`)
   - `override_max_extension_days` (unsigned int, default `30`)
   - `reminder_days_before` (JSON, default `[3, 1]`)
   - `notify_on_due_date` (boolean, default `true`)
   - `notify_on_grace_start` (boolean, default `true`)
   - `final_notice_days_before_block` (unsigned int, default `2`)
   - `daily_check_time` (string(5), default `'09:00'`)
   - `channels` (JSON: `in_app`, `email`, `sms`, `whatsapp`)
   - `recipient_user_ids` (JSON, nullable)
   - `quiet_hours_start` (string(5), nullable, e.g. `'21:00'`)
   - `quiet_hours_end` (string(5), nullable, e.g. `'08:00'`)
   - `digest_mode` (boolean, default `false`)
   - `escalation_after_hours` (unsigned int, default `24`)
   - `customer_reminders_enabled` (boolean, default `false`)
   - `customer_templates` (JSON: per-stage message templates)
   - `enforcement_start_date` (date, nullable)
   - `use_org_defaults` (boolean, default `true`)
   - `version` (unsigned int, default `1`)
   - `timestamps`

3. **`credit_control_setting_versions`** (Immutable version history)
   - `id` (PK)
   - `store_id` (FK → `stores.id`, nullable for org-level)
   - `owner_user_id` (FK → `users.id`, nullable)
   - `version` (unsigned int)
   - `snapshot` (JSON)
   - `locked_fields` (JSON, nullable)
   - `changed_by` (FK → `users.id`)
   - `reason` (string, nullable)
   - `created_at` (timestamp)

4. **`credit_overrides`** (Single-bill grants & Promise-to-Pay extensions)
   - `id` (PK)
   - `store_id` (FK → `stores.id`, indexed)
   - `customer_id` (FK → `parties.id`, indexed)
   - `counter_id` (FK → `counters.id`, nullable)
   - `approver_id` (FK → `users.id`)
   - `approver_name` (string)
   - `override_type` (enum `single_bill`, `until_date`)
   - `valid_until` (date, nullable — end-of-day in store timezone)
   - `document_external_id` (string, nullable — for `single_bill`)
   - `invoice_id` (FK → `invoices.id`, nullable)
   - `invoice_number` (string, nullable)
   - `reason` (string, nullable)
   - `overdue_amount_at_override` (decimal(12,2))
   - `status` (enum `active`, `consumed`, `expired`, `revoked`, default `active`)
   - `revoked_by` (FK → `users.id`, nullable)
   - `revoked_at` (timestamp, nullable)
   - `timestamps`

5. **`credit_notification_logs`** (Deduplication & external/customer dispatch log)
   - `id` (PK)
   - `store_id` (FK → `stores.id`)
   - `customer_id` (FK → `parties.id`)
   - `invoice_id` (FK → `invoices.id`, nullable)
   - `stage` (string: `due_soon`, `due_today`, `overdue_grace_started`, `final_notice_before_block`, `blocked`, `unblocked_after_payment`, `override_used`)
   - `channel` (string: `in_app`, `email`, `sms`, `whatsapp`)
   - `recipient_type` (enum `staff`, `customer`)
   - `recipient_ref` (string, nullable)
   - `status` (enum `sent`, `deferred_quiet_hours`, `failed`, `skipped`)
   - `sent_at` (timestamp, nullable)
   - `deferred_until` (timestamp, nullable)
   - `dedup_key` (string, unique index on `(store_id, dedup_key)`)
   - `payload` (JSON)
   - `timestamps`

### 2.2 Alterations to Existing Tables

1. **`parties`**
   - `credit_days` (unsigned int, nullable — per-customer override)
   - `grace_days` (unsigned int, nullable — per-customer override)
   - `never_block` (boolean, default `false`)
   - `credit_hold` (boolean, default `false`)
   - `credit_hold_reason` (string, nullable)
   - `credit_hold_at` (timestamp, nullable)
   - `credit_hold_by` (FK → `users.id`, nullable)
   - `credit_status` (string(32), default `'ok'` — cached status: `ok`, `due_soon`, `overdue_in_grace`, `blocked`)
   - `credit_status_updated_at` (timestamp, nullable)
   - `reminder_consent` (boolean, default `false`)
   - `reminder_consent_at` (timestamp, nullable)
   - `reminder_consent_by` (FK → `users.id`, nullable)
   - `reminder_consent_channel` (string(20), nullable)
   - Index: `(store_id, type, credit_status)`

2. **`invoices`**
   - `credit_days_applied` (unsigned int, nullable — snapshot of credit days at commit time)
   - Index: `(store_id, customer_id, status, due_date)`

3. **`notifications`**
   - `acknowledged_at` (timestamp, nullable)
   - `acknowledged_by` (FK → `users.id`, nullable)
   - `escalated_at` (timestamp, nullable)
   - `recipient_role` (string(32), nullable)

---

## 3. API Contract

### 3.1 POS / Till Endpoints (Counter-scoped, `device.auth` + `ScopeStore`)
- `GET /api/till/customers/{id}/credit-status`
  - Returns: `{ credit_control_enabled, status: 'ok'|'due_soon'|'overdue_in_grace'|'blocked', credit_hold, never_block, block_scope, overdue_amount, min_overdue_amount, oldest_due_date, days_overdue, grace_days_left, block_starts_on, active_override, overdue_invoices: [{ id, invoice_number, invoice_date, due_date, grand_total, unpaid_amount, days_overdue }], credit_limit, current_balance }`
- `POST /api/till/credit-overrides` (`idempotency`, `billing.allowed`)
  - Body: `{ customer_id, mode: 'approver_pin', identifier?, pin, override_type: 'single_bill'|'until_date', valid_until?, document_external_id?, reason? }`
  - Verifies approver PIN & role on server; returns `{ override_id, override_token, override_type, valid_until, approver_name }`.
- `GET /api/till/notifications` & `POST /api/till/notifications/{id}/acknowledge`
  - Counter bell unread count + list + acknowledge.
- `POST /api/invoices` & `POST /api/quotations/{id}/convert`
  - Evaluates credit status at commit time inside DB transaction.
  - On block without valid override: HTTP `422` `{ success: false, code: 'CREDIT_PERIOD_BLOCKED', error: 'Credit blocked: ₹1,250.00 overdue since 2026-01-01; grace ended 2026-01-15', details: { overdue_amount, oldest_due_date, grace_ended_date, block_scope, overdue_invoices } }`.

### 3.2 Admin Panel Endpoints (`auth:sanctum` + `rbac` + `ScopeStore`)
- **Settings (`SET-005..007`):**
  - `GET /api/admin/credit-control/settings` (`rbac:settings,view`) — returns effective store settings, org defaults, locked fields, version history.
  - `PUT /api/admin/credit-control/settings` (`rbac:settings,edit`) — validates locks (403 if locked by owner for non-owner), creates version + audit log.
  - `POST /api/admin/credit-control/settings/preview` (`rbac:settings,view`) — previews customer impact counts & sample list before saving stricter rules.
  - `GET /api/admin/credit-control/org-settings` & `PUT /api/admin/credit-control/org-settings` (`store_owner`/`super_admin` only).
- **Dashboard & Customer Profile (`ACC-001..003`):**
  - `GET /api/admin/credit-control/dashboard` (`rbac:reports,view`) — status counts, overdue list (sortable), upcoming dues, 6-bucket aging, blocked customers, active overrides, recent notifications.
  - `GET /api/admin/credit-control/customers/{id}` (`rbac:masters,view`) — full customer credit profile, unpaid invoices, payment history, overrides.
  - `PUT /api/admin/credit-control/customers/{id}/credit-profile` (`rbac:masters,edit`) — update `credit_days`, `grace_days`, `never_block`, `reminder_consent`, `reminder_consent_channel`.
  - `POST /api/admin/credit-control/customers/{id}/hold` & `POST /api/admin/credit-control/customers/{id}/release` (`rbac:masters,edit`) — requires `reason`, audited.
  - `POST /api/admin/credit-control/overrides/{id}/revoke` (`rbac:transactions,edit`) — revokes active extension with reason.
  - `GET /api/admin/credit-control/reports/{type}` (`overdue`, `aging`, `blocks-overrides`, `reminders`, `collection-efficiency`) + `?format=json|csv|xlsx|pdf`.
- **Notifications (`NTF-001..003`):**
  - `POST /api/admin/notifications/{id}/acknowledge` — marks `acknowledged_at` / `acknowledged_by`.
  - `POST /api/admin/credit-control/sweep` — manual trigger of daily sweep for active store.

---

## 4. UI & MCP Parity

- **POS Billing Screen (`frontend`):**
  - `CustomerCombobox` / `PosBillingPage` fetches `/api/till/customers/{id}/credit-status` on selection (including lookup by mobile).
  - Non-blocking `CreditStatusBanner` for `due_soon` / `overdue_in_grace` with "Receive Payment" shortcut.
  - Keyboard-operable `CreditBlockedDialog` (arrow/number/Tab/Esc keys) with 4 actions: `1. Receive payment now` (opens receipt modal; re-checks status on completion without clearing cart), `2. Manager override` (PIN + reason + `this bill` / `until date`), `3. Continue as cash-only` (if `credit_sales_only`), `4. Change customer`.
  - `TopNav` notification bell with unread count & drawer.
- **Admin Panel (`admin-panel`):**
  - New `CreditControlPage` (Dashboard, 6-bucket Aging, Overdue/Blocked/Overrides tabs, Reports & Export).
  - Enhanced Customer Profile modal/drawer in `MastersPage` & `CreditControlPage` (credit terms, hold/release, consent, statement download/send).
  - New Credit Control tab in `SettingsPage` (all 8 settings groups, org defaults & owner lock, version history, impact preview modal).
  - `NotificationDrawer` updated with `Acknowledge` action.
- **MCP Server (`mcp-server`):**
  - Read tools: `lamsuite_credit_dashboard`, `lamsuite_customer_credit_status`, `lamsuite_credit_reports`.
  - Write tools: `lamsuite_credit_hold`, `lamsuite_credit_release`, `lamsuite_credit_override`, `lamsuite_update_credit_profile`.
