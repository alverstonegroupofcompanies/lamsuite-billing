<?php

namespace App\Http\Controllers\Api;

use App\Models\ActivationKey;
use App\Models\AdminWebSession;
use App\Models\AuditLog;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/** The owner's side of web admin access: issue a one-time key, see who is in, shut the door. */
class AdminWebAccessController
{
    public function index(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);

        $keys = ActivationKey::where('store_id', $storeId)
            ->where('purpose', ActivationKey::PURPOSE_WEB_ADMIN)
            ->whereNull('consumed_at')
            ->where('is_revoked', false)
            ->where('expires_at', '>', now())
            ->latest('id')
            ->get(['id', 'label', 'key_prefix', 'expires_at', 'created_at']);

        $sessions = AdminWebSession::where('store_id', $storeId)
            ->whereNull('revoked_at')
            ->where('expires_at', '>', now())
            ->latest('id')
            ->get();

        return response()->json(['success' => true, 'keys' => $keys, 'sessions' => $sessions]);
    }

    public function store(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $validated = $request->validate(['label' => 'nullable|string|max:100']);

        $issued = ActivationKey::generateForWebAdmin($storeId, [
            'label' => $validated['label'] ?? null,
            'created_by' => $request->user()?->id,
        ]);

        AuditLog::log('web_admin_key_issued', 'ActivationKey', (string) $issued['model']->id, null, [
            'label' => $issued['model']->label,
            'key_prefix' => $issued['model']->key_prefix,
        ], $storeId);

        return response()->json([
            'success' => true,
            'code' => $issued['raw_key'],
            'expires_at' => $issued['model']->expires_at->toIso8601String(),
            'message' => 'Copy this key now. It cannot be shown again.',
        ]);
    }

    public function revokeKey(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $key = ActivationKey::where('store_id', $storeId)
            ->where('purpose', ActivationKey::PURPOSE_WEB_ADMIN)
            ->findOrFail($id);

        $key->revoke('Revoked by owner');
        AuditLog::log('web_admin_key_revoked', 'ActivationKey', (string) $key->id, null, null, $storeId);

        return response()->json(['success' => true]);
    }

    public function revokeSession(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $session = AdminWebSession::where('store_id', $storeId)->findOrFail($id);

        $session->update(['revoked_at' => $session->revoked_at ?? now()]);
        AuditLog::log('web_admin_session_revoked', 'AdminWebSession', (string) $session->id, null, null, $storeId);

        return response()->json(['success' => true]);
    }
}
