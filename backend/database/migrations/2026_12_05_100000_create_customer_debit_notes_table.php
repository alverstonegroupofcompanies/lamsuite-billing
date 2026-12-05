<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * ONL-001 — the B2B customer debit note register lives on the server. The
 * header columns answer list filters; the verdicts, allocations and audit trail
 * ride in `payload` because they are the note's own working record.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('customer_debit_notes', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('store_id')->index();
            $table->string('external_id', 100)->nullable();
            $table->string('debit_note_number', 50);
            $table->date('debit_note_date');
            $table->date('received_date')->nullable();
            $table->unsignedBigInteger('customer_id')->nullable();
            $table->string('customer_name', 190);
            $table->string('customer_gstin', 20)->nullable();
            $table->string('customer_phone', 30)->nullable();
            $table->string('place_of_supply', 30)->nullable();
            $table->decimal('customer_dn_amount', 15, 2)->default(0);
            $table->decimal('our_calculated_amount', 15, 2)->default(0);
            $table->decimal('variance', 15, 2)->default(0);
            $table->string('credit_note_option', 2)->default('B');
            $table->string('status', 30)->default('received');
            $table->json('payload')->nullable();
            $table->unsignedBigInteger('created_by')->nullable();
            $table->timestamps();

            $table->unique(['store_id', 'external_id']);
            $table->index(['store_id', 'customer_id']);
            $table->index(['store_id', 'status']);
            $table->index(['store_id', 'debit_note_number']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('customer_debit_notes');
    }
};
