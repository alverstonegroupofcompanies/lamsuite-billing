<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * A cash bill names the payment that settled it, and a bill received against a purchase
 * order names the order, so cancelling or revising the bill can undo both.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('purchases', function (Blueprint $table) {
            $table->string('payment_type', 10)->nullable();
            $table->unsignedBigInteger('source_order_id')->nullable()->index();
        });

        Schema::table('supplier_payments', function (Blueprint $table) {
            $table->unsignedBigInteger('settles_purchase_id')->nullable()->index();
        });
    }

    public function down(): void
    {
        Schema::table('supplier_payments', function (Blueprint $table) {
            $table->dropIndex(['settles_purchase_id']);
            $table->dropColumn('settles_purchase_id');
        });
        Schema::table('purchases', function (Blueprint $table) {
            $table->dropIndex(['source_order_id']);
            $table->dropColumn(['payment_type', 'source_order_id']);
        });
    }
};
