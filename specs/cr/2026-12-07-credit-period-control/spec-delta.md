# Spec Delta — Credit Period Control (Reminders, Grace Period & Billing Block)

**CR:** 2026-12-07 · **Status:** DRAFT — Awaiting Spec Approval (Gate 1)
**Modules Touched:** `CRD` (Credit Control Core & POS Billing) · `ACC` (Central Admin Credit Control) · `SET` (Central Admin Settings) · `NTF` (Central Admin Notifications) · `Constitution` (`P-CREDIT-CONTROL`)

---

## 1. What & Why

### Goal
When a customer does not pay within their credit period, the system warns the store, waits a configurable grace ("cool-off") period, and then blocks new credit billing to that customer until the overdue amount is paid or a manager overrides. The entire feature can be switched on or off, and tuned per store (with organization defaults), from the admin panel.

### Why
Stores extending credit to B2B and regular retail customers currently have only a static `credit_limit` (amount cap) check at tender time. Without time-based credit period tracking, overdue receivables accumulate silently, cashiers have no visibility into aging dues at the counter, and owners have no automated reminders, grace-period warnings, or enforceable billing blocks.

### Definitions (Normative)
- **Credit period:** Number of days a customer may take to pay an invoice. Default set per store, overridable per customer.
- **Due date:** `due_date = invoice_date + credit_days` that applied when the invoice was committed. It is stored on the invoice and never changes if the customer's credit days change later.
- **Overdue:** From the day after the due date until the invoice is fully paid.
- **Grace (cool-off) period:** Extra days after the due date during which the customer is warned but not blocked. Default `15` days; `0` is allowed.
- **Blocked:** From the day after the grace period ends, while any unpaid amount past the due date is above the minimum overdue amount.
- **Worked example:** Invoice dated `1 Dec`, credit period `30` days → due `31 Dec`, overdue from `1 Jan`, grace of `15` days ends `15 Jan`, blocked from `16 Jan`.
- **Overdue amount:** Unpaid part of invoices past their due date, after receipts, advances, and credit notes. Payments are allocated to invoices (oldest first by default, or to a chosen invoice). Cancelled invoices are excluded. Returns reduce the unpaid amount through credit notes.

---

## 2. Constitution Delta (`specs/constitution.md`)

### New Principle — `P-CREDIT-CONTROL` (Store-scoped, Server-enforced)
| # | Rule | Enforcement |
|---|------|-------------|
| R1 | Credit control settings, customer credit profiles, overrides, and notifications are strictly store-scoped (`store_id` NOT NULL); organization defaults are inherited per store and never leak customer data across stores. | `CreditControlTenantIsolationTest` |
| R2 | Invoice `due_date` is computed and persisted on the server at commit time (`invoice_date + effective_credit_days`) in the store's timezone and is immutable thereafter when customer/store credit days change. | `CreditPeriodDueDateTest` |
| R3 | Credit block enforcement is evaluated and enforced by the server at invoice commit/conversion time (not only on customer selection), returning a specific error code (`CREDIT_PERIOD_BLOCKED`) and message. | `CreditBlockServerEnforcementTest` |
| R4 | Every credit control setting change, manual hold/release, and manager override is versioned/audited with actor, timestamp, counter (where applicable), reason, and validity. | `CreditAuditTest` |

---

## 3. Requirement Specifications & Acceptance Criteria

### 3.1 Core Credit Period & Billing (`CRD`)

