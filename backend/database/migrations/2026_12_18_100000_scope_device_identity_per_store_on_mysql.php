<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * CNT-008 — the 2026_11_20_100001 migration made device identity per store on
 * SQLite only. MySQL kept `device_uuid` globally unique, so a claim from a
 * machine already known to another store or counter failed with a 500.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (DB::getDriverName() === 'sqlite') {
            return;
        }

        foreach (['devices', 'counters'] as $table) {
            Schema::table($table, function (Blueprint $blueprint) use ($table) {
                // MySQL unique keys allow any number of NULL device_uuid rows.
                if (!Schema::hasIndex($table, "idx_{$table}_store_device_uuid")) {
                    $blueprint->unique(['store_id', 'device_uuid'], "idx_{$table}_store_device_uuid");
                }

                // Lookups by device_uuid alone still need an index.
                if (!Schema::hasIndex($table, "{$table}_device_uuid_index")) {
                    $blueprint->index('device_uuid');
                }

                if (Schema::hasIndex($table, "{$table}_device_uuid_unique")) {
                    $blueprint->dropUnique("{$table}_device_uuid_unique");
                }
            });
        }
    }

    public function down(): void
    {
        // Left in place: rows sharing a device across stores cannot go back
        // under a global unique key.
    }
};
