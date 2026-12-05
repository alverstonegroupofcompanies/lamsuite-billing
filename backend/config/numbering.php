<?php

return [
    /*
     * T0.3: while a store is being migrated, the old offline push doors keep
     * filing documents. After the canary is clean this flips off and those
     * doors answer 410 instead of writing a document the live path cannot see.
     */
    'legacy_doors' => env('NUMBERING_LEGACY_DOORS', true),

    // DOC-005: the ceiling for a printed tax document number.
    'max_length' => 16,

    // DOC-006: the default financial-year start, overridable per store.
    'financial_year_start' => env('NUMBERING_FY_START', '04-01'),

    // Q12: INV/2627/000123 — 15 characters up to serial 999999.
    'default_padding' => 6,

    // T2.2: how long a write may hold its key before the status read and the
    // reaper are allowed to settle it from the document's existence.
    'write_stall_minutes' => (int) env('NUMBERING_WRITE_STALL_MINUTES', 2),
];
