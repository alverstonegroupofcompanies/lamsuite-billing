<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('organization_credit_settings', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('owner_user_id')->unique();
            $table->json('settings');
            $table->json('locked_fields')->nullable();
            $table->unsignedInteger('version')->default(1);
            $table->unsignedBigInteger('updated_by')->nullable();
            $table->timestamps();
        });

        Schema::create('credit_control_settings', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('store_id')->unique();
            $table->boolean('credit_control_enabled')->default(false);
            $table->unsignedInteger('default_credit_days')->default(30);
            $table->unsignedInteger('default_grace_days')->default(15);
            $table->boolean('block_after_grace')->default(true);
            $table->string('block_scope', 32)->default('credit_sales_only');
            $table->decimal('min_overdue_amount', 12, 2)->default(0);
            $table->boolean('allow_override')->default(true);
            $table->json('override_approver_roles')->nullable();
            $table->boolean('override_reason_required')->default(true);
            $table->unsignedInteger('override_max_extension_days')->default(30);
            $table->json('reminder_days_before')->nullable();
            $table->boolean('notify_on_due_date')->default(true);
            $table->boolean('notify_on_grace_start')->default(true);
            $table->unsignedInteger('final_notice_days_before_block')->default(2);
            $table->string('daily_check_time', 5)->default('09:00');
            $table->json('channels')->nullable();
            $table->json('recipient_user_ids')->nullable();
            $table->string('quiet_hours_start', 5)->nullable();
            $table->string('quiet_hours_end', 5)->nullable();
            $table->boolean('digest_mode')->default(false);
            $table->unsignedInteger('escalation_after_hours')->default(24);
            $table->boolean('customer_reminders_enabled')->default(false);
            $table->json('customer_templates')->nullable();
            $table->date('enforcement_start_date')->nullable();
            $table->boolean('use_org_defaults')->default(true);
            $table->unsignedInteger('version')->default(1);
            $table->timestamps();
        });

        Schema::create('credit_control_setting_versions', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('store_id')->nullable()->index();
            $table->unsignedBigInteger('owner_user_id')->nullable()->index();
            $table->unsignedInteger('version');
            $table->json('snapshot');
            $table->json('locked_fields')->nullable();
            $table->unsignedBigInteger('changed_by')->nullable();
            $table->string('reason', 500)->nullable();
            $table->timestamp('created_at')->useCurrent();
        });

        Schema::create('credit_overrides', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('store_id')->index();
            $table->unsignedBigInteger('customer_id')->index();
            $table->unsignedBigInteger('counter_id')->nullable();
            $table->unsignedBigInteger('approver_id');
            $table->string('approver_name');
            $table->string('override_type', 24);
            $table->date('valid_until')->nullable();
            $table->string('document_external_id', 100)->nullable();
            $table->unsignedBigInteger('invoice_id')->nullable();
            $table->string('invoice_number', 64)->nullable();
            $table->string('reason', 500)->nullable();
            $table->decimal('overdue_amount_at_override', 12, 2)->default(0);
            $table->string('status', 24)->default('active');
            $table->unsignedBigInteger('revoked_by')->nullable();
            $table->timestamp('revoked_at')->nullable();
            $table->timestamps();

            $table->index(['store_id', 'customer_id', 'status']);
        });

        Schema::create('credit_notification_logs', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('store_id')->index();
            $table->unsignedBigInteger('customer_id')->index();
            $table->unsignedBigInteger('invoice_id')->nullable();
            $table->string('stage', 48);
            $table->string('channel', 24);
            $table->string('recipient_type', 16)->default('staff');
            $table->string('recipient_ref', 191)->nullable();
            $table->string('status', 32)->default('sent');
            $table->timestamp('sent_at')->nullable();
            $table->timestamp('deferred_until')->nullable();
            $table->string('dedup_key', 191);
            $table->json('payload')->nullable();
            $table->timestamps();

            $table->unique(['store_id', 'dedup_key']);
        });

        Schema::table('parties', function (Blueprint $table) {
            $table->unsignedInteger('credit_days')->nullable()->after('credit_limit');
            $table->unsignedInteger('grace_days')->nullable()->after('credit_days');
            $table->boolean('never_block')->default(false)->after('grace_days');
            $table->boolean('credit_hold')->default(false)->after('never_block');
            $table->string('credit_hold_reason', 500)->nullable()->after('credit_hold');
            $table->timestamp('credit_hold_at')->nullable()->after('credit_hold_reason');
            $table->unsignedBigInteger('credit_hold_by')->nullable()->after('credit_hold_at');
            $table->string('credit_status', 32)->default('ok')->after('credit_hold_by');
            $table->timestamp('credit_status_updated_at')->nullable()->after('credit_status');
            $table->boolean('reminder_consent')->default(false)->after('credit_status_updated_at');
            $table->timestamp('reminder_consent_at')->nullable()->after('reminder_consent');
            $table->unsignedBigInteger('reminder_consent_by')->nullable()->after('reminder_consent_at');
            $table->string('reminder_consent_channel', 20)->nullable()->after('reminder_consent_by');

            $table->index(['store_id', 'type', 'credit_status'], 'parties_store_type_credit_status_idx');
        });

        Schema::table('invoices', function (Blueprint $table) {
            $table->unsignedInteger('credit_days_applied')->nullable()->after('due_date');
            $table->index(['store_id', 'customer_id', 'status', 'due_date'], 'invoices_store_cust_status_due_idx');
        });

        Schema::table('notifications', function (Blueprint $table) {
            $table->timestamp('acknowledged_at')->nullable()->after('is_read');
            $table->unsignedBigInteger('acknowledged_by')->nullable()->after('acknowledged_at');
            $table->timestamp('escalated_at')->nullable()->after('acknowledged_by');
            $table->string('recipient_role', 32)->nullable()->after('escalated_at');
        });
    }

    public function down(): void
    {
        Schema::table('notifications', function (Blueprint $table) {
            $table->dropColumn(['acknowledged_at', 'acknowledged_by', 'escalated_at', 'recipient_role']);
        });
        Schema::table('invoices', function (Blueprint $table) {
            $table->dropIndex('invoices_store_cust_status_due_idx');
            $table->dropColumn('credit_days_applied');
        });
        Schema::table('parties', function (Blueprint $table) {
            $table->dropIndex('parties_store_type_credit_status_idx');
            $table->dropColumn([
                'credit_days', 'grace_days', 'never_block', 'credit_hold', 'credit_hold_reason',
                'credit_hold_at', 'credit_hold_by', 'credit_status', 'credit_status_updated_at',
                'reminder_consent', 'reminder_consent_at', 'reminder_consent_by', 'reminder_consent_channel',
            ]);
        });
        Schema::dropIfExists('credit_notification_logs');
        Schema::dropIfExists('credit_overrides');
        Schema::dropIfExists('credit_control_setting_versions');
        Schema::dropIfExists('credit_control_settings');
        Schema::dropIfExists('organization_credit_settings');
    }
};
