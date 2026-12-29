// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import IORedis from 'ioredis';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  type CounterStore,
  InMemoryCounterStore,
  RedisCounterStore,
  SharedCounters,
  startPublishingCounters,
} from '../lib/shared-counters.js';

function twoProcesses(store: CounterStore) {
  const make = () => Object.assign(new SharedCounters('jobs'), { store });
  return { api: make(), worker: make() };
}

describe('shared counters', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the API what the worker counted, a minute later or once it stops', async () => {
    vi.useFakeTimers();
    const { api, worker } = twoProcesses(new InMemoryCounterStore());
    const stop = startPublishingCounters([worker], () => {});
    api.increment('seen');
    worker.increment('seen', 2);
    expect(await api.snapshot()).toEqual({ seen: 1 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await api.snapshot()).toEqual({ seen: 3 });
    worker.increment('archived');
    await stop();
    expect(await api.snapshot()).toEqual({ seen: 3, archived: 1 });
    // Each process still knows its own share.
    expect([api.counter('seen'), worker.counter('seen')]).toEqual([1, 2]);
  });

  it('loses nothing while the store is down', async () => {
    const store = new InMemoryCounterStore();
    const { worker } = twoProcesses(store);
    worker.increment('seen');
    const down = vi.spyOn(store, 'add').mockImplementationOnce(async () => {
      worker.increment('seen'); // counted while the write was under way
      throw new Error('store down');
    });
    const errors: unknown[] = [];
    const stop = startPublishingCounters([worker], (err) => errors.push(err));
    await stop();
    expect(errors).toHaveLength(1);
    expect(await worker.snapshot()).toEqual({ seen: 2 });
    expect(down).toHaveBeenCalledTimes(2);
  });
});

const REDIS_URL = process.env['REDIS_URL'];

describe.skipIf(!REDIS_URL)('shared counters in Redis', () => {
  const redis = new IORedis(REDIS_URL ?? '', { lazyConnect: true });
  const prefix = `it${randomUUID().slice(0, 8)}:`;
  afterAll(async () => {
    await redis.del(`${prefix}jobs`);
    redis.disconnect();
  });

  it('adds up two processes that publish at once', async () => {
    const { api, worker } = twoProcesses(new RedisCounterStore(redis, prefix));
    expect(await api.snapshot()).toEqual({});
    api.increment('seen', 2);
    worker.increment('seen', 3);
    worker.increment('lifecycle.active->archived');
    await Promise.all([api.publish(), worker.publish()]);
    expect(await api.snapshot()).toEqual({ seen: 5, 'lifecycle.active->archived': 1 });
  });
});
