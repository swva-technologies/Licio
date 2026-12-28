// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryJobLeaseStore, type JobLeaseStore } from '../identity/job-lease.js';
import { type StopJob, startLeasedInterval } from '../lib/leased-interval.js';

const MINUTE = 60_000;

describe('the shared background-job loop', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** One process of several: its runs take `runMs` and are counted together. */
  function processes(lease: JobLeaseStore, runMs: () => number) {
    const seen = { runs: 0, active: 0, mostAtOnce: 0, errors: [] as unknown[] };
    const start = (holder: string): StopJob =>
      startLeasedInterval({
        jobName: 'job',
        intervalMs: MINUTE,
        runner: { lease, holder },
        runAtStart: true,
        run: async () => {
          seen.runs += 1;
          seen.active += 1;
          seen.mostAtOnce = Math.max(seen.mostAtOnce, seen.active);
          await new Promise((done) => setTimeout(done, runMs()));
          seen.active -= 1;
        },
        onError: (err) => seen.errors.push(err),
      });
    return { seen, start };
  }

  it('runs once per window, whichever of two processes gets there', async () => {
    const { seen, start } = processes(new InMemoryJobLeaseStore(), () => 10);
    const stops = [start('a'), start('b')];
    await vi.advanceTimersByTimeAsync(5 * MINUTE + 1_000);
    expect(seen).toMatchObject({ runs: 6, mostAtOnce: 1, errors: [] });
    await Promise.all(stops.map((stop) => stop()));
  });

  it('never joins a run that outlasts its window, and takes over right after', async () => {
    let runMs = 4.5 * MINUTE;
    const { seen, start } = processes(new InMemoryJobLeaseStore(), () => runMs);
    const stopA = start('a');
    const stopB = start('b');
    await vi.advanceTimersByTimeAsync(4 * MINUTE + 1_000);
    expect(seen.runs).toBe(1);
    runMs = 10;
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(seen).toMatchObject({ runs: 2, mostAtOnce: 1, errors: [] });
    await Promise.all([stopA(), stopB()]);
  });

  it('lets another process take over when the holder dies mid-run', async () => {
    const lease = new InMemoryJobLeaseStore();
    // A process that died holds a lease that nobody renews.
    await lease.tryAcquire('job', 0.9 * MINUTE, 'dead');
    const { seen, start } = processes(lease, () => 10);
    const stop = start('b');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen.runs).toBe(0);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(seen.runs).toBe(1);
    await stop();
  });

  it('waits for a slow renewal, which would otherwise cut the next lease short', async () => {
    const lease = new InMemoryJobLeaseStore();
    let calls = 0;
    const { seen, start } = processes(
      {
        tryAcquire: (...args) => lease.tryAcquire(...args),
        extend: async (...args) => {
          calls += 1;
          if (calls === 1) await new Promise((done) => setTimeout(done, 100_000));
          return lease.extend(...args);
        },
      },
      () => (seen.runs === 1 ? 45_000 : 90_000),
    );
    const stops = [start('a'), start('b')];
    // The first renewal lands at 118 s, in the middle of the second run.
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(seen.runs).toBeGreaterThan(1);
    expect(seen.mostAtOnce).toBe(1);
    const stopped = Promise.all(stops.map((stop) => stop()));
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    await stopped;
  });

  it('says so when it loses the lease, and leaves the new holder alone', async () => {
    const lease = new InMemoryJobLeaseStore();
    const { seen, start } = processes(lease, () => 2 * MINUTE);
    const stop = start('a');
    await vi.advanceTimersByTimeAsync(1);
    // What a machine paused for longer than its lease wakes up to.
    lease.clear();
    await lease.tryAcquire('job', 10 * MINUTE, 'b');
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(seen.errors).toEqual([
      expect.objectContaining({ message: expect.stringMatching(/^job: /) }),
    ]);
    expect(await lease.extend('job', 'b', Date.now())).toBe(true);
    await stop();
  });

  it('skips the run when the lease store fails, and survives a run that throws', async () => {
    const errors: string[] = [];
    let step = 0;
    const lease: JobLeaseStore = {
      extend: async () => true,
      tryAcquire: async () => {
        step += 1;
        if (step === 1) throw new Error('store down');
        return true;
      },
    };
    const run = vi.fn(async () => {
      if (step === 2) throw new Error('run failed');
    });
    const stop = startLeasedInterval({
      jobName: 'job',
      intervalMs: MINUTE,
      runner: { lease },
      runAtStart: true,
      run,
      onError: (err) => errors.push((err as Error).message),
    });
    await vi.advanceTimersByTimeAsync(2 * MINUTE + 1);
    expect(errors).toEqual(['store down', 'run failed']);
    expect(run).toHaveBeenCalledTimes(2);
    await stop();
  });

  it('stops at once when idle, and waits for a run in progress', async () => {
    const { seen, start } = processes(new InMemoryJobLeaseStore(), () => 5_000);
    const stop = start('a');
    const stopped = vi.fn();
    void stop().then(stopped);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(stopped).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(stopped).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(seen.runs).toBe(1);
  });
});
