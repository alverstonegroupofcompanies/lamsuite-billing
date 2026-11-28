<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * EXP-02 on the sale side: an income ledger billed on an invoice (courier collected, packing,
 * other income) keeps its own row so the printed bill, GSTR-1's SAC line and a return can all
 * find it, and each goods line keeps the paisa share that charge was attributed to. Neither
 * row touches stock — a charge is money, never a shelf movement.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('invoice_charges', function (Blueprint $table) {
            $table->id();
            $table->foreignId('store_id')->constrained('stores')->cascadeOnDelete();
            $table->foreignId('invoice_id')->constrained('invoices')->cascadeOnDelete();
            $table->string('external_id', 64);
            $table->unsignedInteger('seq')->default(1);

            // Denormalised head identity: a posted charge survives the deletion of its ledger.
            $table->string('head_code', 40);
            $table->string('head_name', 100);
            $table->text('note')->nullable();

            $table->string('spread_method', 20)->default('value');
            $table->string('spread_basis_used', 20)->default('value');
            $table->boolean('include_in_assessable')->default(false);
            $table->string('place_of_supply', 10)->nullable();
            $table->string('sac_code', 20)->nullable();

            // Signed: a negative income line is a discount the customer was given.
            $table->decimal('amount', 12, 2);
            $table->decimal('gst_percent', 5, 2)->default(0);
            $table->decimal('taxable_amount', 12, 2)->default(0);
            $table->decimal('cgst_amount', 12, 2)->default(0);
            $table->decimal('sgst_amount', 12, 2)->default(0);
            $table->decimal('igst_amount', 12, 2)->default(0);
            $table->decimal('cess_amount', 12, 2)->default(0);
            $table->decimal('total_amount', 12, 2)->default(0);

            // The share of this charge attributed to the goods lines (0 for assessable money,
            // which already sits inside each line's taxable value).
            $table->decimal('allocated_amount', 12, 2)->default(0);
            $table->decimal('reversed_amount', 12, 2)->default(0);
            $table->string('source', 20)->default('manual');
            $table->foreignId('created_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamps();

            $table->unique(['store_id', 'external_id']);
            $table->index('invoice_id');
            $table->index(['store_id', 'head_code']);
        });

        Schema::create('invoice_charge_allocations', function (Blueprint $table) {
            $table->id();
            $table->foreignId('store_id')->constrained('stores')->cascadeOnDelete();
            $table->foreignId('invoice_charge_id')->constrained('invoice_charges')->cascadeOnDelete();
            $table->foreignId('invoice_item_id')->constrained('invoice_items')->cascadeOnDelete();
            $table->decimal('basis_amount', 14, 4)->default(0);
            $table->decimal('basis_share', 9, 6)->default(0);
            $table->decimal('allocated_amount', 12, 2)->default(0);
            $table->boolean('is_remainder_paisa')->default(false);
            $table->timestamps();

            $table->unique(['invoice_charge_id', 'invoice_item_id'], 'invoice_charge_alloc_charge_line_unique');
            $table->index(['store_id', 'invoice_item_id']);
        });

        if (DB::connection()->getDriverName() === 'sqlite') {
            $this->createSqliteStoreGuards();
        } else {
            Schema::table('invoices', fn (Blueprint $t) => $t->unique(['id', 'store_id'], 'invoices_id_store_unique_for_charges'));
            Schema::table('invoice_charges', fn (Blueprint $t) => $t->unique(['id', 'store_id'], 'invoice_charges_id_store_unique'));

            Schema::table('invoice_charges', function (Blueprint $table) {
                $table->foreign(['invoice_id', 'store_id'], 'expc_charge_store_match')
                    ->references(['id', 'store_id'])->on('invoices');
            });
            Schema::table('invoice_charge_allocations', function (Blueprint $table) {
                $table->foreign(['invoice_charge_id', 'store_id'], 'expc_allocation_store_match')
                    ->references(['id', 'store_id'])->on('invoice_charges');
            });
        }
    }

    private function createSqliteStoreGuards(): void
    {
        $guards = [
            [
                'name' => 'expc_invoice_charges_insert_guard',
                'event' => 'INSERT',
                'table' => 'invoice_charges',
                'when' => '(SELECT i.store_id FROM invoices i WHERE i.id = NEW.invoice_id) IS NOT NEW.store_id',
            ],
            [
                'name' => 'expc_invoice_charges_update_guard',
                'event' => 'UPDATE OF store_id, invoice_id',
                'table' => 'invoice_charges',
                'when' => '(SELECT i.store_id FROM invoices i WHERE i.id = NEW.invoice_id) IS NOT NEW.store_id',
            ],
            [
                'name' => 'expc_charge_allocations_insert_guard',
                'event' => 'INSERT',
                'table' => 'invoice_charge_allocations',
                'when' => '(SELECT c.store_id FROM invoice_charges c WHERE c.id = NEW.invoice_charge_id) IS NOT NEW.store_id
                        OR (SELECT i.store_id FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id WHERE it.id = NEW.invoice_item_id) IS NOT NEW.store_id',
            ],
            [
                'name' => 'expc_charge_allocations_update_guard',
                'event' => 'UPDATE OF store_id, invoice_charge_id, invoice_item_id',
                'table' => 'invoice_charge_allocations',
                'when' => '(SELECT c.store_id FROM invoice_charges c WHERE c.id = NEW.invoice_charge_id) IS NOT NEW.store_id
                        OR (SELECT i.store_id FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id WHERE it.id = NEW.invoice_item_id) IS NOT NEW.store_id',
            ],
        ];

        foreach ($guards as $guard) {
            DB::statement("DROP TRIGGER IF EXISTS {$guard['name']}");
            DB::statement(<<<SQL
                CREATE TRIGGER {$guard['name']}
                BEFORE {$guard['event']} ON {$guard['table']}
                FOR EACH ROW
                WHEN {$guard['when']}
                BEGIN
                    SELECT RAISE(ABORT, 'EXP-02: a charge or allocation cannot cross the store of its invoice');
                END;
            SQL);
        }
    }

    public function down(): void
    {
        if (DB::connection()->getDriverName() === 'sqlite') {
            foreach ([
                'expc_invoice_charges_insert_guard',
                'expc_invoice_charges_update_guard',
                'expc_charge_allocations_insert_guard',
                'expc_charge_allocations_update_guard',
            ] as $name) {
                DB::statement("DROP TRIGGER IF EXISTS {$name}");
            }
        } else {
            Schema::table('invoice_charge_allocations', fn (Blueprint $t) => $t->dropForeign('expc_allocation_store_match'));
            Schema::table('invoice_charges', fn (Blueprint $t) => $t->dropForeign('expc_charge_store_match'));
            Schema::table('invoice_charges', fn (Blueprint $t) => $t->dropUnique('invoice_charges_id_store_unique'));
            Schema::table('invoices', fn (Blueprint $t) => $t->dropUnique('invoices_id_store_unique_for_charges'));
        }

        Schema::dropIfExists('invoice_charge_allocations');
        Schema::dropIfExists('invoice_charges');
    }
};