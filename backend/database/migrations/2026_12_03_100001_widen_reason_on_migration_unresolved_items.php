<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // A barcode-clash notice quotes the full product name and both barcodes and easily
        // passes 255 characters; MySQL strict mode aborted the whole run (SQLSTATE 22001)
        // rather than filing the item on the review list.
        Schema::table('migration_unresolved_items', function (Blueprint $table) {
            $table->text('reason')->change();
        });
    }

    public function down(): void
    {
        // Not narrowed back: notices written since may exceed 255 characters.
    }
};
