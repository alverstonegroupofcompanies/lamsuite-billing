<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * An order's received quantity is now counted from the bills that name it. What had
 * arrived before bills named their order is kept here, so it still counts.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('purchase_items', 'received_before')) {
            Schema::table('purchase_items', function (Blueprint $table) {
                $table->decimal('received_before', 10, 2)->default(0);
            });
        }

        DB::table('purchase_items')
            ->where('received_qty', '>', 0)
            ->whereIn('purchase_id', DB::table('purchases')
                ->whereIn('module_key', ['purchase_order', 'order'])
                ->select('id'))
            ->update(['received_before' => DB::raw('received_qty')]);
    }

    public function down(): void
    {
        Schema::table('purchase_items', function (Blueprint $table) {
            $table->dropColumn('received_before');
        });
    }
};
