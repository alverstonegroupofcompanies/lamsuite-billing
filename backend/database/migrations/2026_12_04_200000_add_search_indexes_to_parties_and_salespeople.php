<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * ONL-006 — prefix search must walk an index with the store filter already
 * applied, not scan the table. Products already carry (store_id, name) and
 * (store_id, barcode); parties and salespeople gain the same shape.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('parties', function (Blueprint $table) {
            $table->index(['store_id', 'type', 'name'], 'parties_store_type_name_index');
            $table->index(['store_id', 'type', 'phone'], 'parties_store_type_phone_index');
        });

        Schema::table('salespeople', function (Blueprint $table) {
            $table->index(['store_id', 'name'], 'salespeople_store_name_index');
            $table->index(['store_id', 'code'], 'salespeople_store_code_index');
        });
    }

    public function down(): void
    {
        Schema::table('parties', function (Blueprint $table) {
            $table->dropIndex('parties_store_type_name_index');
            $table->dropIndex('parties_store_type_phone_index');
        });

        Schema::table('salespeople', function (Blueprint $table) {
            $table->dropIndex('salespeople_store_name_index');
            $table->dropIndex('salespeople_store_code_index');
        });
    }
};
