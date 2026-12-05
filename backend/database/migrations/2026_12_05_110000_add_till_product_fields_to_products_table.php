<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * T3.1 — the product fields the counter sells with move to the server.
 *
 * `unit_name` / `sub_unit_name` decide how a pack is split at the counter,
 * `precision` how many decimals it may be split into, `loose_*` the rate a
 * broken strip sells at, and `strength` is what prints on the bill. The till's
 * own master had them; the server's `products` table did not, so a product saved
 * from the counter kept the values on the device and lost them on the way up —
 * invisible while the till read its own copy, fatal once the server answers.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('products', function (Blueprint $table) {
            $table->string('unit_name', 120)->nullable()->after('unit_id');
            $table->string('sub_unit_name', 120)->nullable()->after('unit_name');
            $table->unsignedTinyInteger('precision')->nullable()->after('sub_unit_name');
            $table->decimal('loose_mrp', 10, 2)->nullable()->after('allow_loose_sale');
            $table->decimal('loose_selling_rate', 10, 2)->nullable()->after('loose_mrp');
            $table->string('strength', 60)->nullable()->after('generic_name');
            $table->json('secondary_barcodes')->nullable()->after('barcode');
        });
    }

    public function down(): void
    {
        Schema::table('products', function (Blueprint $table) {
            $table->dropColumn([
                'unit_name', 'sub_unit_name', 'precision',
                'loose_mrp', 'loose_selling_rate', 'strength', 'secondary_barcodes',
            ]);
        });
    }
};
