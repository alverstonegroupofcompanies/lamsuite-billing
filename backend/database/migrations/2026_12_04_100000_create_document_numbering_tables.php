<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * DOC-001 / DOC-002 / DOC-014: numbering is owned by the store, allocated in
 * the transaction that commits the document, and every issued number is kept
 * in a registry that can prove there are no duplicates and no unexplained gaps.
 *
 * `counter_sequences` is deliberately left untouched: it freezes for the
 * migration (T7.3) and is only dropped after a canary store has switched.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('document_sequences')) {
            Schema::create('document_sequences', function (Blueprint $table) {
                $table->id();
                $table->foreignId('store_id')->constrained('stores')->cascadeOnDelete();
                $table->string('doc_type', 32);
                $table->string('financial_year', 9);
                // Already rendered for the year, e.g. INV/2026-27/. Changing year
                // is a settings change, never string arithmetic at allocation time.
                $table->string('prefix', 24);
                $table->unsignedTinyInteger('padding')->default(4);
                $table->boolean('pad_zeros')->default(true);
                $table->unsignedInteger('start_number')->default(1);
                $table->unsignedInteger('next_number');
                $table->timestamp('locked_at')->nullable();
                $table->unsignedInteger('version')->default(0);
                $table->timestamps();

                $table->unique(['store_id', 'doc_type', 'financial_year'], 'uq_document_seq');
            });
        }

        if (!Schema::hasTable('document_numbers')) {
            Schema::create('document_numbers', function (Blueprint $table) {
                $table->id();
                $table->foreignId('store_id')->constrained('stores')->cascadeOnDelete();
                $table->string('doc_type', 32);
                $table->string('financial_year', 9);
                $table->unsignedInteger('serial');
                $table->string('number', 32);
                $table->string('document_table', 48);
                $table->unsignedBigInteger('document_id');
                $table->date('document_date');
                $table->timestamp('issued_at');
                $table->string('status', 16)->default('issued');
                $table->boolean('legacy')->default(false);
                $table->string('void_reason', 255)->nullable();
                $table->foreignId('actor_id')->nullable()->constrained('users')->nullOnDelete();
                $table->timestamps();

                $table->unique(['store_id', 'doc_type', 'financial_year', 'number'], 'uq_document_number');
                $table->unique(['store_id', 'doc_type', 'financial_year', 'serial'], 'uq_document_serial');
                $table->index(['document_table', 'document_id'], 'k_document_number_doc');
                $table->index(['store_id', 'doc_type', 'issued_at'], 'k_document_number_scan');
            });
        }

        if (!Schema::hasTable('document_sequence_changes')) {
            Schema::create('document_sequence_changes', function (Blueprint $table) {
                $table->id();
                $table->foreignId('store_id')->constrained('stores')->cascadeOnDelete();
                $table->string('doc_type', 32);
                $table->string('financial_year', 9);
                $table->json('changed_fields');
                $table->string('reason', 255);
                $table->foreignId('actor_id')->nullable()->constrained('users')->nullOnDelete();
                $table->timestamp('created_at')->useCurrent();
            });
        }

        if (!Schema::hasTable('document_drafts')) {
            Schema::create('document_drafts', function (Blueprint $table) {
                // ONL-003: a temporary id the till may choose, so a restart asks
                // for the same draft it was autosaving before the crash.
                $table->string('id', 64)->primary();
                $table->foreignId('store_id')->constrained('stores')->cascadeOnDelete();
                $table->foreignId('counter_id')->nullable()->constrained('counters')->nullOnDelete();
                $table->string('kind', 32)->default('sales_invoice');
                $table->json('payload');
                $table->integer('items_count')->default(0);
                $table->decimal('grand_total', 14, 2)->default(0);
                $table->string('customer_name')->nullable();
                $table->string('salesperson_name')->nullable();
                $table->unsignedInteger('version')->default(1);
                $table->string('status', 16)->default('open');
                $table->timestamp('expires_at')->nullable();
                $table->timestamps();

                $table->index(['store_id', 'counter_id', 'status', 'updated_at'], 'k_draft_owner');
                $table->index('expires_at');
            });
        }

        if (!Schema::hasTable('counter_connection_events')) {
            Schema::create('counter_connection_events', function (Blueprint $table) {
                $table->id();
                $table->foreignId('store_id')->constrained('stores')->cascadeOnDelete();
                $table->foreignId('counter_id')->constrained('counters')->cascadeOnDelete();
                $table->string('kind', 24);
                $table->json('detail')->nullable();
                $table->timestamp('occurred_at');
                $table->timestamp('created_at')->useCurrent();

                $table->index(['store_id', 'counter_id', 'occurred_at'], 'k_counter_event_scan');
            });
        }

        Schema::table('sync_idempotency_keys', function (Blueprint $table) {
            if (!Schema::hasColumn('sync_idempotency_keys', 'outcome')) {
                $table->string('outcome', 16)->nullable();
            }
            if (!Schema::hasColumn('sync_idempotency_keys', 'document_table')) {
                $table->string('document_table', 48)->nullable();
            }
            if (!Schema::hasColumn('sync_idempotency_keys', 'document_id')) {
                $table->unsignedBigInteger('document_id')->nullable();
            }
            if (!Schema::hasColumn('sync_idempotency_keys', 'document_number')) {
                $table->string('document_number', 32)->nullable();
            }
            if (!Schema::hasColumn('sync_idempotency_keys', 'processing_started_at')) {
                $table->timestamp('processing_started_at')->nullable();
            }
        });
    }

    public function down(): void
    {
        Schema::table('sync_idempotency_keys', function (Blueprint $table) {
            foreach (['outcome', 'document_table', 'document_id', 'document_number', 'processing_started_at'] as $column) {
                if (Schema::hasColumn('sync_idempotency_keys', $column)) {
                    $table->dropColumn($column);
                }
            }
        });

        Schema::dropIfExists('counter_connection_events');
        Schema::dropIfExists('document_drafts');
        Schema::dropIfExists('document_sequence_changes');
        Schema::dropIfExists('document_numbers');
        Schema::dropIfExists('document_sequences');
    }
};
