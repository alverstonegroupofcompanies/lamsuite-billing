<?php

namespace App\Services\TillReports;

use Illuminate\Http\Request;

/**
 * T1.8: a report the server already computes on an existing counter route.
 * The adapter calls that action for the counter's own store and window, so the
 * report door and the older route can never disagree. Pinned to the store id
 * the device token names; the request carries nothing the caller chose.
 */
abstract class ControllerBackedReport extends ArrayTillReport
{
    /** @return array<string,mixed> the action's decoded JSON body */
    protected function call(string $controller, string $method, int $storeId, array $window, array $extra = []): array
    {
        $request = Request::create('/', 'GET', array_merge([
            'start_date' => $window['from'],
            'end_date' => $window['to'],
            'store_id' => $storeId,
        ], $extra));
        $request->headers->set('X-Store-Id', (string) $storeId);
        $request->attributes->set('device_store_id', $storeId);

        return app($controller)->{$method}($request)->getData(true);
    }
}
