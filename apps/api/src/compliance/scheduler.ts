// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-N scheduler: the hourly tick reloads the fail-closed config and runs the
// retention sweep on its own (daily by default) cadence.  Retention is also
// enforced at read time by `listExpired`, so a missed sweep never extends it.
// The processes that do not run this job get config changes from
// lib/settings-refresh.ts.
import { type JobRunner, type StopJob, startLeasedInterval } from '../lib/leased-interval.js';
import { runRetentionSweep } from './retention.js';
import { buildCaseDeps, type ComplianceServices } from './services.js';

export type ComplianceSchedulerTask = 'config_reload' | 'retention_sweep' | 'lease';

export const COMPLIANCE_SCHEDULER_INTERVAL_MS = 60 * 60 * 1000; // hourly
const COMPLIANCE_JOB_LEASE = 'scheduler:compliance';

/** The last sweep boundary this process observed (lease-holder local). */
let lastSweepAtMs = 0;

/** The retention sweep, when its own cadence says it is due. */
async function runRetentionSweepTick(
  services: ComplianceServices,
  onError: (err: unknown, task: ComplianceSchedulerTask) => void,
): Promise<void> {
  const nowMs = services.now();
  if (nowMs - lastSweepAtMs >= services.config().retentionSweepIntervalMs) {
    try {
      const summary = await runRetentionSweep({
        caseDeps: buildCaseDeps(services),
        config: services.config,
        log: services.log,
        now: services.now,
      });
      // The marker advances ONLY on a DRAINED sweep: neither a failure nor a
      // leftover backlog may burn the window, or expired cases would stay
      // readable for another full interval (a day by default).  A transient
      // outage or an un-drained page therefore retries on the next tick; the
      // sweep is idempotent, so an extra attempt is free.
      if (summary.drained) lastSweepAtMs = nowMs;
      services.metrics.increment('compliance.retention.deleted', summary.deleted);
      services.metrics.increment('compliance.retention.anonymized', summary.anonymized);
      if (!summary.drained) {
        services.metrics.increment('compliance.retention.not_drained');
        services.alert('compliance.retention.not_drained', {
          errors: summary.errors,
          scheduleRef: services.config().retentionScheduleRef,
        });
      }
    } catch (err) {
      onError(err, 'retention_sweep');
    }
  }
}

export async function runComplianceTick(
  services: ComplianceServices,
  onError: (err: unknown, task: ComplianceSchedulerTask) => void = () => {},
): Promise<void> {
  try {
    await services.reloadConfig();
  } catch (err) {
    onError(err, 'config_reload');
  }
  await runRetentionSweepTick(services, onError);
}

export function startComplianceScheduler(
  services: ComplianceServices,
  onError: (err: unknown, task: ComplianceSchedulerTask) => void = () => {},
  intervalMs: number = COMPLIANCE_SCHEDULER_INTERVAL_MS,
  runner?: JobRunner,
): StopJob {
  return startLeasedInterval({
    jobName: COMPLIANCE_JOB_LEASE,
    intervalMs,
    runner,
    runAtStart: true,
    run: () => runComplianceTick(services, onError),
    onError: (err) => onError(err, 'lease'),
  });
}

/** Test hook: reset the per-process sweep boundary. */
export function resetComplianceSchedulerForTests(): void {
  lastSweepAtMs = 0;
}
