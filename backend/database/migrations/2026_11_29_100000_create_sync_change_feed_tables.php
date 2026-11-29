<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * SYNC-101: the server change feed. One strictly increasing sequence per store,
 * append-only, with tombstones and an epoch for "the sequence restarted" (a
 * restore from backup), so a till can ask for changes instead of re-reading the
 * catalogue.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('store_sync_states', function (Blueprint $table) {
            $table->foreignId('store_id')->primary()->constrained('stores')->cascadeOnDelete();
            $table->unsignedBigInteger('last_seq')->default(0);
            $table->unsignedInteger('epoch')->default(1);
            $table->unsignedBigInteger('compacted_through_seq')->default(0);
            $table->timestamps();
        });

        Schema::create('change_log', function (Blueprint $table) {
            $table->id();
            $table->foreignId('store_id')->constrained('stores')->cascadeOnDelete();
            $table->unsignedBigInteger('seq');
            $table->string('entity_type', 40);
            $table->string('entity_id', 100);
            $table->string('op', 20);
            $table->unsignedInteger('version')->nullable();
            $table->json('changed_fields')->nullable();
            $table->json('payload')->nullable();
            $table->timestamp('occurred_at', 3)->useCurrent();
            $table->string('actor_type', 20)->nullable();
            $table->string('actor_id', 100)->nullable();
            $table->unsignedInteger('sync_epoch')->default(1);
            $table->timestamp('created_at')->nullable()->useCurrent();

            $table->unique(['store_id', 'seq']);
            $table->index(['store_id', 'entity_type', 'seq']);
            $table->index(['store_id', 'entity_id']);
        });

        Schema::create('sync_epochs', function (Blueprint $table) {
            $table->id();
            $table->foreignId('store_id')->constrained('stores')->cascadeOnDelete();
            $table->unsignedInteger('epoch');
            $table->string('reason', 100);
            $table->string('created_by', 100)->nullable();
            $table->timestamps();

            $table->unique(['store_id', 'epoch']);
        });

        Schema::create('sync_entity_aliases', function (Blueprint $table) {
            $table->id();
            $table->foreignId('store_id')->constrained('stores')->cascadeOnDelete();
            $table->string('entity_type', 40);
            $table->string('from_id', 100);
            $table->string('to_id', 100);
            $table->string('reason', 255)->nullable();
            $table->timestamps();

            $table->unique(['store_id', 'entity_type', 'from_id']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('sync_entity_aliases');
        Schema::dropIfExists('sync_epochs');
        Schema::dropIfExists('change_log');
        Schema::dropIfExists('store_sync_states');
    }
};