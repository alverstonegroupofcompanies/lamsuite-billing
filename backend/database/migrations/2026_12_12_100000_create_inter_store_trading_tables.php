<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * IST-001/006/013 (CR 2026-12-12): linked trading pairs and the documents that
 * carry a seller's invoice into the buyer's purchase book. Mappings reuse
 * transfer_product_mappings; the snapshot freezes the seller's lines at send.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('store_trading_links', function (Blueprint $table) {
            $table->id();
            $table->foreignId('seller_store_id')->constrained('stores')->cascadeOnDelete();
            $table->foreignId('buyer_store_id')->constrained('stores')->cascadeOnDelete();
            $table->foreignId('seller_party_id')->nullable()->constrained('parties')->nullOnDelete();
            $table->foreignId('buyer_party_id')->nullable()->constrained('parties')->nullOnDelete();
            $table->boolean('enabled')->default(true);
            $table->boolean('auto_accept')->default(false);
            $table->string('buyer_rate_rule', 20)->default('seller_rate');
            $table->unsignedInteger('mismatch_tolerance_paise')->default(0);
            $table->boolean('notify_on_send')->default(true);
            $table->boolean('notify_on_post')->default(true);
            $table->boolean('notify_on_return')->default(true);
            $table->string('status', 20)->default('active');
            $table->timestamp('unlinked_at')->nullable();
            $table->foreignId('created_by')->nullable()->constrained('users')->nullOnDelete();
            $table->unsignedInteger('version')->default(1);
            $table->timestamps();

            $table->unique(['seller_store_id', 'buyer_store_id'], 'stl_pair_unique');
        });

        Schema::create('inter_store_documents', function (Blueprint $table) {
            $table->id();
            $table->foreignId('link_id')->constrained('store_trading_links')->cascadeOnDelete();
            $table->string('kind', 20)->default('invoice');
            $table->foreignId('source_invoice_id')->nullable()->constrained('invoices')->nullOnDelete();
            $table->foreignId('source_purchase_id')->nullable()->constrained('purchases')->nullOnDelete();
            $table->foreignId('target_purchase_id')->nullable()->unique()->constrained('purchases')->nullOnDelete();
            $table->foreignId('original_document_id')->nullable()->constrained('inter_store_documents')->nullOnDelete();
            $table->string('status', 30)->default('sent');
            $table->string('seller_invoice_number', 50)->nullable();
            $table->date('seller_invoice_date')->nullable();
            $table->decimal('seller_subtotal', 14, 2)->nullable();
            $table->decimal('seller_tax_total', 14, 2)->nullable();
            $table->decimal('seller_grand_total', 14, 2)->nullable();
            $table->string('buyer_purchase_number', 50)->nullable();
            $table->decimal('buyer_grand_total', 14, 2)->nullable();
            $table->integer('mismatch_paise')->nullable();
            $table->string('mismatch_reason', 500)->nullable();
            $table->string('reject_reason', 500)->nullable();
            $table->string('cancel_reason', 500)->nullable();
            $table->string('idempotency_key', 100)->nullable();
            $table->foreignId('sent_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamp('sent_at')->nullable();
            $table->timestamp('received_at')->nullable();
            $table->foreignId('decided_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamp('decided_at')->nullable();
            $table->foreignId('posted_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamp('posted_at')->nullable();
            $table->foreignId('cancelled_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamp('cancelled_at')->nullable();
            $table->foreignId('created_by')->nullable()->constrained('users')->nullOnDelete();
            $table->unsignedInteger('version')->default(1);
            $table->timestamps();

            // IST-013: one invoice converts once; one buyer return converts once.
            $table->unique(['source_invoice_id', 'kind'], 'isd_source_invoice_kind_unique');
            $table->unique(['source_purchase_id', 'kind'], 'isd_source_purchase_kind_unique');
            $table->index(['link_id', 'status']);
        });

        Schema::create('inter_store_document_lines', function (Blueprint $table) {
            $table->id();
            $table->foreignId('document_id')->constrained('inter_store_documents')->cascadeOnDelete();
            $table->foreignId('source_invoice_item_id')->nullable()->constrained('invoice_items')->nullOnDelete();
            // Snapshot ids survive the seller deleting a product; the line keeps its facts.
            $table->unsignedBigInteger('seller_product_id')->nullable();
            $table->string('seller_product_name');
            $table->string('seller_barcode', 100)->nullable();
            $table->string('seller_hsn', 20)->nullable();
            $table->string('batch_no', 100)->nullable();
            $table->date('expiry_date')->nullable();
            $table->date('mfg_date')->nullable();
            $table->decimal('mrp', 12, 2)->nullable();
            $table->decimal('qty', 12, 3)->default(0);
            $table->decimal('free_qty', 12, 3)->default(0);
            $table->decimal('loose_qty', 12, 3)->default(0);
            $table->decimal('free_loose_qty', 12, 3)->default(0);
            $table->unsignedInteger('units_per_pack')->default(1);
            $table->string('unit_name', 50)->nullable();
            $table->string('sub_unit_name', 50)->nullable();
            $table->decimal('unit_price', 12, 2)->default(0);
            $table->decimal('discount_percent', 5, 2)->default(0);
            $table->decimal('discount_amount', 12, 2)->default(0);
            $table->decimal('gst_percent', 5, 2)->default(0);
            $table->decimal('cess_percent', 5, 2)->default(0);
            $table->decimal('taxable_amount', 14, 2)->default(0);
            $table->decimal('tax_amount', 14, 2)->default(0);
            $table->decimal('total_amount', 14, 2)->default(0);
            $table->foreignId('buyer_product_id')->nullable()->constrained('products')->nullOnDelete();
            $table->string('mapping_source', 20)->nullable();
            $table->decimal('accepted_qty', 12, 3)->nullable();
            $table->decimal('rejected_qty', 12, 3)->nullable();
            $table->string('reject_reason', 500)->nullable();
            $table->string('conversion_note', 300)->nullable();
            $table->timestamps();

            $table->index(['document_id']);
            $table->index(['seller_product_id']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('inter_store_document_lines');
        Schema::dropIfExists('inter_store_documents');
        Schema::dropIfExists('store_trading_links');
    }
};