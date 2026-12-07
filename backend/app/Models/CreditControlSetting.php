<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class CreditControlSetting extends Model
{
    protected $table = 'credit_control_settings';

    protected $fillable = [
        'store_id',
        'credit_control_enabled',
        'default_credit_days',
        'default_grace_days',
        'block_after_grace',
        'block_scope',
        'min_overdue_amount',
        'allow_override',
        'override_approver_roles',
        'override_reason_required',
        'override_max_extension_days',
        'reminder_days_before',
        'notify_on_due_date',
        'notify_on_grace_start',
        'final_notice_days_before_block',
        'daily_check_time',
        'channels',
        'recipient_user_ids',
        'quiet_hours_start',
        'quiet_hours_end',
        'digest_mode',
        'escalation_after_hours',
        'customer_reminders_enabled',
        'customer_templates',
        'enforcement_start_date',
        'use_org_defaults',
        'version',
    ];

    protected $casts = [
        'credit_control_enabled' => 'boolean',
        'default_credit_days' => 'integer',
        'default_grace_days' => 'integer',
        'block_after_grace' => 'boolean',
        'min_overdue_amount' => 'decimal:2',
        'allow_override' => 'boolean',
        'override_approver_roles' => 'array',
        'override_reason_required' => 'boolean',
        'override_max_extension_days' => 'integer',
        'reminder_days_before' => 'array',
        'notify_on_due_date' => 'boolean',
        'notify_on_grace_start' => 'boolean',
        'final_notice_days_before_block' => 'integer',
        'channels' => 'array',
        'recipient_user_ids' => 'array',
        'digest_mode' => 'boolean',
        'escalation_after_hours' => 'integer',
        'customer_reminders_enabled' => 'boolean',
        'customer_templates' => 'array',
        'enforcement_start_date' => 'date:Y-m-d',
        'use_org_defaults' => 'boolean',
        'version' => 'integer',
    ];

    public const DEFAULT_TEMPLATES = [
        'due_soon' => 'Reminder: Invoice {invoice_number} for ₹{overdue_amount} is due on {due_date}.',
        'due_today' => 'Notice: Invoice {invoice_number} for ₹{overdue_amount} is due today ({due_date}).',
        'overdue_grace_started' => 'Overdue Notice: ₹{overdue_amount} is past due since {due_date}. Credit block starts on {block_date}.',
        'final_notice_before_block' => 'Final Notice: ₹{overdue_amount} remains unpaid. Credit billing will be blocked on {block_date}.',
        'blocked' => 'Credit Blocked: ₹{overdue_amount} is overdue past grace period. Please settle to resume credit billing.',
    ];

    public static function defaultAttributes(): array
    {
        return [
            'credit_control_enabled' => false,
            'default_credit_days' => 30,
            'default_grace_days' => 15,
            'block_after_grace' => true,
            'block_scope' => 'credit_sales_only',
            'min_overdue_amount' => 0.0,
            'allow_override' => true,
            'override_approver_roles' => ['store_owner', 'admin', 'manager'],
            'override_reason_required' => true,
            'override_max_extension_days' => 30,
            'reminder_days_before' => [3, 1],
            'notify_on_due_date' => true,
            'notify_on_grace_start' => true,
            'final_notice_days_before_block' => 2,
            'daily_check_time' => '09:00',
            'channels' => ['in_app' => true, 'email' => false, 'sms' => false, 'whatsapp' => false],
            'recipient_user_ids' => [],
            'quiet_hours_start' => null,
            'quiet_hours_end' => null,
            'digest_mode' => false,
            'escalation_after_hours' => 24,
            'customer_reminders_enabled' => false,
            'customer_templates' => self::DEFAULT_TEMPLATES,
            'enforcement_start_date' => null,
            'use_org_defaults' => true,
        ];
    }

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }
}
