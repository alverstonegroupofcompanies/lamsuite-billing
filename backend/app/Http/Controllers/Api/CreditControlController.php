<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\AuditLog;
use App\Models\CreditOverride;
use App\Models\Notification;
use App\Models\Party;
use App\Models\Store;
use App\Models\User;
use App\Services\Credit\CreditControlService;
use App\Services\StoreClock;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Hash;

class CreditControlController extends Controller
{
    public function __construct(private readonly CreditControlService $credit)
    {
    }

    public function customerCreditStatus(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $customer = Party::where('store_id', $storeId)->where('type', 'customer')->findOrFail($id);

        return response()->json($this->credit->evaluateCustomer($store, $customer));
    }

    public function grantOverride(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $settings = $this->credit->effectiveSettings($store);

        if (!($settings['allow_override'] ?? true)) {
            return response()->json([
                'success' => false,
                'code' => 'OVERRIDE_DISABLED',
                'error' => 'Manager override for credit blocks is disabled in store settings.',
            ], 403);
        }

        $validated = $request->validate([
            'customer_id' => 'required|integer',
            'pin' => 'required|string|min:4|max:64',
            'identifier' => 'nullable|string|max:191',
            'override_type' => 'required|in:single_bill,until_date',
            'valid_until' => 'nullable|date',
            'document_external_id' => 'nullable|string|max:100',
            'reason' => 'nullable|string|max:500',
        ]);

        if (($settings['override_reason_required'] ?? true) && trim((string) ($validated['reason'] ?? '')) === '') {
            return response()->json([
                'success' => false,
                'code' => 'REASON_REQUIRED',
                'error' => 'A reason is required to override a credit block.',
            ], 422);
        }

        $customer = Party::where('store_id', $storeId)->where('type', 'customer')->findOrFail($validated['customer_id']);

        $allowedRoles = $settings['override_approver_roles'] ?? ['store_owner', 'admin', 'manager'];
        $approver = $this->resolveApproverByPin((int) $storeId, (string) $validated['pin'], $validated['identifier'] ?? null);

        if (!$approver) {
            return response()->json([
                'success' => false,
                'code' => 'INVALID_PIN',
                'error' => 'Invalid approver PIN.',
            ], 403);
        }

        if (!in_array($approver->role, $allowedRoles, true) && $approver->role !== 'super_admin') {
            return response()->json([
                'success' => false,
                'code' => 'APPROVER_NOT_PERMITTED',
                'error' => 'This user role is not permitted to override credit blocks.',
            ], 403);
        }

        $validUntil = null;
        if ($validated['override_type'] === 'until_date') {
            if (empty($validated['valid_until'])) {
                return response()->json([
                    'success' => false,
                    'code' => 'VALID_UNTIL_REQUIRED',
                    'error' => 'A promise-to-pay date is required.',
                ], 422);
            }
            $tz = StoreClock::timezone($store);
            $today = StoreClock::today($store);
            $chosen = Carbon::parse($validated['valid_until'], $tz)->startOfDay();
            $maxDays = max(1, (int) ($settings['override_max_extension_days'] ?? 30));
            if ($chosen->lt($today) || $today->diffInDays($chosen) > $maxDays) {
                return response()->json([
                    'success' => false,
                    'code' => 'INVALID_EXTENSION_DATE',
                    'error' => "Extension date must be between today and {$maxDays} days ahead.",
                ], 422);
            }
            $validUntil = $chosen->toDateString();
        }

        $eval = $this->credit->evaluateCustomer($store, $customer);
        $counterId = $request->attributes->get('counter_id') ?? $request->header('X-Counter-Id');

        $override = CreditOverride::create([
            'store_id' => $storeId,
            'customer_id' => $customer->id,
            'counter_id' => $counterId ? (int) $counterId : null,
            'approver_id' => $approver->id,
            'approver_name' => $approver->name,
            'override_type' => $validated['override_type'],
            'valid_until' => $validUntil,
            'document_external_id' => $validated['document_external_id'] ?? null,
            'reason' => $validated['reason'] ?? null,
            'overdue_amount_at_override' => $eval['overdue_amount'],
            'status' => 'active',
        ]);

        AuditLog::create([
            'store_id' => $storeId,
            'user_id' => $approver->id,
            'action' => 'credit_override_granted',
            'entity_type' => 'credit_override',
            'entity_id' => $override->id,
            'new_values' => [
                'customer_id' => $customer->id,
                'override_type' => $override->override_type,
                'valid_until' => $validUntil,
                'counter_id' => $override->counter_id,
                'reason' => $override->reason,
                'overdue_amount' => $eval['overdue_amount'],
            ],
        ]);

        if ($validated['override_type'] === 'until_date') {
            $this->credit->recalculateCustomerStatus($store, $customer);
        }

        return response()->json([
            'success' => true,
            'override' => $override,
        ], 201);
    }

    public function tillNotifications(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $query = Notification::where('store_id', $storeId)->orderByDesc('created_at');

        return response()->json([
            'unread_count' => Notification::where('store_id', $storeId)->where('is_read', false)->count(),
            'notifications' => $query->limit(30)->get(),
        ]);
    }

    public function acknowledgeNotification(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $notification = Notification::where('store_id', $storeId)->findOrFail($id);
        $notification->update([
            'is_read' => true,
            'acknowledged_at' => now(),
            'acknowledged_by' => $request->user()?->id,
        ]);

        return response()->json(['success' => true, 'notification' => $notification]);
    }

    private function resolveApproverByPin(int $storeId, string $pin, ?string $identifier): ?User
    {
        $query = User::whereNotNull('pin_hash')
            ->where(function ($q) use ($storeId) {
                $q->where('store_id', $storeId)->orWhere('role', 'super_admin');
            });

        if ($identifier) {
            $query->where(function ($q) use ($identifier) {
                $q->where('email', $identifier)->orWhere('name', $identifier);
            });
        }

        foreach ($query->get() as $user) {
            if ($user->pin_hash && Hash::check($pin, $user->pin_hash)) {
                return $user;
            }
        }

        return null;
    }
}
