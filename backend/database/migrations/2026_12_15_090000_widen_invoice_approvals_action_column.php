<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * `action` was created as a 16-character column for the old invoice-edit
 * approvals. Counter approvals store the action key ("pos.price_override" is
 * 18 characters), so MySQL refused the insert with "data too long" and
 * POST /approvals/grant answered 500. SQLite ignores column lengths, which is
 * why the tests never saw it.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasColumn('invoice_approvals', 'action')) {
            Schema::table('invoice_approvals', function (Blueprint $table) {
                $table->string('action', 64)->change();
            });
        }
    }

    public function down(): void
    {
        // Widening is not undone: shortening would truncate or refuse rows
        // that already hold the longer action keys.
    }
};
