<?php

namespace App\Services\Sync;

/**
 * T7.4 — the switch is refused while the store still owes work.
 *
 * An offline item or an unanswered write can still become a document after the
 * server takes the series, which is exactly the double-numbering the migration must
 * prevent. The outstanding rows travel with the exception so the operator sees what
 * to resolve.
 */
class OfflineWorkOutstanding extends \RuntimeException
{
    /** @param list<array<string, mixed>> $items */
    public function __construct(public readonly int $storeId, public readonly array $items)
    {
        parent::__construct(sprintf(
            'Store %d has %d outstanding offline item(s): %s',
            $storeId,
            count($items),
            implode('; ', array_slice(array_map(
                fn (array $item) => $item['kind'] . ' ' . ($item['counter'] ?? $item['store_id']) . ' (' . $item['pending'] . ')',
                $items,
            ), 0, 5)),
        ));
    }
}
