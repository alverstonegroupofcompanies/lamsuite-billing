<?php

return [
    /*
     * UPG-005 (CR 2026-12-05): during the flush window an old build that never
     * sent X-App-Version keeps working so it can hand over its queue. At
     * cutover this flips on, and a counter request that does not state its
     * build is treated as one below the floor (426 "update required").
     */
    'require_version_header' => (bool) env('DESKTOP_REQUIRE_VERSION_HEADER', false),
];
