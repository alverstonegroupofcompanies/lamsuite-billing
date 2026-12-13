<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * IST-020: a return request is answered by a normal return booked on the
 * receiving side. `target_return_id` names it (a purchase for the buyer, an
 * invoice/credit note for the seller — which one follows from who acts).
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('inter_store_documents', 'target_return_id')) {
            Schema::table('inter_store_documents', function (Blueprint $table) {
                $table->unsignedBigInteger('target_return_id')->nullable()->after('target_purchase_id');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasColumn('inter_store_documents', 'target_return_id')) {
            Schema::table('inter_store_documents', function (Blueprint $table) {
                $table->dropColumn('target_return_id');
            });
        }
    }
};
