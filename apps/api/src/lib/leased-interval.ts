// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The one loop every background job runs on.  Any number of processes may start
// the same job: the Postgres lease lets one of them run it per window, and the
// lease is renewed while the run lasts, so a run longer than its window is not
// joined by a second one.  A process that dies stops renewing, and the next tick
// anywhere takes over.
//
// Jobs stay idempotent all the same.  A process frozen for longer than its lease
// (a paused VM) can wake up beside its successor, and no lease prevents that.

import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { JobLeaseStore } from '../identity/job-lease.js';

export interface JobRunner {
  readonly lease: JobLeaseStore;
  /** Names this process in `job_leases`; every process needs its own. */
  readonly holder?: string;
}

/** Stops the job's timer.  Resolves once a run in progress has finished. */
export type StopJob = () => Promise<void>;

export interface LeasedInterval {
  readonly jobName: string;
  readonly intervalMs: number;
  /** Without one, every tick runs: a single process, or a test. */
  readonly runner: JobRunner | undefined;
  /** Also run now, so that overdue work does not wait for a whole interval. */
  readonly runAtStart: boolean;
  readonly run: () => Promise<unknown>;
  /** The lease store failed or the run threw.  Never rethrown: nobody holds this
   *  promise, so a rejection would end the process. */
  readonly onError: (err: unknown) => void;
}

/** Unique per process, unlike a host name or a process id in a container. */
const PROCESS_HOLDER = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

export function startLeasedInterval(job: LeasedInterval): StopJob {
  const { jobName, intervalMs, runner, onError } = job;
  const holder = runner?.holder ?? PROCESS_HOLDER;
  // Shorter than the interval, so ownership has lapsed by the next window.
  const ttlMs = Math.max(1, Math.floor(intervalMs * 0.9));

  const runUnderLease = async (lease: JobLeaseStore): Promise<void> => {
    const windowEnd = Date.now() + ttlMs;
    if (!(await lease.tryAcquire(jobName, ttlMs, holder))) return;
    let heldUntil = windowEnd;
    // One at a time: a slow write that landed after a later one, or after this
    // run, would shorten a lease that somebody relies on.
    let renewal: Promise<void> | null = null;
    const renew = async (): Promise<void> => {
      const until = Math.max(windowEnd, Date.now() + ttlMs);
      try {
        if (await lease.extend(jobName, holder, until)) {
          heldUntil = until;
          return;
        }
        clearInterval(heartbeat);
        onError(new Error(`${jobName}: the lease passed to another process mid-run`));
      } catch (err) {
        onError(err);
      }
    };
    const heartbeat = setInterval(
      () => {
        renewal ??= renew().finally(() => {
          renewal = null;
        });
      },
      Math.max(1, Math.floor(ttlMs / 3)),
    );
    heartbeat.unref();
    try {
      await job.run();
    } finally {
      clearInterval(heartbeat);
      await renewal;
      // Give back what the renewals added; the window itself stays taken.
      if (heldUntil > windowEnd) {
        await lease.extend(jobName, holder, Math.max(windowEnd, Date.now()));
      }
    }
  };

  const tick = async (): Promise<void> => {
    try {
      if (runner) await runUnderLease(runner.lease);
      else await job.run();
    } catch (err) {
      onError(err);
    }
  };

  let running: Promise<void> | null = null;
  const start = (): void => {
    if (running !== null) return;
    running = tick().finally(() => {
      running = null;
    });
  };
  const timer = setInterval(start, intervalMs);
  timer.unref();
  if (job.runAtStart) start();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
