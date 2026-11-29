<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * SYN-002: an owner's request that one counter re-fetch one entity type (or the
 * whole cache). The command waits here until the counter's next heartbeat picks
 * it up, and the counter's acks write start/finish back onto the same row.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('counter_sync_commands', function (Blueprint $table) {
            $table->id();
            $table->foreignId('store_id')->constrained('stores')->cascadeOnDelete();
            $table->foreignId('counter_id')->constrained('counters')->cascadeOnDelete();
            // Null type = full cache reload; a value names exactly one feed type.
            $table->string('entity_type', 40)->nullable();
            $table->string('status', 20)->default('pending');
            $table->unsignedBigInteger('requested_by')->nullable();
            $table->timestamp('requested_at')->nullable();
            $table->timestamp('started_at')->nullable();
            $table->timestamp('finished_at')->nullable();
            $table->string('outcome', 255)->nullable();
            $table->timestamps();

            $table->index(['counter_id', 'status']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('counter_sync_commands');
    }
};