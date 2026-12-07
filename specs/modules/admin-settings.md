# Module Spec: Central Admin Settings (SET)

**Module Prefix:** `SET` (Central Admin Settings)

## 1. Overview
Governs central store configuration in the Admin Panel, including document numbering policies (`SET-001`..`SET-004`) and credit period control policies (`SET-005`..`SET-007`) with organization defaults, owner locking, and versioned audit trails.

---

## 2. Document Numbering & Operational Policy (`SET-001`..`SET-004`)
- **SET-001:** Numbering policy per store and document type (prefix, padding, start, financial-year start, live preview, 16-char validation, locked after first issue).
- **SET-002:** Series change/void audit with required reason.
- **SET-003:** Held-bill recall scope (`store` | `counter`, default `store`).
- **SET-004:** Draft retention days and connection/version policy.

---

## 3. Credit Control Settings (`SET-005`..`SET-007`)

### [SET-005] Master Switch, Defaults, Grace & Enforcement Start Date
- **Story:** As a store owner, I want to enable/disable credit control, set default credit/grace days, and phase in enforcement with an impact preview so existing customers are not unexpectedly mass-blocked.
- **Acceptance Criteria:**
  - **Given** `credit_control_enabled = false` (master switch OFF),
  - **Then** all automatic blocks lift immediately, no credit reminders/notifications are generated, and billing proceeds without credit-period blocks.
  - **When** `credit_control_enabled` is toggled `ON` or a stricter rule (shorter `default_credit_days`, shorter `default_grace_days`, or lower `min_overdue_amount`) is previewed/saved,
  - **Then** the Admin Panel displays an **impact preview** (count and list of affected customers by status) before saving.
  - **Given** `enforcement_start_date` is in the future (in store timezone),
  - **Then** notices/previews are available, but hard blocking does not trigger until `enforcement_start_date`.

### [SET-006] Block Scope, Thresholds, Override Policy & Reminder Schedule
- **Story:** As an admin, I want to configure block scope, minimum overdue amount, override rules, and reminder schedules per store.
- **Acceptance Criteria:**
  - Configurable fields:
    - `default_credit_days` (int ≥ 0, default `30`), `default_grace_days` (int ≥ 0, default `15`)
    - `block_after_grace` (bool, default `true`), `block_scope` (`credit_sales_only` | `all_sales`, default `credit_sales_only`)
    - `min_overdue_amount` (decimal ≥ 0, default `0.00`)
    - `allow_override` (bool, default `true`), `override_approver_roles` (array, default `['store_owner','admin','manager']`), `override_reason_required` (bool, default `true`), `override_max_extension_days` (int ≥ 1, default `30`)
    - `reminder_days_before` (int[], e.g. `[3, 1]`), `notify_on_due_date` (bool), `notify_on_grace_start` (bool), `final_notice_days_before_block` (int, default `2`), `daily_check_time` (`HH:MM` in store timezone, default `09:00`).

### [SET-007] Organization Defaults, Owner Lock & Versioned Audit Trail
- **Story:** As an organization owner, I want organization-wide default credit settings with field locking so branch admins cannot weaken credit discipline, with every change versioned and audited.
- **Acceptance Criteria:**
  - Organization defaults are stored per owner/organization account (`organization_credit_settings`); stores inherit any field not explicitly overridden.
  - `store_owner` / `super_admin` can lock individual fields (or all credit fields); branch `admin` / `manager` roles receive HTTP `403` if attempting to modify locked fields.
  - Every save creates an immutable row in `credit_control_setting_versions` (with version number, full snapshot, actor, reason) and an `audit_logs` entry.
