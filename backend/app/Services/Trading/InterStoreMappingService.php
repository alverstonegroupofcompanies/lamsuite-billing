<?php

namespace App\Services\Trading;

use App\Models\InterStoreDocumentLine;
use App\Models\Product;
use App\Models\StoreTradingLink;
use App\Models\TransferProductMapping;
use App\Models\User;
use App\Services\Catalog\StoreCatalogCopyService;
use App\Support\Catalog\ProductIdentity;
use Illuminate\Validation\ValidationException;

/**
 * IST-008: which article in the buyer's catalog is the seller's line?
 *
 * The pair's saved mappings are the same rows the stock-transfer flow keeps
 * (transfer_product_mappings), so a choice made in either screen serves both.
 * Order: saved mapping, then barcode, then HSN + name. A machine match that
 * names two different articles never wins; a person's choice always does.
 */
class InterStoreMappingService
{
    public function __construct(private readonly StoreCatalogCopyService $catalogCopy)
    {
    }

    /**
     * Read-only twin of resolveLine for a seller product: what the buyer store
     * would match it to today. Remembers nothing, changes nothing.
     */
    public function suggest(StoreTradingLink $link, Product $seller): ?Product
    {
        $mapping = TransferProductMapping::where('from_store_id', $link->seller_store_id)
            ->where('to_store_id', $link->buyer_store_id)
            ->where('source_product_id', $seller->id)
            ->first();
        if ($mapping) {
            // @store-scope-ok: dest_product_id is a remembered buyer-store choice
            $mapped = Product::where('store_id', $link->buyer_store_id)->find($mapping->dest_product_id);
            if ($mapped && ($mapping->matched_by === 'manual' || ProductIdentity::conflicts($seller, $mapped) === [])) {
                return $mapped;
            }
        }

        $barcode = trim((string) $seller->barcode);
        if ($barcode !== '') {
            $byBarcode = Product::where('store_id', $link->buyer_store_id)->where('barcode', $barcode)->first();
            if ($byBarcode && ProductIdentity::conflicts($seller, $byBarcode) === []) {
                return $byBarcode;
            }
        }

        $hsn = trim((string) $seller->hsn_sac_code);
        $name = mb_strtolower(trim((string) $seller->name));
        if ($hsn !== '' && $name !== '') {
            return Product::where('store_id', $link->buyer_store_id)
                ->where('hsn_sac_code', $hsn)
                ->get()
                ->first(fn (Product $p) => mb_strtolower(trim((string) $p->name)) === $name);
        }

        return null;
    }

    /**
     * A line nobody could match: add the seller's article to the buyer's
     * catalog as a new product and map the line (and the pair) to it.
     */
    public function createAndMap(StoreTradingLink $link, InterStoreDocumentLine $line, ?User $user = null): ?Product
    {
        $seller = Product::where('store_id', $link->seller_store_id)->find($line->seller_product_id);
        if (!$seller) {
            return null;
        }

        // A barcode already taken in the buyer store belongs to another article
        // (otherwise resolveLine would have matched it): the copy goes in without it.
        $barcodeTaken = trim((string) $seller->barcode) !== ''
            && Product::where('store_id', $link->buyer_store_id)->where('barcode', $seller->barcode)->exists();

        $created = $this->catalogCopy->createCopy($seller, (int) $link->buyer_store_id, $user?->id, !$barcodeTaken);

        $this->remember($link, (int) $line->seller_product_id, $created->id, 'auto_create', $user);
        $this->apply($line, $created, 'auto_create');

        return $created;
    }

