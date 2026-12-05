<?php

return [
    /*
     * UPG-005 (CR 2026-12-05): during the flush window an old build that never
     * sent X-App-Version keeps working so it can hand over its queue. At
     * cutover this flips on, and a counter request that does not state its
     * build is treated as one below the floor (426 "update required").
     */
    'require_version_header' => (bool) env('DESKTOP_REQUIRE_VERSION_HEADER', false),

    /*
     * ONL-012: where a till opens its WebSocket (Reverb behind Traefik at
     * ws.DOMAIN). Public values only; the secret never leaves the server.
     */
    'realtime' => [
        'host' => env('REVERB_PUBLIC_HOST', 'ws.' . env('DOMAIN', 'localhost')),
        'port' => (int) env('REVERB_PUBLIC_PORT', 443),
        'scheme' => env('REVERB_PUBLIC_SCHEME', 'https'),
    ],
];
