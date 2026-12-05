<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * T4.1 / T6.7: a held bill is recalled across counters by default; a counter
 * that holds one privately keeps it. The scope is decided when it is held.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('held_bills', function (Blueprint $table) {
            $table->string('recall_scope', 16)->default('store')->after('status');
        });
    }

    public function down(): void
    {
        Schema::table('held_bills', function (Blueprint $table) {
            $table->dropColumn('recall_scope');
        });
    }
};
