<?php

namespace Tests\Feature\Constitution;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

class CreditControlSchemaTest extends TestCase
{
    use RefreshDatabase;

    public function test_credit_control_tables_exist_with_required_columns(): void
    {
        $this->assertTrue(Schema::hasTable('organization_credit_settings'));
        $this->assertTrue(Schema::hasColumns('organization_credit_settings', [
            'id', 'owner_user_id', 'settings', 'locked_fields', 'version', 'updated_by',
        ]));

        $this->assertTrue(Schema::hasTable('credit_control_settings'));
        $this->assertTrue(Schema::hasColumns('credit_control_settings', [
            'id', 'store_id', 'credit_control_enabled', 'default_credit_days', 'default_grace_days',
            'block_after_grace', 'block_scope', 'min_overdue_amount', 'allow_override',
            'override_approver_roles', 'override_reason_required', 'override_max_extension_days',
            'reminder_days_before', 'notify_on_due_date', 'notify_on_grace_start',
            'final_notice_days_before_block', 'daily_check_time', 'channels',
            'recipient_user_ids', 'quiet_hours_start', 'quiet_hours_end', 'digest_mode',
            'escalation_after_hours', 'customer_reminders_enabled', 'customer_templates',
            'enforcement_start_date', 'use_org_defaults', 'version',
        ]));

        $this->assertTrue(Schema::hasTable('credit_control_setting_versions'));
        $this->assertTrue(Schema::hasColumns('credit_control_setting_versions', [
            'id', 'store_id', 'owner_user_id', 'version', 'snapshot', 'locked_fields', 'changed_by', 'reason', 'created_at',
        ]));

        $this->assertTrue(Schema::hasTable('credit_overrides'));
        $this->assertTrue(Schema::hasColumns('credit_overrides', [
            'id', 'store_id', 'customer_id', 'counter_id', 'approver_id', 'approver_name',
            'override_type', 'valid_until', 'document_external_id', 'invoice_id', 'invoice_number',
            'reason', 'overdue_amount_at_override', 'status', 'revoked_by', 'revoked_at',
        ]));

        $this->assertTrue(Schema::hasTable('credit_notification_logs'));
        $this->assertTrue(Schema::hasColumns('credit_notification_logs', [
            'id', 'store_id', 'customer_id', 'invoice_id', 'stage', 'channel',
            'recipient_type', 'recipient_ref', 'status', 'sent_at', 'deferred_until',
            'dedup_key', 'payload',
        ]));
    }

    public function test_existing_tables_have_credit_control_columns(): void
    {
        $this->assertTrue(Schema::hasColumns('parties', [
            'credit_days', 'grace_days', 'never_block', 'credit_hold', 'credit_hold_reason',
            'credit_hold_at', 'credit_hold_by', 'credit_status', 'credit_status_updated_at',
            'reminder_consent', 'reminder_consent_at', 'reminder_consent_by', 'reminder_consent_channel',
        ]));

        $this->assertTrue(Schema::hasColumns('invoices', [
            'credit_days_applied',
        ]));

        $this->assertTrue(Schema::hasColumns('notifications', [
            'acknowledged_at', 'acknowledged_by', 'escalated_at', 'recipient_role',
        ]));
    }
}
