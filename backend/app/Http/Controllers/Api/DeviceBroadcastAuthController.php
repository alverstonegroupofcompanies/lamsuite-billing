<?php

namespace App\Http\Controllers\Api;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * ONL-012 / T1.4 — a counter joins its store's private WebSocket channel.
 *
 * Laravel's own broadcasting auth knows signed-in users; a till proves itself
 * with its device token instead. The token names one store, and that store's
 * channel (`private-store.{id}`) is the only one this door signs. The answer is
 * the Pusher-protocol signature Reverb checks: key:HMAC-SHA256(socket:channel).
 */
class DeviceBroadcastAuthController
{
    public function auth(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'socket_id' => ['required', 'string', 'regex:/^\d+\.\d+$/'],
            'channel_name' => ['required', 'string', 'max:100'],
        ]);

        $storeId = (int) $request->attributes->get('device_store_id');
        $channel = $validated['channel_name'];

        if ($storeId <= 0 || $channel !== 'private-store.' . $storeId) {
            return response()->json([
                'success' => false,
                'error' => 'CHANNEL_FORBIDDEN',
                'message' => 'A counter may only listen to its own store.',
            ], 403);
        }

        $connection = config('broadcasting.connections.reverb');
        $key = (string) ($connection['key'] ?? '');
        $secret = (string) ($connection['secret'] ?? '');

        return response()->json([
            'auth' => $key . ':' . hash_hmac('sha256', $validated['socket_id'] . ':' . $channel, $secret),
        ]);
    }
}
