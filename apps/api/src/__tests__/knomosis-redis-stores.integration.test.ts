// SPDX-License-Identifier: AGPL-3.0-or-later
//
// GATED live-Redis test (WS-L.2.5d): the shared wallet abuse limiter.  Runs
// only when REDIS_URL is set, as it is in CI.  Its keys carry a per-run prefix
// and only those are deleted, because other suites share the database.
import { randomUUID } from 'node:crypto';
import IORedis from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { RedisWalletAbuseLimiter } from '../knomosis/redis-stores.js';

const REDIS_URL = process.env['REDIS_URL'];

describe.skipIf(!REDIS_URL)('RedisWalletAbuseLimiter', () => {
  const redis = new IORedis(REDIS_URL ?? '', { lazyConnect: true });
  const prefix = `test-knomabuse-${randomUUID().slice(0, 8)}:`;
  const windowMs = 60_000;

  afterAll(async () => {
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  it('shares one budget between instances, and keeps each key separate', async () => {
    const now = (): number => 1_000_000;
    const podA = new RedisWalletAbuseLimiter(redis, now, prefix);
    const podB = new RedisWalletAbuseLimiter(redis, now, prefix);
    expect(await podA.hit('link:alice', 2, windowMs)).toBe(true);
    expect(await podB.hit('link:alice', 2, windowMs)).toBe(true);
    expect(await podA.hit('link:alice', 2, windowMs)).toBe(false);
    expect(await podB.hit('link:bob', 2, windowMs)).toBe(true);
  });

  it('never spends the budget on a refused attempt, and frees it as the window slides', async () => {
    let now = 1_000_000;
    const limiter = new RedisWalletAbuseLimiter(redis, () => now, prefix);
    expect(await limiter.hit('unlink:alice', 1, windowMs)).toBe(true);
    now += windowMs - 1;
    // Had this refusal been recorded, the next attempt would still be blocked.
    expect(await limiter.hit('unlink:alice', 1, windowMs)).toBe(false);
    now += 1;
    expect(await limiter.hit('unlink:alice', 1, windowMs)).toBe(true);
  });

  it('refuses the attempt when Redis cannot give it the count', async () => {
    // Redis answers the ZCARD inside the MULTI with an error and resolves the
    // rest: the key holds a string, so no sorted-set command can read it.
    await redis.set(`${prefix}link:broken`, 'not a sorted set');
    const limiter = new RedisWalletAbuseLimiter(redis, () => 1_000_000, prefix);
    await expect(limiter.hit('link:broken', 2, windowMs)).rejects.toThrow(/count/);
  });
});
