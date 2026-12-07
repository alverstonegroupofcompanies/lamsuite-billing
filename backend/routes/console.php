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

Schedule::command('numbering:gaps --alert')
    ->dailyAt('02:30')
    ->withoutOverlapping();

Schedule::command('reconcile:daily')
    ->dailyAt('03:00')
    ->withoutOverlapping();

Schedule::command('connection-events:prune --days=30')
    ->dailyAt('03:30')
    ->withoutOverlapping();

Schedule::command('credit:sweep')
    ->hourly()
    ->withoutOverlapping();
