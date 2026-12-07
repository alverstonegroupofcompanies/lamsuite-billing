<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

class MigrationRoundTripTest extends TestCase
{
    use RefreshDatabase;

    public function test_sync_removal_migration_is_reversible(): void
    {
        $this->assertTrue(Schema::hasTable('master_merge_aliases'));
        $this->assertFalse(Schema::hasTable('change_log'));
        $this->assertFalse(Schema::hasTable('sync_events'));
        $this->assertFalse(Schema::hasColumn('users', 'offline_hash'));
        $this->assertFalse(Schema::hasColumn('counters', 'grace_hours'));
        $this->assertFalse(Schema::hasColumn('device_sessions', 'unsynced_items_count'));

        $migration = require database_path('migrations/2026_12_07_000001_drop_sync_feed_and_offline_columns.php');
        $migration->down();

        $this->assertTrue(Schema::hasTable('sync_entity_aliases'));
        $this->assertTrue(Schema::hasTable('change_log'));
        $this->assertTrue(Schema::hasTable('sync_events'));
        $this->assertTrue(Schema::hasColumn('users', 'offline_hash'));

        $migration->up();

        $this->assertTrue(Schema::hasTable('master_merge_aliases'));
        $this->assertFalse(Schema::hasTable('change_log'));
        $this->assertFalse(Schema::hasTable('sync_events'));
    }
}
