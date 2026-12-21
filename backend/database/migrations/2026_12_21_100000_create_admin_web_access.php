<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('activation_keys', 'purpose')) {
            Schema::table('activation_keys', function (Blueprint $table) {
                $table->string('purpose', 20)->default('counter');
            });
        }

        if (!Schema::hasTable('admin_web_sessions')) {
            Schema::create('admin_web_sessions', function (Blueprint $table) {
                $table->id();
                $table->foreignId('store_id')->constrained('stores')->cascadeOnDelete();
                $table->foreignId('activation_key_id')->nullable()->constrained('activation_keys')->nullOnDelete();
                $table->string('token_hash', 64)->unique();
                $table->string('device_uuid', 100);
                $table->string('device_name', 100)->nullable();
                $table->string('ip_address', 45)->nullable();
                $table->timestamp('expires_at');
                $table->timestamp('last_used_at')->nullable();
                $table->timestamp('revoked_at')->nullable();
                $table->unsignedBigInteger('created_by')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('admin_web_sessions');

        if (Schema::hasColumn('activation_keys', 'purpose')) {
            Schema::table('activation_keys', function (Blueprint $table) {
                $table->dropColumn('purpose');
            });
        }
    }
};
