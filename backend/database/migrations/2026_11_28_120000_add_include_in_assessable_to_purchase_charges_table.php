<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Tally-style ledgers: an "include in assessable value" charge joins each goods line's taxable
 * value and the goods are taxed at their own rate. Whether that rule priced this bill is a fact
 * about the bill, not something to re-derive from today's ledger config — switching the ledger
 * later must never restate a bill that has already been printed (PUR-016).
 *
 * Existing rows are backfilled from the rule in force when they were written: no pre-CR ledger
 * carried the switch, so none of them was assessable.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('purchase_charges', 'include_in_assessable')) {
            Schema::table('purchase_charges', function (Blueprint $table) {
                $table->boolean('include_in_assessable')->default(false)->after('in_payable');
            });

            DB::table('purchase_charges')->update(['include_in_assessable' => false]);
        }
    }

    public function down(): void
    {
        // Non-destructive down; SQLite rebuilds are avoided once data exists.
    }
};