<?php

namespace App\Http\Controllers\Api;

use App\Services\TillReports\TillReportRegistry;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

/**
 * T1.8 / ONL-001 — GET /api/till-reports/{key}: the counter's reports, read
 * from the server's book for the counter's own store. The window (from, to),
 * search, sort and paging behave the same for every report; each report adds
 * its own filters. The permission profile gates each report by its key.
 */
class TillReportController
{
    private const MAX_PAGE_SIZE = 500;

    public function show(Request $request, string $key): JsonResponse
    {
        $report = TillReportRegistry::find($key);

        if (!$report) {
            return response()->json([
                'success' => false,
                'error' => 'REPORT_UNKNOWN',
                'message' => "There is no report called \"{$key}\".",
            ], 404);
        }

        $validated = $request->validate(array_merge([
            'from' => 'required|date_format:Y-m-d',
            'to' => 'required|date_format:Y-m-d|after_or_equal:from',
            'q' => 'nullable|string|max:100',
            'sort' => ['nullable', Rule::in(array_keys($report->sortable()))],
            'dir' => 'nullable|in:asc,desc',
            'page' => 'nullable|integer|min:1',
            'page_size' => 'nullable|integer|min:1|max:' . self::MAX_PAGE_SIZE,
        ], $report->rules()));

        [$defaultSort, $defaultDir] = $report->defaultSort();
        $window = [
            'from' => $validated['from'],
            'to' => $validated['to'],
            'q' => isset($validated['q']) ? trim($validated['q']) : null,
            'sort' => $validated['sort'] ?? $defaultSort,
            'dir' => $validated['dir'] ?? $defaultDir,
            'page' => (int) ($validated['page'] ?? 1),
            'page_size' => (int) ($validated['page_size'] ?? 50),
        ];

        $started = hrtime(true);
        $result = $report->run(RequestTenant::requireStoreId($request), $window, $validated);
        $ms = round((hrtime(true) - $started) / 1_000_000, 2);

        return response()->json([
            'success' => true,
            'report' => $report->key(),
            'rows' => $result['rows'],
            'total_count' => $result['total_count'],
            'summary' => $result['summary'],
            'page' => $window['page'],
            'page_size' => $window['page_size'],
            'total_pages' => max(1, (int) ceil($result['total_count'] / $window['page_size'])),
            'took_ms' => $ms,
        ])->header('Server-Timing', 'report;dur=' . $ms);
    }
}
