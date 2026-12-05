<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * DOC-001 — a receipt and an outgoing payment are documents in the store's
 * book, so each carries the server number of its own series.
 */
return new class extends Migration
{
    public function up(): void
    {
        foreach (['customer_payments', 'supplier_payments'] as $table) {
            if (!Schema::hasTable($table) || Schema::hasColumn($table, 'document_number')) {
                continue;
            }

            Schema::table($table, function (Blueprint $blueprint) use ($table) {
                $blueprint->string('document_number', 32)->nullable()->after('store_id');
                $blueprint->index(['store_id', 'document_number'], $table . '_store_number_idx');
            });
        }
    }

    public function down(): void
    {
        foreach (['customer_payments', 'supplier_payments'] as $table) {
            if (!Schema::hasTable($table) || !Schema::hasColumn($table, 'document_number')) {
                continue;
            }

            Schema::table($table, function (Blueprint $blueprint) use ($table) {
                $blueprint->dropIndex($table . '_store_number_idx');
                $blueprint->dropColumn('document_number');
            });
        }
    }
};
