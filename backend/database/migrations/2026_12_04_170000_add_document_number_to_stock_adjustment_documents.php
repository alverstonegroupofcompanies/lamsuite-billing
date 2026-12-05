<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * DOC-001 — an adjustment that posts stock is a document in the store's book,
 * so it carries the server number from the stock_adjustment series. The till's
 * document_id stays what it always was: the idempotency id, not a number.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('stock_adjustment_documents', function (Blueprint $table) {
            if (!Schema::hasColumn('stock_adjustment_documents', 'document_number')) {
                $table->string('document_number', 32)->nullable()->after('document_id');
                $table->index(['store_id', 'document_number'], 'sadj_docs_store_number_idx');
            }
        });
    }

    public function down(): void
    {
        Schema::table('stock_adjustment_documents', function (Blueprint $table) {
            if (Schema::hasColumn('stock_adjustment_documents', 'document_number')) {
                $table->dropIndex('sadj_docs_store_number_idx');
                $table->dropColumn('document_number');
            }
        });
    }
};
