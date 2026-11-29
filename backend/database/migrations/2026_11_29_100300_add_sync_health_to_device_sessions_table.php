<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * SYNC-112 / T6.6: the admin panel's per-counter sync health. The heartbeat is
 * the only moment the store hears from a counter, so the counter's own sync
 * readings ride it and are stored beside the session.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('device_sessions', function (Blueprint $table) {
            if (!Schema::hasColumn('device_sessions', 'sync_pull_seq')) {
                $table->unsignedBigInteger('sync_pull_seq')->nullable();
            }
            if (!Schema::hasColumn('device_sessions', 'sync_pull_age_seconds')) {
                $table->unsignedInteger('sync_pull_age_seconds')->nullable();
            }
            if (!Schema::hasColumn('device_sessions', 'sync_push_age_seconds')) {
                $table->unsignedInteger('sync_push_age_seconds')->nullable();
            }
            if (!Schema::hasColumn('device_sessions', 'sync_pending')) {
                $table->unsignedInteger('sync_pending')->nullable();
            }
            if (!Schema::hasColumn('device_sessions', 'sync_failures')) {
                $table->unsignedInteger('sync_failures')->nullable();
            }
            if (!Schema::hasColumn('device_sessions', 'sync_conflicts')) {
                $table->unsignedInteger('sync_conflicts')->nullable();
            }
            if (!Schema::hasColumn('device_sessions', 'sync_reported_at')) {
                $table->timestamp('sync_reported_at')->nullable();
            }
        });
    }

    public function down(): void
    {
        Schema::table('device_sessions', function (Blueprint $table) {
            $columns = [
                'sync_pull_seq',
                'sync_pull_age_seconds',
                'sync_push_age_seconds',
                'sync_pending',
                'sync_failures',
                'sync_conflicts',
                'sync_reported_at',
            ];
            foreach ($columns as $column) {
                if (Schema::hasColumn('device_sessions', $column)) {
                    $table->dropColumn($column);
                }
            }
        });
    }
};