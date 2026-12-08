<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('counter_tokens', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('store_id')->index();
            $table->unsignedBigInteger('counter_id')->index();
            $table->unsignedBigInteger('device_id')->nullable()->index();
            $table->string('token_hash', 64)->unique();
            $table->timestamp('expires_at')->nullable()->index();
            $table->timestamp('last_used_at')->nullable();
            $table->timestamp('revoked_at')->nullable()->index();
            $table->string('revoked_reason')->nullable();
            $table->unsignedBigInteger('created_by')->nullable();
            $table->timestamps();
        });

        if (!Schema::hasColumn('stores', 'default_counter_token_expiry_days')) {
            Schema::table('stores', function (Blueprint $table) {
                $table->unsignedInteger('default_counter_token_expiry_days')->nullable();
            });
        }

        // Backfill any already-claimed counters so existing sessions continue seamlessly.
        $counters = DB::table('counters')
            ->whereNotNull('device_token_hash')
            ->where('device_token_hash', '!=', '')
            ->get(['id', 'store_id', 'current_device_id', 'device_token_hash', 'status', 'revoke_reason', 'last_seen_at']);

        $now = now();
        foreach ($counters as $c) {
            $exists = DB::table('counter_tokens')->where('token_hash', $c->device_token_hash)->exists();
            if ($exists) {
                continue;
            }
            DB::table('counter_tokens')->insert([
                'store_id' => $c->store_id,
                'counter_id' => $c->id,
                'device_id' => $c->current_device_id,
                'token_hash' => $c->device_token_hash,
                'expires_at' => null,
                'last_used_at' => $c->last_seen_at,
                'revoked_at' => $c->status === 'revoked' ? $now : null,
                'revoked_reason' => $c->status === 'revoked' ? ($c->revoke_reason ?? 'Revoked') : null,
                'created_at' => $now,
                'updated_at' => $now,
            ]);
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('counter_tokens');
        if (Schema::hasColumn('stores', 'default_counter_token_expiry_days')) {
            Schema::table('stores', function (Blueprint $table) {
                $table->dropColumn('default_counter_token_expiry_days');
            });
        }
    }
};
