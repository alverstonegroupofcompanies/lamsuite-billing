<?php

namespace App\Models\Concerns;

use App\Services\Sync\ChangeFeedWriter;

/**
 * R1/R2: a synced master writes its own change row and keeps its version honest,
 * so an admin path that forgets to notify the tills still reaches the feed.
 */
trait EmitsSyncChange
{
    /** Set in `saving`; `wasRecentlyCreated` stays true on the instance after a create. */
    protected $syncWasCreating = false;

    public static function bootEmitsSyncChange(): void
    {
        static::saving(function ($model) {
            $model->syncWasCreating = !$model->exists;

            if (!$model->exists) {
                if ($model->getAttribute('version') === null) {
                    $model->setAttribute('version', 1);
                }

                return;
            }

            if (!$model->isDirty('version')) {
                $model->setAttribute('version', ((int) $model->getAttribute('version')) + 1);
            }
        });

        static::saved(function ($model) {
            $creating = $model->syncWasCreating;
            $model->syncWasCreating = false;

            $changed = array_values(array_diff(array_keys($model->getChanges()), ['updated_at', 'version']));

            if (!$creating && $changed === []) {
                return;
            }

            $op = $creating
                ? 'created'
                : (($model->wasChanged('is_active') && $model->getAttribute('is_active') === false) ? 'archived' : 'updated');

            app(ChangeFeedWriter::class)->record(
                $model,
                $op,
                $creating ? null : $changed
            );
        });

        static::deleting(function ($model) {
            $model->setAttribute('version', ((int) $model->getAttribute('version')) + 1);
        });

        static::deleted(function ($model) {
            app(ChangeFeedWriter::class)->record($model, 'deleted');
        });
    }
}