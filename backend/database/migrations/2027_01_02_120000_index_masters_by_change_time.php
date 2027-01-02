<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/** The till asks "what changed since X" often; these keep that off a table scan. */
return new class extends Migration
{
    private const TABLES = ['products', 'product_batches', 'parties'];

    public function up(): void
    {
        foreach (self::TABLES as $name) {
            if (Schema::hasIndex($name, "{$name}_store_changed_index")) {
                continue;
            }
            Schema::table($name, function (Blueprint $table) use ($name) {
                $table->index(['store_id', 'updated_at'], "{$name}_store_changed_index");
            });
        }
    }

    public function down(): void
    {
        foreach (self::TABLES as $name) {
            Schema::table($name, function (Blueprint $table) use ($name) {
                $table->dropIndex("{$name}_store_changed_index");
            });
        }
    }
};
