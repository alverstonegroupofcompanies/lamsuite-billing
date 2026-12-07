# Module Spec: Central Admin Notifications (NTF)

**Module Prefix:** `NTF` (Central Admin Notifications)

## 1. Overview
Governs credit period alerts, multi-channel delivery (in-app Admin Panel & POS Counter bell, email, SMS, WhatsApp/chat), quiet hours, daily digests, unacknowledged alert escalation, and consented customer reminders.

---

## 2. Requirement Specifications & Acceptance Criteria

### [NTF-001] Deduplicated Stage Notifications & Daily Digest
- **Story:** As a store manager, I want credit alerts generated once per customer, invoice, and stage (or as a daily digest) so my inbox is actionable without spam.
- **Acceptance Criteria:**
  - Supported stages: `due_soon`, `due_today`, `overdue_grace_started`, `final_notice_before_block`, `blocked`, `unblocked_after_payment`, `override_used`.
  - Each notification payload includes: `customer_id`, `customer_name`, `invoice_ids` / `invoice_numbers`, `overdue_amount`, `days_overdue`, and `block_starts_on`.
  - Deduplication key `(store_id, customer_id, invoice_id, stage)` ensures each stage fires at most once per invoice cycle.
  - **When** `digest_mode = true`, eligible daily alerts are consolidated into a single daily digest per store/recipient at `daily_check_time`.

### [NTF-002] Multi-Channel Delivery, Quiet Hours & Counter Bell
- **Story:** As a store owner, I want alerts delivered to chosen recipients via in-app notification centre (admin panel + counter bell), email, SMS, or WhatsApp/chat, respecting quiet hours.
- **Acceptance Criteria:**
  - Both Admin Panel and POS Counter display a notification bell with live unread count for the active store.
  - External channels (`email`, `sms`, `whatsapp`) dispatch to configured store recipients using existing store SMTP/SMS/WhatsApp providers.
  - **When** current store time (`StoreClock`) falls within `quiet_hours_start..quiet_hours_end`, external dispatches are deferred until quiet hours end; in-app notifications are still created immediately.

### [NTF-003] Unacknowledged Block Escalation & Customer Reminders with Consent
- **Story:** As a store owner, I want unacknowledged blocked-customer alerts escalated to me, and optional customer reminders sent only with recorded consent.
- **Acceptance Criteria:**
  - **Given** a `blocked` notification remains unacknowledged (`acknowledged_at IS NULL`) for `escalation_after_hours` (default `24`),
  - **Then** an escalation alert is sent to the `store_owner` (at most once per block event, recorded via `escalated_at`).
  - **Given** `customer_reminders_enabled = false` (default), no messages are sent to customers.
  - **Given** `customer_reminders_enabled = true` AND `party.reminder_consent = true`,
  - **Then** reminders are rendered from editable store templates (`{customer_name}`, `{invoice_number}`, `{overdue_amount}`, `{due_date}`, `{block_date}`) and dispatched via the customer's consented channel, with every dispatch logged in `credit_notification_logs`.
