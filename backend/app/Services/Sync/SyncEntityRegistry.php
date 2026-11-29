<?php

namespace App\Services\Sync;

use App\Models\MasterLookup;
use App\Models\Party;
use App\Models\PriceList;
use App\Models\PriceListItem;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Salesperson;
use Illuminate\Database\Eloquent\Model;

/**
 * The one list of what the change feed carries. A type missing here is a master
 * a till can never learn about; a type here without a version is a feed that
 * cannot page honestly.
 */
final class SyncEntityRegistry
{
    private const TYPES = [
        'product' => Product::class,
        'product_batch' => ProductBatch::class,
        'party' => Party::class,
        'salesperson' => Salesperson::class,
        'lookup' => MasterLookup::class,
        'price_list' => PriceList::class,
        'price_list_item' => PriceListItem::class,
    ];

    /** @return array<string, class-string<Model>> */
    public static function all(): array
    {
        return self::TYPES;
    }

    public static function modelClass(string $type): ?string
    {
        return self::TYPES[$type] ?? null;
    }

    public static function typeFor(string $modelClass): ?string
    {
        $modelClass = ltrim($modelClass, '\\');

        foreach (self::TYPES as $type => $candidate) {
            if ($candidate === $modelClass) {
                return $type;
            }
        }

        return null;
    }

    public static function typeForModel(Model $model): ?string
    {
        return self::typeFor($model::class);
    }
}