<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('purchase_items')) {
            Schema::table('purchase_items', function (Blueprint $table) {
                if (!Schema::hasColumn('purchase_items', 'unit_name')) {
                    $table->string('unit_name', 50)->nullable()->after('units_per_pack');
                }
                if (!Schema::hasColumn('purchase_items', 'sub_unit_name')) {
                    $table->string('sub_unit_name', 50)->nullable()->after('unit_name');
                }
            });
        }

        if (Schema::hasTable('invoice_items')) {
            Schema::table('invoice_items', function (Blueprint $table) {
                if (!Schema::hasColumn('invoice_items', 'unit_name')) {
                    $table->string('unit_name', 50)->nullable()->after('units_per_pack');
                }
                if (!Schema::hasColumn('invoice_items', 'sub_unit_name')) {
                    $table->string('sub_unit_name', 50)->nullable()->after('unit_name');
                }
            });
        }

        if (Schema::hasTable('product_batches')) {
            Schema::table('product_batches', function (Blueprint $table) {
                if (!Schema::hasColumn('product_batches', 'scheme_rule')) {
                    $table->string('scheme_rule', 50)->nullable()->after('units_per_pack');
                }
                if (!Schema::hasColumn('product_batches', 'mrp_includes_tax')) {
                    $table->boolean('mrp_includes_tax')->default(true)->after('scheme_rule');
                }
                if (!Schema::hasColumn('product_batches', 'manufacturer_id')) {
                    $table->string('manufacturer_id', 64)->nullable()->after('mrp_includes_tax');
                }
                if (!Schema::hasColumn('product_batches', 'manufacturer_name')) {
                    $table->string('manufacturer_name', 150)->nullable()->after('manufacturer_id');
                }
                if (!Schema::hasColumn('product_batches', 'status')) {
                    $table->string('status', 20)->default('active')->index()->after('manufacturer_name');
                }
                if (!Schema::hasColumn('product_batches', 'status_reason')) {
                    $table->string('status_reason', 255)->nullable()->after('status');
                }
                if (!Schema::hasColumn('product_batches', 'purchase_id')) {
                    $table->unsignedBigInteger('purchase_id')->nullable()->index()->after('status_reason');
                }
                if (!Schema::hasColumn('product_batches', 'supplier_id')) {
                    $table->unsignedBigInteger('supplier_id')->nullable()->after('purchase_id');
                }
                if (!Schema::hasColumn('product_batches', 'supplier_name')) {
                    $table->string('supplier_name', 150)->nullable()->after('supplier_id');
                }
                if (!Schema::hasColumn('product_batches', 'supplier_invoice_no')) {
                    $table->string('supplier_invoice_no', 100)->nullable()->after('supplier_name');
                }
                if (!Schema::hasColumn('product_batches', 'purchase_entry_no')) {
                    $table->string('purchase_entry_no', 100)->nullable()->after('supplier_invoice_no');
                }
                if (!Schema::hasColumn('product_batches', 'purchase_date')) {
                    $table->date('purchase_date')->nullable()->after('purchase_entry_no');
                }
                if (!Schema::hasColumn('product_batches', 'barcode')) {
                    $table->string('barcode', 100)->nullable()->index()->after('purchase_date');
                }
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('product_batches')) {
            Schema::table('product_batches', function (Blueprint $table) {
                $cols = array_filter([
                    'scheme_rule', 'mrp_includes_tax', 'manufacturer_id', 'manufacturer_name',
                    'status', 'status_reason', 'purchase_id', 'supplier_id', 'supplier_name',
                    'supplier_invoice_no', 'purchase_entry_no', 'purchase_date', 'barcode',
                ], fn ($c) => Schema::hasColumn('product_batches', $c));
                if ($cols) {
                    $table->dropColumn($cols);
                }
            });
        }

        if (Schema::hasTable('invoice_items')) {
            Schema::table('invoice_items', function (Blueprint $table) {
                $cols = array_filter(['unit_name', 'sub_unit_name'], fn ($c) => Schema::hasColumn('invoice_items', $c));
                if ($cols) $table->dropColumn($cols);
            });
        }

        if (Schema::hasTable('purchase_items')) {
            Schema::table('purchase_items', function (Blueprint $table) {
                $cols = array_filter(['unit_name', 'sub_unit_name'], fn ($c) => Schema::hasColumn('purchase_items', $c));
                if ($cols) $table->dropColumn($cols);
            });
        }
    }
};
