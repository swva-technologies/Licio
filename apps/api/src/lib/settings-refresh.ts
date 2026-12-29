// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Runtime settings live in Postgres and each process caches them.  An admin
// change reaches the process that handled it at once; this brings it to every
// other one, the worker included, within a minute.

import { type StopJob, startLeasedInterval } from './leased-interval.js';

const SETTINGS_REFRESH_INTERVAL_MS = 60_000;

/** By name, so that a failure says which settings are now stale. */
export type SettingsSources = Readonly<Record<string, () => Promise<unknown>>>;

/** A failed reload keeps the settings the process already has. */
export function startSettingsRefresh(
  sources: SettingsSources,
  onError: (err: unknown, source: string) => void,
  intervalMs: number = SETTINGS_REFRESH_INTERVAL_MS,
): StopJob {
  return startLeasedInterval({
    jobName: 'settings_refresh',
    intervalMs,
    runner: undefined, // every process does its own
    runAtStart: false, // the boot has just loaded them
    run: () =>
      Promise.all(
        Object.entries(sources).map(([source, reload]) =>
          reload().catch((err: unknown) => onError(err, source)),
        ),
      ),
    onError: (err) => onError(err, 'all'),
  });
}
