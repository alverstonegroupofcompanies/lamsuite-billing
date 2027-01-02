<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// A product's own choice of billing unit. Empty follows the store's
// "Bill in loose units only" setting.
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('products', 'loose_only')) {
            Schema::table('products', function (Blueprint $table) {
                $table->boolean('loose_only')->nullable()->after('allow_loose_sale');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasColumn('products', 'loose_only')) {
            Schema::table('products', function (Blueprint $table) {
                $table->dropColumn('loose_only');
            });
        }
    }
};
