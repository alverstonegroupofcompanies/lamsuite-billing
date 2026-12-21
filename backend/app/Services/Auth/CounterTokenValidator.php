<?php

namespace App\Services\Auth;

use App\Models\AdminWebSession;
use App\Models\Counter;
use App\Models\CounterToken;
use App\Models\Device;
use App\Models\Store;

/**
 * Single source of truth for validating a counter's device token.
 * Distinguishes unauthenticated (missing/unknown), counter_token_revoked, and
 * counter_token_expired so clients never log out on transient or wrong-token errors.
 */
class CounterTokenValidator
{
    public const CODE_UNAUTHENTICATED = 'unauthenticated';
    public const CODE_REVOKED = 'counter_token_revoked';
    public const CODE_EXPIRED = 'counter_token_expired';

    /**
     * @return array{
     *   ok: bool,
     *   status: int,
     *   code: string,
     *   message: string,
     *   token: ?CounterToken,
     *   counter: ?Counter,
     *   device: ?Device,
     *   store: ?Store,
     * }
     */
    public function validate(?string $rawToken): array
    {
        $tokenStr = trim((string) $rawToken);
        if ($tokenStr === '') {
            return $this->fail(self::CODE_UNAUTHENTICATED, 'Device authentication token is required.', 401);
        }

        $hash = hash('sha256', $tokenStr);

        if (str_starts_with($tokenStr, AdminWebSession::TOKEN_PREFIX)) {
            return $this->validateWebAdmin($hash);
        }

        $tokenRow = CounterToken::with(['counter', 'device', 'store'])
            ->where('token_hash', $hash)
            ->first();

        $device = $tokenRow?->device
            ?? Device::with('store')->where('device_token_hash', $hash)->first()
            ?? Device::with('store')->where('device_token', $tokenStr)->first();

        $counter = $tokenRow?->counter
            ?? Counter::with('store')->where('device_token_hash', $hash)->first()
            ?? Counter::with('store')->where('device_token', $tokenStr)->first()
            ?? ($device?->counter_id ? Counter::with('store')->find($device->counter_id) : null);

        if (!$tokenRow && !$device && !$counter) {
            return $this->fail(self::CODE_UNAUTHENTICATED, 'Device token is unrecognized.', 401);
        }

        if ($tokenRow && $tokenRow->isRevoked()) {
            return $this->fail(self::CODE_REVOKED, 'This counter token has been revoked by the store owner.', 401);
        }

        if ($tokenRow && $tokenRow->isExpired()) {
            return $this->fail(self::CODE_EXPIRED, 'This counter token has expired. Ask the store owner to extend it or issue a new code.', 401);
        }

        if ($device && $device->status === 'revoked') {
            return $this->fail(self::CODE_REVOKED, 'This workstation has been revoked by the store administrator.', 401);
        }

        if ($tokenRow && ($tokenRow->last_used_at === null || $tokenRow->last_used_at->lt(now()->subSeconds(60)))) {
            $tokenRow->forceFill(['last_used_at' => now()])->saveQuietly();
        }

        $store = $tokenRow?->store ?? $device?->store ?? $counter?->store;

        return [
            'ok' => true,
            'status' => 200,
            'code' => 'ok',
            'message' => 'Authenticated.',
            'token' => $tokenRow,
            'counter' => $counter,
            'device' => $device,
            'store' => $store,
        ];
    }

    private function validateWebAdmin(string $hash): array
    {
        $session = AdminWebSession::with('store')->where('token_hash', $hash)->first();

        if (!$session) {
            return $this->fail(self::CODE_UNAUTHENTICATED, 'Device token is unrecognized.', 401);
        }

        if ($session->revoked_at) {
            return $this->fail(self::CODE_REVOKED, 'This admin sign-in was revoked. Ask for a new access key.', 401);
        }

        if ($session->expires_at->isPast()) {
            return $this->fail(self::CODE_EXPIRED, 'This admin sign-in has expired. Use a new access key.', 401);
        }

        if ($session->last_used_at === null || $session->last_used_at->lt(now()->subSeconds(60))) {
            $session->forceFill(['last_used_at' => now()])->saveQuietly();
        }

        return [
            'ok' => true,
            'status' => 200,
            'code' => 'ok',
            'message' => 'Authenticated.',
            'token' => null,
            'counter' => null,
            'device' => null,
            'store' => $session->store,
            'admin_session' => $session,
        ];
    }

    private function fail(string $code, string $message, int $status): array
    {
        return [
            'ok' => false,
            'status' => $status,
            'code' => $code,
            'message' => $message,
            'token' => null,
            'counter' => null,
            'device' => null,
            'store' => null,
        ];
    }
}
