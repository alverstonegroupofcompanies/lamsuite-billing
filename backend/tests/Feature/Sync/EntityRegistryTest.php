<?php

namespace Tests\Feature\Sync;

use App\Services\Sync\SyncEntityRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * SYNC-101 (constitution R1): every entity the change feed can carry has a
 * server-maintained version and an updated time, and the registry is the single
 * list of what the feed knows about.
 */
class EntityRegistryTest extends TestCase
{
    use RefreshDatabase;

    public function test_every_registered_type_resolves_to_a_versioned_table(): void
    {
        $types = SyncEntityRegistry::all();

        $this->assertNotEmpty($types, 'The sync registry must not be empty.');

        foreach ($types as $type => $class) {
            $this->assertTrue(class_exists($class), "Registry type {$type} points at a missing class.");

            $model = new $class();
            $table = $model->getTable();

            $this->assertTrue(Schema::hasTable($table), "Registry type {$type} points at a missing table {$table}.");
            $this->assertTrue(
                Schema::hasColumn($table, 'version'),
                "Synced table {$table} ({$type}) has no version column."
            );
            $this->assertTrue(
                Schema::hasColumn($table, 'updated_at'),
                "Synced table {$table} ({$type}) has no updated_at column."
            );

            $this->assertSame($type, SyncEntityRegistry::typeFor($class));
        }
    }

    public function test_the_master_catalogue_is_registered(): void
    {
        $registered = SyncEntityRegistry::all();

        foreach (['product', 'product_batch', 'party', 'salesperson', 'lookup', 'price_list', 'price_list_item'] as $type) {
            $this->assertArrayHasKey($type, $registered, "The change feed does not know the {$type} master.");
        }
    }

    public function test_unknown_types_are_refused_instead_of_guessed(): void
    {
        $this->assertNull(SyncEntityRegistry::typeFor('App\\Models\\DoesNotExist'));
        $this->assertNull(SyncEntityRegistry::modelClass('not_a_synced_type'));
    }
}