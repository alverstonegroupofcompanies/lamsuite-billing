<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * TALLY-01 on the server: a series may print a suffix after its serial
 * (INV-0001/A), as the till's Document Sequences screen has always previewed.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('document_sequences') && !Schema::hasColumn('document_sequences', 'suffix')) {
            Schema::table('document_sequences', function (Blueprint $table) {
                $table->string('suffix', 12)->default('')->after('pad_zeros');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('document_sequences') && Schema::hasColumn('document_sequences', 'suffix')) {
            Schema::table('document_sequences', function (Blueprint $table) {
                $table->dropColumn('suffix');
            });
        }
    }
};
