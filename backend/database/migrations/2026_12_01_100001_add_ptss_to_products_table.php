<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('products', function (Blueprint $table) {
            if (!Schema::hasColumn('products', 'ptss')) {
                $table->decimal('ptss', 10, 2)->default(0);
            }
        });
    }

    public function down(): void
    {
        // Non-destructive down; SQLite rebuilds are avoided once data exists.
    }
};