    /** Resolve one snapshot line against the buyer's catalog, remembering machine matches. */
    public function resolveLine(StoreTradingLink $link, InterStoreDocumentLine $line, ?User $user = null): ?Product
    {
        $seller = Product::where('store_id', $link->seller_store_id)->find($line->seller_product_id);

        $mapping = TransferProductMapping::where('from_store_id', $link->seller_store_id)
            ->where('to_store_id', $link->buyer_store_id)
            ->where('source_product_id', $line->seller_product_id)
            ->first();
        if ($mapping) {
            // @store-scope-ok: dest_product_id is a remembered buyer-store choice
            $mapped = Product::where('store_id', $link->buyer_store_id)->find($mapping->dest_product_id);
            if ($mapped && $mapping->matched_by !== 'manual' && $seller
                && ProductIdentity::conflicts($seller, $mapped) !== []) {
                $mapping->delete();
                $mapped = null;
            }
            if ($mapped) {
                $this->apply($line, $mapped, $mapping->matched_by === 'manual' ? 'manual' : 'saved');

                return $mapped;
            }
        }

        $barcode = trim((string) ($line->seller_barcode ?: $seller?->barcode));
        if ($barcode !== '') {
            $byBarcode = Product::where('store_id', $link->buyer_store_id)->where('barcode', $barcode)->first();
            if ($byBarcode && (!$seller || ProductIdentity::conflicts($seller, $byBarcode) === [])) {
                $this->remember($link, (int) $line->seller_product_id, $byBarcode->id, 'barcode', $user);
                $this->apply($line, $byBarcode, 'barcode');

                return $byBarcode;
            }
        }

        $hsn = trim((string) ($line->seller_hsn ?: $seller?->hsn_sac_code));
        $name = mb_strtolower(trim((string) ($line->seller_product_name ?: $seller?->name)));
        if ($hsn !== '' && $name !== '') {
            $byHsn = Product::where('store_id', $link->buyer_store_id)
                ->where('hsn_sac_code', $hsn)
                ->get()
                ->first(fn (Product $p) => mb_strtolower(trim((string) $p->name)) === $name);
            if ($byHsn) {
                $this->remember($link, (int) $line->seller_product_id, $byHsn->id, 'hsn_name', $user);
                $this->apply($line, $byHsn, 'hsn_name');

                return $byHsn;
            }
        }

        return null;
    }

    /** IST-008: a person maps the line to a product of the buyer's own store. */
    public function mapLine(
        StoreTradingLink $link,
        InterStoreDocumentLine $line,
        int $buyerProductId,
        ?User $user = null,
        ?string $conversionNote = null
    ): Product {
        // @store-scope-ok: the buyer's explicit choice, validated against the buyer store
        $product = Product::where('store_id', $link->buyer_store_id)->find($buyerProductId);
        if (!$product) {
            throw ValidationException::withMessages([
                'buyer_product_id' => ['Pick a product from the receiving store\'s catalog.'],
            ]);
        }

        $line->update([
            'buyer_product_id' => $product->id,
            'mapping_source' => 'manual',
            'conversion_note' => $conversionNote !== null && trim($conversionNote) !== ''
                ? mb_substr(trim($conversionNote), 0, 300)
                : $line->conversion_note,
        ]);

        $this->remember($link, (int) $line->seller_product_id, $product->id, 'manual', $user);

        return $product;
    }

    private function apply(InterStoreDocumentLine $line, Product $product, string $matchedBy): void
    {
        $line->update([
            'buyer_product_id' => $product->id,
            'mapping_source' => $matchedBy,
        ]);
    }

    private function remember(StoreTradingLink $link, int $sourceProductId, int $destProductId, string $matchedBy, ?User $user): void
    {
        if ($sourceProductId <= 0) {
            return;
        }

        $key = [
            'from_store_id' => (int) $link->seller_store_id,
            'to_store_id' => (int) $link->buyer_store_id,
            'source_product_id' => $sourceProductId,
        ];
        $existing = TransferProductMapping::where($key)->first();

        if (!$existing) {
            TransferProductMapping::create($key + [
                'dest_product_id' => $destProductId,
                'matched_by' => $matchedBy,
                'created_by' => $user?->id,
            ]);

            return;
        }

        // Same rule as the transfer flow: a person's choice replaces anything;
        // a machine match never overrides a person's choice.
        if ($matchedBy === 'manual' || $existing->matched_by !== 'manual') {
            $existing->update([
                'dest_product_id' => $destProductId,
                'matched_by' => $matchedBy,
                'created_by' => $user?->id ?? $existing->created_by,
            ]);
        }
    }
}