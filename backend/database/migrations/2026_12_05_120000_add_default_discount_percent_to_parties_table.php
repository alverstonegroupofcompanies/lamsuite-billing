<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * T3.1 / ONL-013 — the customer fields the till bills with belong to the server.
 *
 * The till applied a standing discount on quick-add, printed it as "% Off" and kept
 * a doctor's clinic or a patient's age on its own party row, so none of it could be
 * set in the panel or seen from a second counter. Once the server owns the party
 * list the numbers have to live there: a column for the one that changes the money
 * on a bill, and a `meta` bag for the directory details that no screen computes on.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('parties', function (Blueprint $table) {
            if (!Schema::hasColumn('parties', 'default_discount_percent')) {
                $table->decimal('default_discount_percent', 5, 2)->default(0);
            }
            if (!Schema::hasColumn('parties', 'meta')) {
                $table->json('meta')->nullable();
            }
        });
    }

    public function down(): void
    {
        // Non-destructive down; SQLite rebuilds are avoided once data exists.
    }
};
