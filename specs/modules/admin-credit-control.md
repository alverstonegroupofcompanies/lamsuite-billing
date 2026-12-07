# Module Spec: Central Admin Credit Control (ACC)

**Module Prefix:** `ACC` (Central Admin Credit Control) · **Related:** `CRD-001`..`CRD-007`, `SET-005`..`SET-007`, `NTF-001`..`NTF-003`

## 1. Overview
Provides store owners, managers, and accountants with full visibility and control over customer credit periods, aging receivables, blocked accounts, exemptions, manual holds, overrides, and reconciliation reports in the Admin Panel.

---

## 2. Requirement Specifications & Acceptance Criteria

### [ACC-001] Credit Control Dashboard & 6-Bucket Aging
- **Story:** As a store owner, I want a Credit Control dashboard showing customer statuses, overdue lists, upcoming dues, and 6-bucket aging reconciled to the ledger.
- **Acceptance Criteria:**
  - Displays summary counts and total amounts by status: `ok`, `due_soon`, `overdue_in_grace`, `blocked`.
  - Overdue list is sortable by overdue amount and age (days overdue), showing customer name, phone, oldest due date, grace end / block date, and overdue amount.
  - Upcoming dues list shows invoices due within the configured reminder window.
  - Aging buckets: `Current` (not yet due), `1–15 days`, `16–30 days`, `31–60 days`, `61–90 days`, `> 90 days` past `due_date`, reconciling to the paisa (`±0.01`) with invoices, receipts, advances, credit notes, and customer ledger.
  - Lists currently blocked customers, active/historical overrides & promise-to-pay extensions, and notifications sent/acknowledged.

### [ACC-002] Customer Credit Profile, Exemptions & Manual Hold/Release
- **Story:** As an admin, I want to manage each customer's credit terms, exemptions, and manual holds from their credit profile.
- **Acceptance Criteria:**
  - Customer credit profile displays: `credit_limit`, `credit_days` override, `grace_days` override, `never_block` flag, `credit_hold` status (with reason), `reminder_consent` (with channel, timestamp, actor), unpaid invoices with due dates, payment history, and statement download/send.
  - **When** an admin enables or releases `credit_hold`, a reason is required and written to `audit_logs`.
  - **When** `never_block = true`, the customer is exempt from automatic overdue-period blocks (manual `credit_hold` and `credit_limit` still apply).

### [ACC-003] Credit Control Reports & Exports
- **Story:** As an accountant or owner, I want to view and export overdue, aging, block/override, reminder, and collection efficiency reports to spreadsheet (CSV/Excel) and PDF.
- **Acceptance Criteria:**
  - Reports available in Admin Panel and API:
    1. Overdue Invoices
    2. Customer Aging (6-bucket)
    3. Credit Blocks & Overrides
    4. Reminders Sent
    5. Collection Efficiency
  - All reports export to CSV/Excel and PDF, and are strictly filtered to the active store (or display a Store column in owner cross-store views).
