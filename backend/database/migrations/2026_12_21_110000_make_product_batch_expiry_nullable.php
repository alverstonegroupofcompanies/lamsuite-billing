<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// A purchase line may now be posted without an expiry date, so the batch it
// creates must be able to hold "no expiry" instead of an invented date.
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('product_batches', function (Blueprint $table) {
            $table->date('expiry_date')->nullable()->change();
        });

        // SQLite rebuilds the table for change(), which drops the store-scope
        // guard triggers; put them back (MySQL keeps its foreign key).
        if (DB::connection()->getDriverName() === 'sqlite') {
            foreach ([
                ['pss_product_batches_insert_guard', 'INSERT'],
                ['pss_product_batches_update_guard', 'UPDATE OF store_id, product_id'],
            ] as [$name, $event]) {
                DB::statement("DROP TRIGGER IF EXISTS {$name}");
                DB::statement(<<<SQL
                    CREATE TRIGGER {$name}
                    BEFORE {$event} ON product_batches
                    FOR EACH ROW
                    WHEN (
                        SELECT p.store_id FROM products p WHERE p.id = NEW.product_id
                    ) IS NOT NEW.store_id
                    BEGIN
                        SELECT RAISE(ABORT, 'P-STORE-SCOPE: product belongs to a different store than the owning row');
                    END;
                SQL);
            }
        }
    }

    public function down(): void
    {
        // Non-destructive down; rows without an expiry would not fit the old column.
    }
};