#### [CRD-001] Immutable Invoice Due Date & Credit Period Resolution
- **Story:** As a store owner, I want each committed credit/unpaid invoice to lock in its due date based on the credit period in effect at commit time, so later policy changes do not retroactively alter past bills.
- **Acceptance Criteria:**
  - **Given** a store default credit period of `30` days (or a customer override of `15` days),
  - **When** an invoice is committed on `2026-12-01` (in the store's timezone),
  - **Then** `due_date` is stored as `2026-12-31` (or `2026-12-16` for the override) and `credit_days_applied` is recorded.
  - **When** the store default or customer `credit_days` is later changed,
  - **Then** existing invoices keep their stored `due_date` unchanged; only newly committed invoices use the new value.
  - **When** a customer has `credit_days` set, it overrides the store default; if null/unset, the store default applies.

#### [CRD-002] Overdue, Grace Period & Block State Calculation
- **Story:** As a system, I need deterministic, calendar-day credit status calculation in the store's timezone so reminders, warnings, and blocks fire on the exact right day.
- **Acceptance Criteria:**
  - **Given** an invoice dated `1 Dec` with `30` credit days (`due_date = 31 Dec`) and grace period `15` days:
    - On `31 Dec`: invoice is due today (not overdue).
    - On `1 Jan` through `15 Jan`: invoice is **overdue (in grace)**; `days_overdue = 1..15`, `grace_days_left = 14..0`, `block_starts_on = 16 Jan`.
    - On `16 Jan` onward: customer status is **blocked** if total overdue amount > `min_overdue_amount` (default `0`).
  - **Given** grace period is `0` days,
  - **Then** the customer is blocked from the day after `due_date` (`1 Jan` in the example).
  - **Given** weekends or public holidays fall within credit or grace periods,
  - **Then** they count as normal calendar days.
  - **Given** a customer with `never_block = true`,
  - **Then** automatic overdue-period blocking never sets status to `blocked` (status remains `overdue_in_grace` / `ok` for reporting, unless a manual `credit_hold` is active).
  - **Given** a walk-in customer (no registered `party_id` or walk-in flag),
  - **Then** credit period blocking never applies.

#### [CRD-003] Payment Allocation, Credit Notes, Advances & Back-dated Receipts
- **Story:** As a cashier or accountant, I want payments, advances, returns (credit notes), and cancelled invoices to accurately and immediately update overdue amounts and lift blocks.
- **Acceptance Criteria:**
  - **Given** multiple unpaid invoices,
  - **When** a customer receipt is recorded without explicit invoice selection,
  - **Then** it allocates oldest-due-first; when explicit invoices are chosen, it allocates to those chosen invoices.
  - **Given** a cancelled invoice,
  - **Then** it is excluded from overdue and aging calculations.
  - **Given** a sales return / credit note,
  - **Then** it reduces the customer's unpaid/overdue amount.
  - **Given** a partial payment or back-dated receipt that reduces overdue amount to `<= min_overdue_amount`,
  - **Then** the customer's credit status is recalculated immediately and any overdue block is lifted.

#### [CRD-004] Daily Scheduled Check & Event-Driven Status Recalculation
- **Story:** As a store owner, I want customer credit statuses and alerts updated automatically every day at a configured time in the store's timezone, and immediately on payments or invoice changes.
- **Acceptance Criteria:**
  - **Given** credit control is `ON`,
  - **When** the daily scheduled job runs at the store's configured time (in `StoreClock::timezone($store)`),
  - **Then** every active customer's status (`ok`, `due_soon`, `overdue_in_grace`, `blocked`) is evaluated and persisted/updated.
  - **When** a receipt is posted, an invoice is committed/edited/cancelled, or a credit note is issued,
  - **Then** that customer's credit status is recalculated synchronously.
  - **Given** 100,000 customers in a store,
  - **Then** the daily sweep completes efficiently using set-based/chunked SQL queries without N+1 per-customer queries.

#### [CRD-005] Billing Screen Customer Status Banner & Blocked Dialog
- **Story:** As a cashier, I want immediate visibility of a customer's credit status when selecting them on the billing screen, and keyboard-accessible resolution options if they are blocked, without losing my cart.
- **Acceptance Criteria:**
  - **Given** credit control is `ON` and a registered customer is selected (or found by mobile number),
  - **When** the server returns `due_soon` or `overdue_in_grace`,
  - **Then** a clear, non-blocking banner displays overdue amount, oldest due date, days left in grace period, and a shortcut to **Receive payment**.
  - **When** the server returns `blocked`,
  - **Then** a keyboard-operable dialog lists overdue invoices, total overdue, days overdue, and oldest invoice, with options:
    1. **Receive payment now** (opens receipt dialog; billing continues without losing cart once overdue is cleared),
    2. **Manager override** (approver PIN, reason, scope: this bill or until chosen date),
    3. **Continue as cash-only** (available when block scope is `credit_sales_only`),
    4. **Change customer**.
  - **When** any dialog option is used or cancelled, the open cart items are preserved.

#### [CRD-006] Server-Side Commit Enforcement & Specific Error Contract
- **Story:** As a store owner, I want the server to enforce credit period blocks at invoice save/conversion time so concurrent status changes or API/MCP clients cannot bypass the rule.
- **Acceptance Criteria:**
  - **Given** a customer becomes blocked between selection and bill save, or an API/MCP client submits a blocked credit sale,
  - **When** `POST /api/invoices` (or quotation-to-invoice conversion) is called without a valid override,
  - **Then** the server refuses with HTTP `422`, error code `CREDIT_PERIOD_BLOCKED`, and a specific message such as `"Credit blocked: ₹X overdue since <date>; grace ended <date>"` (never a generic business-rule error).
  - **Given** `block_scope = credit_sales_only`,
  - **When** the sale is cash-only / fully paid (`credit == 0`),
  - **Then** the server allows the sale.
  - **Given** `block_scope = all_sales`,
  - **When** any sale is attempted for a blocked customer without override,
  - **Then** the server refuses it with `CREDIT_PERIOD_BLOCKED`.
  - **Given** a sales return, credit note, receipt, or quotation creation,
  - **Then** it is never blocked by credit period control.
  - **Given** a customer also has a `credit_limit` (amount),
  - **Then** both `credit_limit` and credit period block rules apply independently.

#### [CRD-007] Manager Override & Promise-to-Pay Extension
- **Story:** As a store manager, I want to override a credit block using my approver PIN for either a single bill or until a promised payment date, with full auditability.
- **Acceptance Criteria:**
  - **Given** `allow_override = true` and an authorized approver enters a valid PIN (and reason if `reason_required = true`),
  - **When** overriding for **this one bill**,
  - **Then** a single-use override grant allows that invoice to commit and records approver, counter, reason, validity (`single_bill`), and `invoice_number` in the audit log and overrides register.
  - **When** overriding **until a chosen date** ("promise to pay"),
  - **Then** an active extension record allows credit billing for that customer until `23:59:59` on the chosen date in the store's timezone, and is audited and visible in the admin panel.
  - **Given** `allow_override = false` or an unauthorized user/invalid PIN,
  - **Then** the server rejects the override with HTTP `403`/`422`.

---

### 3.2 Central Admin Settings (`SET` — extending `SET-001..004`)

#### [SET-005] Master Switch, Defaults, Grace & Enforcement Start Date
- **Story:** As a store owner, I want to enable/disable credit control, set default credit/grace days, and phase in enforcement with a preview so existing customers are not unexpectedly mass-blocked.
- **Acceptance Criteria:**
  - **Given** `credit_control_enabled = false` (master switch OFF),
  - **Then** all automatic blocks lift immediately, no reminders/notifications are generated, and billing proceeds without credit-period blocks.
  - **Given** `credit_control_enabled` is being turned `ON` or a stricter rule (shorter credit/grace days or lower minimum overdue) is being saved,
  - **Then** the admin panel displays a live **impact preview** (count and list of customers who would become `due_soon`, `overdue_in_grace`, or `blocked`) before saving.
  - **Given** `enforcement_start_date` is set in the future,
  - **Then** reminders/notices may be previewed/sent, but hard blocking does not trigger until `enforcement_start_date` in the store's timezone.

#### [SET-006] Block Scope, Thresholds, Override Policy & Reminder Schedule Settings
- **Story:** As an admin, I want to configure block scope (`credit_sales_only` vs `all_sales`), minimum overdue amount, override rules, and reminder schedule per store.
- **Acceptance Criteria:**
  - Settings include: `block_after_grace` (bool), `block_scope` (`credit_sales_only` | `all_sales`), `min_overdue_amount` (decimal ≥ 0, default `0`), `allow_override` (bool), `override_approver_roles` / approvers, `override_reason_required` (bool), `override_max_extension_days`, `reminder_days_before` (e.g. `[3, 1]`), `notify_on_due_date` (bool), `notify_on_grace_start` (bool), `final_notice_days_before_block` (e.g. `2`), `daily_check_time` (HH:MM in store timezone).

#### [SET-007] Organization Defaults, Owner Lock & Versioned Audit Trail
- **Story:** As an organization owner, I want to define organization-wide default credit settings and lock specific settings so branch admins cannot weaken credit discipline.
- **Acceptance Criteria:**
  - **Given** organization defaults configured by `store_owner` / `super_admin`,
  - **When** a store has not overridden a field, it inherits the organization default.
  - **When** the owner locks a setting field (or the entire credit policy),
  - **Then** branch admins see the locked state and cannot modify it via UI or API (HTTP `403`).
  - **When** any credit setting is changed (org or store level),
  - **Then** a new version record is created and an audit log entry records actor, timestamp, old values, new values, and reason.

---

### 3.3 Central Admin Notifications (`NTF`)

#### [NTF-001] Deduplicated Stage Notifications & Daily Digest
- **Story:** As a store manager, I want credit alerts generated once per customer, invoice, and stage (or as a daily digest) so my inbox is actionable without spam.
- **Acceptance Criteria:**
  - Stages: `due_soon`, `due_today`, `overdue_grace_started`, `final_notice_before_block`, `blocked`, `unblocked_after_payment`, `override_used`.
  - Each notification includes: customer name/ID, invoice number(s), overdue amount, days overdue, and `block_starts_on` date.
  - **Given** a notification for `(store_id, customer_id, invoice_id, stage)` has already been created,
  - **When** the daily sweep runs again for the same stage,
  - **Then** no duplicate notification is created.
  - **Given** `digest_mode = true`,
  - **Then** eligible daily reminders are rolled into a single daily digest per store/recipient at the configured time.

#### [NTF-002] Multi-Channel Delivery, Quiet Hours & Counter Bell
- **Story:** As a store owner, I want alerts delivered to chosen recipients via in-app notification centre (admin panel + counter bell), email, SMS, or WhatsApp/chat, respecting quiet hours.
- **Acceptance Criteria:**
  - Both admin panel and POS counter display a notification bell with live unread count for the active store.
  - External channels (`email`, `sms`, `whatsapp`/`chat`) dispatch to configured store recipients using existing store SMTP/SMS/WhatsApp providers.
  - **Given** current store time is within configured `quiet_hours` (`start` to `end`),
  - **Then** external dispatches are queued/deferred until quiet hours end (in-app notifications are still recorded).

#### [NTF-003] Unacknowledged Block Escalation & Customer Reminders with Consent
- **Story:** As a store owner, I want unacknowledged blocked-customer alerts escalated to me, and optional customer reminders sent only with recorded consent.
- **Acceptance Criteria:**
  - **Given** a `blocked` notification remains unacknowledged for `escalation_after_hours` (default `24h`),
  - **Then** an escalation alert is sent to the store owner (once per block event).
  - **Given** `customer_reminders_enabled = false` (default),
  - **Then** no messages are ever sent to customers.
  - **Given** `customer_reminders_enabled = true` AND the customer has recorded consent (`reminder_consent = true`),
  - **Then** reminders are rendered from editable store templates (supporting placeholders like `{customer_name}`, `{invoice_number}`, `{overdue_amount}`, `{due_date}`, `{block_date}`) and dispatched via the consented channel, with every send logged.

---

### 3.4 Central Admin Credit Control (`ACC`)

#### [ACC-001] Credit Control Dashboard & Aging Buckets
- **Story:** As a store owner, I want a dedicated Credit Control dashboard showing customer statuses, overdue lists, upcoming dues, and 6-bucket aging reconciled to the ledger.
- **Acceptance Criteria:**
  - Displays summary counts by status (`ok`, `due_soon`, `overdue_in_grace`, `blocked`).
  - Overdue list sortable by overdue amount and age.
  - Upcoming dues list (invoices due within configured `due_soon` window).
  - Aging buckets: `Current`, `1-15 days`, `16-30 days`, `31-60 days`, `61-90 days`, `> 90 days` — reconciling to the paisa with invoices, payments, credit notes, and customer ledger.
  - Lists blocked customers, active/past overrides & promise-to-pay extensions, and notifications sent/acknowledged.

#### [ACC-002] Customer Credit Profile, Exemptions & Manual Hold/Release
- **Story:** As an admin, I want to manage each customer's credit terms, exemptions, and manual holds from their credit profile.
- **Acceptance Criteria:**
  - Customer credit profile displays: `credit_limit`, `credit_days` override, `grace_days` override, `never_block` flag, `credit_hold` status (with reason), `reminder_consent`, unpaid invoices, payment history, and statement download/send.
  - **When** an admin toggles `credit_hold` ON or releases it, a reason is required and audited.

#### [ACC-003] Credit Control Reports & Exports
- **Story:** As an accountant or owner, I want to view and export overdue, aging, block/override, reminder, and collection efficiency reports to spreadsheet (CSV/Excel) and PDF.
- **Acceptance Criteria:**
  - Reports available in Admin Panel (and API): Overdue Invoices, Customer Aging (6-bucket), Credit Blocks & Overrides, Reminders Sent, Collection Efficiency.
  - Exportable to CSV/Excel and PDF, strictly filtered to the active store (or store-columned in owner cross-store view).

---

## 4. Non-Functional Requirements

- **NFR-CRD-01 (Scale):** Daily credit sweep and overdue/aging queries must handle `100,000` customers per store within acceptable batch/query budgets (indexed queries, chunked sweep, no N+1).
- **NFR-CRD-02 (Paisa Exactness):** All overdue, allocated, aging, and ledger totals must reconcile to `0.01` (1 paisa) using integer-paise or `round(..., 2)` arithmetic matching `Money` / `PaymentAllocationService`.
- **NFR-CRD-03 (Timezone):** All date comparisons (`due_date`, `today`, `grace_end`, `block_date`, `quiet_hours`, `daily_check_time`) use `StoreClock` in the store's configured timezone.
- **NFR-CRD-04 (Parity):** All operations work identically via Backend API, Admin Panel, POS Billing Screen, and MCP Server under the same RBAC permissions and audit logging.

---

## 5. Clarification Questions (with Recommended Defaults)

Please review and confirm or adjust these 6 defaults before I proceed to the Plan & Tasks (Gate 2):

1. **Organization Defaults & Owner Lock Storage:** LamSuite currently has `stores` without a separate `organizations` table (`store_owner` users can own multiple stores). Should organization-level credit defaults and field locks be stored per owner/organization account (`organization_credit_settings` keyed by owner/org) so all stores under that owner inherit them unless overridden (when unlocked)?
   - **Recommended default:** Yes — store organization defaults per owner/account with `locked_fields` JSON/list; only `store_owner` or `super_admin` can edit org defaults or lock/unlock fields.
2. **Customer Reminder Consent Capture:** Where and how should customer reminder consent be recorded?
   - **Recommended default:** Add `reminder_consent` (boolean, default `false`), `reminder_consent_at`, `reminder_consent_by`, and `reminder_consent_channel` (`sms` | `whatsapp` | `email`) on `parties`, editable in both Admin Customer Profile and POS Customer Quick-Add/Edit, with an audit log entry on change.
3. **Promise-to-Pay Extension Scope:** When a manager grants an override "until a chosen date", does it cover all credit bills for that customer until `23:59:59` on that date in the store's timezone?
   - **Recommended default:** Yes — the customer is unblocked for credit billing until `23:59:59` on the chosen date in the store's timezone (subject to `credit_limit` and manual `credit_hold`), and any new or existing overdue bills are covered until that date expires.
4. **Unallocated Advances & Credit Notes in Overdue Amount:** If a customer has an unallocated advance receipt or unallocated credit note (not yet linked to a specific invoice), should it reduce the customer's net overdue amount when evaluating whether they are above `min_overdue_amount`?
   - **Recommended default:** Yes — subtract unallocated receipts/advances and unallocated credit notes from the customer's gross overdue invoice balance when evaluating the block threshold, while showing unallocated credits clearly on the profile/aging view.
5. **Counter Notification Bell & Escalation Delay:** Should the POS counter bell read from the same store-scoped `notifications` table as the Admin Panel, and what default escalation delay should apply to unacknowledged `blocked` alerts?
   - **Recommended default:** Yes — share `notifications` (with `acknowledged_at`, `acknowledged_by`, `escalated_at`), expose `/api/notifications` (or `/api/till/notifications`) to the counter bell, and default escalation of unacknowledged `blocked` alerts to `store_owner` after `24` hours (configurable `1–72` hours).
6. **Manual `credit_hold` vs `block_scope`:** Should a manual `credit_hold` follow the store's `block_scope` (`credit_sales_only` vs `all_sales`), or always block credit sales only?
   - **Recommended default:** Follow the store's `block_scope` (`credit_sales_only` by default; `all_sales` if the store configured `all_sales`), while `never_block` exempts only automatic overdue-period blocks (not manual `credit_hold`).
