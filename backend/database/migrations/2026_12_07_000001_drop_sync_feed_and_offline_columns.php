<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('master_merge_aliases')) {
            Schema::create('master_merge_aliases', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('store_id');
                $table->string('entity_type', 40);
                $table->string('from_id', 64);
                $table->string('to_id', 64);
                $table->string('reason', 255)->nullable();
                $table->timestamps();
                $table->unique(['store_id', 'entity_type', 'from_id'], 'master_merge_aliases_unique');
            });
        }

        if (Schema::hasTable('sync_entity_aliases')) {
            $rows = DB::table('sync_entity_aliases')->get();
            foreach ($rows as $row) {
                DB::table('master_merge_aliases')->updateOrInsert(
                    [
                        'store_id' => $row->store_id,
                        'entity_type' => $row->entity_type,
                        'from_id' => $row->from_id,
                    ],
                    [
                        'to_id' => $row->to_id,
                        'reason' => $row->reason ?? null,
                        'created_at' => $row->created_at ?? now(),
                        'updated_at' => $row->updated_at ?? now(),
                    ]
                );
            }
        }

        foreach ([
            'change_log',
            'store_sync_states',
            'sync_epochs',
            'sync_entity_aliases',
            'counter_sync_commands',
            'sync_events',
        ] as $table) {
            Schema::dropIfExists($table);
        }

        $dropColumns = function (string $table, array $columns): void {
            if (!Schema::hasTable($table)) {
                return;
            }
            $existing = array_values(array_filter($columns, fn (string $c) => Schema::hasColumn($table, $c)));
            if ($existing !== []) {
                Schema::table($table, function (Blueprint $t) use ($existing) {
                    $t->dropColumn($existing);
                });
            }
        };

        $dropColumns('device_sessions', [
            'unsynced_items_count',
            'sync_pull_seq',
            'sync_pull_age_seconds',
            'sync_push_age_seconds',
            'sync_pending',
            'sync_failures',
            'sync_conflicts',
            'sync_reported_at',
        ]);

        $dropColumns('counters', [
            'last_sync_at',
            'last_synced_watermark',
            'grace_hours',
            'grace_until',
            'offline_since',
            'offline_periods',
        ]);

        $dropColumns('users', ['offline_hash']);

        if (Schema::hasTable('company_settings')) {
            DB::table('company_settings')->whereIn('key', [
                'offline_permissions',
                'grace_hours',
                'offline_payment_policy',
                'offline_bill_policy_exception',
                'offline_verification',
                'offline_till',
                'offline_sync',
                'sync_retention_days',
                'sync_deep_check',
                'allowed_offline_actions',
                'local_retention_days',
            ])->delete();
        }
    }

    public function down(): void
    {
        if (!Schema::hasTable('sync_entity_aliases')) {
            Schema::create('sync_entity_aliases', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('store_id');
                $table->string('entity_type', 40);
                $table->string('from_id', 64);
                $table->string('to_id', 64);
                $table->string('reason', 255)->nullable();
                $table->timestamps();
                $table->unique(['store_id', 'entity_type', 'from_id']);
            });
        }

        if (Schema::hasTable('master_merge_aliases')) {
            $rows = DB::table('master_merge_aliases')->get();
            foreach ($rows as $row) {
                DB::table('sync_entity_aliases')->updateOrInsert(
                    [
                        'store_id' => $row->store_id,
                        'entity_type' => $row->entity_type,
                        'from_id' => $row->from_id,
                    ],
                    [
                        'to_id' => $row->to_id,
                        'reason' => $row->reason ?? null,
                        'created_at' => $row->created_at ?? now(),
                        'updated_at' => $row->updated_at ?? now(),
                    ]
                );
            }
        }

        Schema::dropIfExists('master_merge_aliases');

        if (!Schema::hasTable('change_log')) {
            Schema::create('change_log', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('store_id');
                $table->unsignedBigInteger('seq');
                $table->string('entity_type', 40);
                $table->string('entity_id', 64);
                $table->string('op', 20);
                $table->json('payload')->nullable();
                $table->timestamps();
            });
        }
        if (!Schema::hasTable('store_sync_states')) {
            Schema::create('store_sync_states', function (Blueprint $table) {
                $table->unsignedBigInteger('store_id')->primary();
                $table->unsignedBigInteger('last_seq')->default(0);
                $table->unsignedBigInteger('compacted_through_seq')->default(0);
                $table->timestamps();
            });
        }
        if (!Schema::hasTable('sync_epochs')) {
            Schema::create('sync_epochs', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('store_id');
                $table->string('reason', 64)->nullable();
                $table->timestamps();
            });
        }
        if (!Schema::hasTable('counter_sync_commands')) {
            Schema::create('counter_sync_commands', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('store_id');
                $table->unsignedBigInteger('counter_id');
                $table->string('entity_type', 40);
                $table->string('status', 20)->default('pending');
                $table->string('outcome', 64)->nullable();
                $table->timestamp('requested_at')->nullable();
                $table->timestamp('started_at')->nullable();
                $table->timestamp('finished_at')->nullable();
                $table->timestamps();
            });
        }
        if (!Schema::hasTable('sync_events')) {
            Schema::create('sync_events', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('store_id')->nullable();
                $table->string('entity_type', 60);
                $table->string('entity_id', 64);
                $table->string('action', 40);
                $table->json('client_data')->nullable();
                $table->json('server_data')->nullable();
                $table->string('status', 30)->default('resolved');
                $table->timestamps();
            });
        }

        if (Schema::hasTable('users') && !Schema::hasColumn('users', 'offline_hash')) {
            Schema::table('users', function (Blueprint $table) {
                $table->string('offline_hash')->nullable();
            });
        }
    }
};
