<?php

namespace App\Services\Trading;

use App\Models\AuditLog;
use App\Models\InterStoreDocument;
use App\Models\Party;
use App\Models\Store;
use App\Models\StoreTradingLink;
use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * IST-001/002: the owner's ordered trading pair. Linking creates the counterparty
 * on each side (buyer as the seller's customer, seller as the buyer's supplier)
 * with the other store's GSTIN, address and state, so both books bill a normal
 * B2B party. Unlink is refused while any document still owes a decision.
 */
class StoreTradingLinkService
{
    public function link(int $sellerStoreId, int $buyerStoreId, array $settings, ?User $user): StoreTradingLink
    {
        if ($sellerStoreId === $buyerStoreId) {
            throw ValidationException::withMessages([
                'buyer_store_id' => 'A store cannot trade with itself.',
            ]);
        }

        $seller = Store::find($sellerStoreId);
        $buyer = Store::find($buyerStoreId);
        if (!$seller || !$buyer) {
            throw ValidationException::withMessages(['store' => 'Both stores must exist.']);
        }
        if (!$seller->is_active || !$buyer->is_active) {
            throw ValidationException::withMessages(['store' => 'Both stores must be active to link.']);
        }

        $existing = StoreTradingLink::where('seller_store_id', $sellerStoreId)
            ->where('buyer_store_id', $buyerStoreId)
            ->first();
        if ($existing && $existing->isActive()) {
            throw ValidationException::withMessages([
                'pair' => 'These stores are already linked in this direction.',
            ]);
        }

        return DB::transaction(function () use ($seller, $buyer, $settings, $user, $existing) {
            $sellerParty = $this->ensureParty($seller, $buyer, 'customer');
            $buyerParty = $this->ensureParty($buyer, $seller, 'supplier');

            $attributes = $this->settingsAttributes($settings) + [
                'seller_store_id' => $seller->id,
                'buyer_store_id' => $buyer->id,
                'seller_party_id' => $sellerParty->id,
                'buyer_party_id' => $buyerParty->id,
                'status' => 'active',
                'unlinked_at' => null,
                'created_by' => $user?->id,
            ];

            if ($existing) {
                $existing->update($attributes + ['version' => $existing->version + 1]);
                $link = $existing;
            } else {
                $link = StoreTradingLink::create($attributes);
            }

            AuditLog::log(
                $existing ? 'trading_link_reactivated' : 'trading_link_created',
                'StoreTradingLink',
                (string) $link->id,
                null,
                [
                    'seller_store_id' => $seller->id,
                    'buyer_store_id' => $buyer->id,
                    'seller_party_id' => $sellerParty->id,
                    'buyer_party_id' => $buyerParty->id,
                ],
                $seller->id,
                $user?->id
            );

            return $link->load(['sellerStore', 'buyerStore', 'sellerParty', 'buyerParty']);
        });
    }

    public function update(StoreTradingLink $link, array $settings, ?User $user): StoreTradingLink
    {
        $before = $link->only(array_keys($this->settingsAttributes($settings)));

        return DB::transaction(function () use ($link, $settings, $user, $before) {
            $link->update($this->settingsAttributes($settings) + ['version' => $link->version + 1]);

            // The counterparty carries the other store's identity; a changed
            // GSTIN or address must not leave a stale bill header behind.
            $this->ensureParty($link->sellerStore, $link->buyerStore, 'customer', $link->seller_party_id);
            $this->ensureParty($link->buyerStore, $link->sellerStore, 'supplier', $link->buyer_party_id);

            AuditLog::log(
                'trading_link_settings_updated',
                'StoreTradingLink',
                (string) $link->id,
                $before,
                $link->only(array_keys($before)),
                (int) $link->seller_store_id,
                $user?->id
            );

            return $link->load(['sellerStore', 'buyerStore', 'sellerParty', 'buyerParty']);
        });
    }

    public function unlink(StoreTradingLink $link, ?User $user): StoreTradingLink
    {
        $pending = $link->documents()->whereIn('status', InterStoreDocument::PENDING_STATUSES)->count();
        if ($pending > 0) {
            throw ValidationException::withMessages([
                'link' => "This link has {$pending} document(s) still pending. Post, reject or cancel them before unlinking.",
            ]);
        }

        return DB::transaction(function () use ($link, $user) {
            $link->update([
                'status' => 'unlinked',
                'enabled' => false,
                'unlinked_at' => now(),
                'version' => $link->version + 1,
            ]);

            foreach ([$link->seller_party_id, $link->buyer_party_id] as $partyId) {
                if ($partyId) {
                    Party::whereKey($partyId)->update(['is_active' => false]);
                }
            }

            AuditLog::log(
                'trading_link_unlinked',
                'StoreTradingLink',
                (string) $link->id,
                ['status' => 'active'],
                ['status' => 'unlinked'],
                (int) $link->seller_store_id,
                $user?->id
            );

            return $link;
        });
    }

    /**
     * The counterparty row in $ownStore representing $otherStore. Refreshes the
     * identity fields on every save so the bill header never goes stale.
     */
    private function ensureParty(Store $ownStore, Store $otherStore, string $type, ?int $partyId = null): Party
    {
        $party = $partyId ? Party::where('store_id', $ownStore->id)->find($partyId) : null;

        if (!$party) {
            $party = Party::where('store_id', $ownStore->id)
                ->where('type', $type)
                ->where('meta->trading_partner_store_id', $otherStore->id)
                ->first();
        }

        $attributes = [
            'store_id' => $ownStore->id,
            'type' => $type,
            'name' => $otherStore->name,
            'gstin' => $otherStore->gstin,
            'address' => $otherStore->address,
            'state_code' => $otherStore->state_code,
            'phone' => $otherStore->phone,
            'email' => $otherStore->email,
            'is_active' => true,
            'meta' => ['trading_partner_store_id' => $otherStore->id],
        ];

        if ($party) {
            $party->update($attributes);

            return $party;
        }

        return Party::create($attributes + ['opening_balance' => 0, 'current_balance' => 0, 'version' => 1]);
    }

    /** @return array<string,mixed> */
    private function settingsAttributes(array $settings): array
    {
        $attributes = [];

        foreach (['enabled', 'auto_accept', 'notify_on_send', 'notify_on_post', 'notify_on_return'] as $key) {
            if (array_key_exists($key, $settings)) {
                $attributes[$key] = filter_var($settings[$key], FILTER_VALIDATE_BOOLEAN);
            }
        }

        if (array_key_exists('buyer_rate_rule', $settings)) {
            $rule = (string) $settings['buyer_rate_rule'];
            if (!in_array($rule, StoreTradingLink::RATE_RULES, true)) {
                throw ValidationException::withMessages([
                    'buyer_rate_rule' => 'Unknown rate rule. Choose seller_rate or buyer_mrp.',
                ]);
            }
            $attributes['buyer_rate_rule'] = $rule;
        }

        if (array_key_exists('mismatch_tolerance_paise', $settings)) {
            $paise = $settings['mismatch_tolerance_paise'];
            if (!is_numeric($paise) || (int) $paise != $paise || (int) $paise < 0) {
                throw ValidationException::withMessages([
                    'mismatch_tolerance_paise' => 'Tolerance is a whole number of paise (0 or more).',
                ]);
            }
            $attributes['mismatch_tolerance_paise'] = (int) $paise;
        }

        return $attributes;
    }
}