<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * SYNC-106 / SYNC-108: an online write carries a key, and the server replays the
 * verdict it already gave instead of filing the document twice. Payments also
 * get their own key so a retry that reaches ingest again (a new request key,
 * the same payment) still settles once.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('sync_idempotency_keys', function (Blueprint $table) {
            $table->id();
            $table->foreignId('store_id')->constrained('stores')->cascadeOnDelete();
            $table->string('idempotency_key', 191);
            $table->string('entity_type', 40)->nullable();
            $table->string('entity_id', 100)->nullable();
            $table->string('request_hash', 64);
            $table->json('response')->nullable();
            $table->string('status', 20)->default('processing');
            $table->timestamp('expires_at')->nullable();
            $table->timestamps();

            $table->unique(['store_id', 'idempotency_key']);
        });

        Schema::table('customer_payments', function (Blueprint $table) {
            $table->string('idempotency_key', 191)->nullable()->after('created_by');
            $table->unique(['store_id', 'idempotency_key']);
        });
    }

    public function down(): void
    {
        Schema::table('customer_payments', function (Blueprint $table) {
            $table->dropUnique(['store_id', 'idempotency_key']);
            $table->dropColumn('idempotency_key');
        });

        Schema::dropIfExists('sync_idempotency_keys');
    }
};