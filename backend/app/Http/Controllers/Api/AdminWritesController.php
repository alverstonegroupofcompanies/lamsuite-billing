<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Counter;
use App\Models\DeviceSession;
use App\Models\SyncIdempotencyKey;
use App\Services\Counter\CounterPresenceService;
use App\Services\Sync\OfflineFlushGate;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * SYN-006 / SYN-007 / DEV-001: Admin visibility into failed & uncertain saves,
 * counter connection health, and pre-cutover upgrade readiness.
 */
class AdminWritesController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $storeId = $this->resolveStoreId($request);
        $statusFilter = strtolower(trim((string) $request->query('status', 'all')));
        $counterFilter = trim((string) $request->query('counter_code', ''));
        $perPage = min(100, max(10, (int) $request->query('per_page', 30)));

        if (! Schema::hasTable('sync_idempotency_keys')) {
            return response()->json([
                'data' => [],
                'total' => 0,
                'summary' => ['failed' => 0, 'in_progress' => 0, 'resolved' => 0],
            ]);
        }

        $query = SyncIdempotencyKey::query()
            ->when($storeId !== null, fn ($q) => $q->where('store_id', $storeId));

        if ($statusFilter === 'failed') {
            $query->where('status', 'failed');
        } elseif ($statusFilter === 'in_progress' || $statusFilter === 'uncertain') {
            $query->where('status', 'processing');
        } elseif ($statusFilter === 'resolved') {
            $query->where('status', 'completed');
        }

        if ($counterFilter !== '') {
            $query->where('entity_id', $counterFilter);
        }

        $paginated = $query->orderByDesc('updated_at')->orderByDesc('id')->paginate($perPage);

        $rows = collect($paginated->items())->map(function (SyncIdempotencyKey $row): array {
            $body = is_array($row->response) ? $row->response : [];
            $reason = $body['message'] ?? $body['error'] ?? null;

            return [
                'id' => $row->id,
                'store_id' => (int) $row->store_id,
                'idempotency_key' => $row->idempotency_key,
                'entity_type' => $row->entity_type,
                'entity_id' => $row->entity_id,
                'status' => $row->status,
                'outcome' => $row->outcome ?? ($row->status === 'completed' ? 'saved' : ($row->status === 'processing' ? 'in_progress' : 'not_saved')),
                'document_number' => $row->document_number,
                'document_id' => $row->document_id,
                'reason' => is_string($reason) ? $reason : null,
                'created_at' => $row->created_at?->toIso8601String(),
                'updated_at' => $row->updated_at?->toIso8601String(),
            ];
        })->values();

        $summaryBase = SyncIdempotencyKey::query()
            ->when($storeId !== null, fn ($q) => $q->where('store_id', $storeId));

        return response()->json([
            'data' => $rows,
            'total' => $paginated->total(),
            'current_page' => $paginated->currentPage(),
            'last_page' => $paginated->lastPage(),
            'summary' => [
                'failed' => (clone $summaryBase)->where('status', 'failed')->count(),
                'in_progress' => (clone $summaryBase)->where('status', 'processing')->count(),
                'resolved' => (clone $summaryBase)->where('status', 'completed')->count(),
            ],
        ]);
    }

    public function connectionHealth(Request $request, CounterPresenceService $presence): JsonResponse
    {
        $storeId = $this->resolveStoreId($request);

        $counters = Counter::query()
            ->when($storeId !== null, fn ($q) => $q->where('store_id', $storeId))
            ->whereNull('retired_at')
            ->orderBy('counter_code')
            ->get();

        $sessions = DeviceSession::query()
            ->when($storeId !== null, fn ($q) => $q->where('store_id', $storeId))
            ->whereNotNull('counter_id')
            ->orderByDesc('last_active_at')
            ->get()
            ->unique('counter_id')
            ->keyBy('counter_id');

        $presenceMap = $counters->isNotEmpty()
            ? $presence->summaries($counters)
            : [];

        $counterHealth = $counters->map(function (Counter $counter) use ($sessions, $presenceMap): array {
            $session = $sessions->get($counter->id);
            $p = $presenceMap[$counter->id] ?? null;
            $lastBeat = $session?->last_active_at ?? $counter->last_seen_at;
            $isOnline = $p['online'] ?? ($lastBeat !== null && $lastBeat->gt(now()->subMinutes(2)));

            return [
                'counter_id' => $counter->id,
                'counter_code' => $counter->counter_code,
                'counter_name' => $counter->counter_name,
                'status' => $counter->status,
                'is_online' => (bool) $isOnline,
                'latency_ms' => $session?->latency_ms !== null ? (int) $session->latency_ms : null,
                'last_beat_at' => $lastBeat?->toIso8601String(),
                'last_error_code' => $session?->last_error_code,
                'last_error_at' => $session?->last_error_at?->toIso8601String(),
                'app_version' => $session?->app_version,
            ];
        })->values();

        $events = Schema::hasTable('counter_connection_events')
            ? DB::table('counter_connection_events as e')
                ->leftJoin('counters as c', 'c.id', '=', 'e.counter_id')
                ->when($storeId !== null, fn ($q) => $q->where('e.store_id', $storeId))
                ->orderByDesc('e.occurred_at')
                ->limit(50)
                ->get([
                    'e.id',
                    'e.store_id',
                    'e.counter_id',
                    'c.counter_code',
                    'c.counter_name',
                    'e.kind',
                    'e.detail',
                    'e.occurred_at',
                ])
                ->map(fn ($row) => [
                    'id' => (int) $row->id,
                    'counter_id' => (int) $row->counter_id,
                    'counter_code' => $row->counter_code,
                    'counter_name' => $row->counter_name,
                    'kind' => $row->kind,
                    'detail' => is_string($row->detail) ? json_decode($row->detail, true) : $row->detail,
                    'occurred_at' => $row->occurred_at,
                ])
                ->values()
            : collect();

        return response()->json([
            'counters' => $counterHealth,
            'events' => $events,
        ]);
    }

    public function upgradeStatus(Request $request, OfflineFlushGate $gate): JsonResponse
    {
        $storeId = $this->resolveStoreId($request);
        $outstanding = $gate->unresolved($storeId);
        $minRequired = (string) config('desktop.min_required_version', '3.0.0');

        $outdatedSessions = DeviceSession::query()
            ->when($storeId !== null, fn ($q) => $q->where('store_id', $storeId))
            ->where('is_active', true)
            ->whereNotNull('app_version')
            ->get(['id', 'store_id', 'counter_code', 'device_name', 'app_version', 'last_active_at'])
            ->filter(fn (DeviceSession $s) => version_compare((string) $s->app_version, $minRequired, '<'))
            ->values();

        return response()->json([
            'ready_for_cutover' => $outstanding === [] && $outdatedSessions->isEmpty(),
            'min_required_version' => $minRequired,
            'outstanding_writes' => $outstanding,
            'outdated_counters' => $outdatedSessions,
        ]);
    }

    private function resolveStoreId(Request $request): ?int
    {
        $raw = $request->query('store_id') ?: $request->header('X-Store-Id');
        if ($raw !== null && $raw !== '' && ctype_digit((string) $raw)) {
            return (int) $raw;
        }
        $user = $request->user();

        return $user && $user->store_id ? (int) $user->store_id : null;
    }
}
