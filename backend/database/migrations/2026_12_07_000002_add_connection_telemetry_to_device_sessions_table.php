<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('device_sessions')) {
            return;
        }

        Schema::table('device_sessions', function (Blueprint $table) {
            if (! Schema::hasColumn('device_sessions', 'latency_ms')) {
                $table->unsignedInteger('latency_ms')->nullable()->after('app_version');
            }
            if (! Schema::hasColumn('device_sessions', 'last_error_code')) {
                $table->string('last_error_code', 64)->nullable()->after('latency_ms');
            }
            if (! Schema::hasColumn('device_sessions', 'last_error_at')) {
                $table->timestamp('last_error_at')->nullable()->after('last_error_code');
            }
        });
    }

    public function down(): void
    {
        if (! Schema::hasTable('device_sessions')) {
            return;
        }

        Schema::table('device_sessions', function (Blueprint $table) {
            foreach (['latency_ms', 'last_error_code', 'last_error_at'] as $column) {
                if (Schema::hasColumn('device_sessions', $column)) {
                    $table->dropColumn($column);
                }
            }
        });
    }
};
