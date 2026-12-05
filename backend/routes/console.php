<?php

use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schedule;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

Schedule::command('reports:send-scheduled')
    ->everyMinute()
    ->withoutOverlapping();

Schedule::command('webhooks:dispatch')
    ->everyMinute()
    ->withoutOverlapping();

Schedule::command('alerts:sweep')
    ->everyFiveMinutes()
    ->withoutOverlapping();

// ONL-004: settle writes whose worker died before answering, every minute.
Schedule::command('writes:reap')
    ->everyMinute()
    ->withoutOverlapping();

Schedule::command('backup:database')
    ->dailyAt(env('BACKUP_SCHEDULE', '02:00'))
    ->withoutOverlapping();

// SYN-004: the per-type checksum reference the tills and the owner compare to.
Schedule::command('sync:deep-check')
    ->dailyAt('02:20')
    ->withoutOverlapping();

// SYN-006: trim the feed nightly, never past a counter that reported today.
Schedule::command('sync:compact')
    ->dailyAt('02:40')
    ->withoutOverlapping();
