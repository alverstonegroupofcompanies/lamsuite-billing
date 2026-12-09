<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('product_batches', 'units_per_pack')) {
            Schema::table('product_batches', function (Blueprint $table) {
                $table->unsignedInteger('units_per_pack')->nullable()->after('selling_rate');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasColumn('product_batches', 'units_per_pack')) {
            Schema::table('product_batches', function (Blueprint $table) {
                $table->dropColumn('units_per_pack');
            });
        }
    }
};
