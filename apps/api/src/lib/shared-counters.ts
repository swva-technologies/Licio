// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Counters that an admin page shows.  The worker counts too and answers no
// request, so each process adds what it counted to one total in Redis: every
// minute, when it stops, and just before it reads the total.
//
// Names and counts only, never a content value or an identity.

import type { Redis } from 'ioredis';
import { type StopJob, startLeasedInterval } from './leased-interval.js';

const PUBLISH_INTERVAL_MS = 60_000;

export interface CounterStore {
  /** Adds every count to its total, or none of them. */
  add(group: string, counts: ReadonlyMap<string, number>): Promise<void>;
  read(group: string): Promise<Record<string, number>>;
}

/** One process, or a test. */
export class InMemoryCounterStore implements CounterStore {
  readonly #groups = new Map<string, Map<string, number>>();

  async add(group: string, counts: ReadonlyMap<string, number>): Promise<void> {
    const totals = this.#groups.get(group) ?? new Map<string, number>();
    for (const [name, by] of counts) totals.set(name, (totals.get(name) ?? 0) + by);
    this.#groups.set(group, totals);
  }

  async read(group: string): Promise<Record<string, number>> {
    return Object.fromEntries(this.#groups.get(group) ?? []);
  }
}

/** One hash per group, with no expiry: the names are a closed set. */
export class RedisCounterStore implements CounterStore {
  readonly #redis: Redis;
  readonly #prefix: string;

  constructor(redis: Redis, prefix = 'counters:') {
    this.#redis = redis;
    this.#prefix = prefix;
  }

  async add(group: string, counts: ReadonlyMap<string, number>): Promise<void> {
    // One script rather than a transaction, whose replies can hide an error.
    await this.#redis.eval(
      `for i = 1, #ARGV, 2 do redis.call('HINCRBY', KEYS[1], ARGV[i], ARGV[i + 1]) end`,
      1,
      `${this.#prefix}${group}`,
      ...[...counts].flat(),
    );
  }

  async read(group: string): Promise<Record<string, number>> {
    const totals = await this.#redis.hgetall(`${this.#prefix}${group}`);
    return Object.fromEntries(Object.entries(totals).map(([name, n]) => [name, Number(n)]));
  }
}

export class SharedCounters {
  readonly #group: string;
  readonly #here = new Map<string, number>();
  #unpublished = new Map<string, number>();
  /** Production boot replaces it (index.ts). */
  store: CounterStore = new InMemoryCounterStore();

  constructor(group: string) {
    this.#group = group;
  }

  increment(name: string, by = 1): void {
    this.#here.set(name, this.counter(name) + by);
    this.#unpublished.set(name, (this.#unpublished.get(name) ?? 0) + by);
  }

  /** What this process counted. */
  counter(name: string): number {
    return this.#here.get(name) ?? 0;
  }

  /** On failure the counts stay here for the next attempt. */
  async publish(): Promise<void> {
    const counts = this.#unpublished;
    if (counts.size === 0) return;
    this.#unpublished = new Map();
    try {
      await this.store.add(this.#group, counts);
    } catch (err) {
      for (const [name, by] of counts) {
        this.#unpublished.set(name, (this.#unpublished.get(name) ?? 0) + by);
      }
      throw err;
    }
  }

  /** What every process counted; another one's last minute may be missing. */
  async snapshot(): Promise<Record<string, number>> {
    await this.publish();
    return this.store.read(this.#group);
  }
}

/** Stopping publishes once more, so stop the work that counts first. */
export function startPublishingCounters(
  all: readonly SharedCounters[],
  onError: (err: unknown) => void,
  intervalMs: number = PUBLISH_INTERVAL_MS,
): StopJob {
  const publishAll = (): Promise<unknown> =>
    Promise.all(all.map((counters) => counters.publish().catch(onError)));
  const stop = startLeasedInterval({
    jobName: 'publish_counters',
    intervalMs,
    runner: undefined, // every process does its own
    runAtStart: false,
    run: publishAll,
    onError,
  });
  return async () => {
    await stop();
    await publishAll();
  };
}
