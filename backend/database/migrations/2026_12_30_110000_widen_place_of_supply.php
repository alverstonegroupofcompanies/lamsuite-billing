<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// The till and panel send a place of supply as a label such as "29-Karnataka", which
// overflowed these columns on MySQL and stopped the bill from saving.
return new class extends Migration
{
    public function up(): void
    {
        // SQLite ignores the width, and changing a column there rebuilds the table
        // and drops its store-scope triggers.
        if (DB::connection()->getDriverName() === 'sqlite') {
            return;
        }

        foreach (['invoices', 'invoice_charges', 'purchases', 'purchase_charges', 'customer_debit_notes'] as $name) {
            if (Schema::hasColumn($name, 'place_of_supply')) {
                Schema::table($name, function (Blueprint $table) {
                    $table->string('place_of_supply', 60)->nullable()->change();
                });
            }
        }
    }

    public function down(): void
    {
        // Non-destructive down; longer labels would not fit the old width.
    }
};
