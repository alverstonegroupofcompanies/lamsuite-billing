<?php

return [
    /*
     * GSTR-1 Table 5 (B2C Large): an inter-state supply to an unregistered
     * buyer above this invoice value. ₹1,00,000 from 1 Aug 2024
     * (Notification 12/2024-CT); it was ₹2,50,000 before.
     */
    'b2cl_threshold' => (float) env('GST_B2CL_THRESHOLD', 100000),
];
