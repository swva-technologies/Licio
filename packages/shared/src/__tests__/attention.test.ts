// SPDX-License-Identifier: AGPL-3.0-or-later
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  activeDwellBucket,
  attentionAggregateSchema,
  coherentAttentionItem,
  DWELL_BUCKETS,
  REPLY_DEPTH_BUCKETS,
  RETURN_VISIT_BUCKETS,
  replyDepthBucket,
  returnVisitCountBucket,
  SESSION_BUCKET_WINDOW_MS,
  sessionBucket,
} from '../schemas/attention.js';

describe('activeDwellBucket', () => {
  it('maps representative durations to the expected bucket', () => {
    expect(activeDwellBucket(0)).toBe('none');
    expect(activeDwellBucket(5_000)).toBe('glance');
    expect(activeDwellBucket(10_000)).toBe('short');
    expect(activeDwellBucket(29_999)).toBe('short');
    expect(activeDwellBucket(30_000)).toBe('medium');
    expect(activeDwellBucket(119_999)).toBe('medium');
    expect(activeDwellBucket(120_000)).toBe('long');
    expect(activeDwellBucket(299_999)).toBe('long');
    expect(activeDwellBucket(300_000)).toBe('extended');
  });

  it('collapses NaN and non-positive input to none, Infinity to extended', () => {
    expect(activeDwellBucket(Number.NaN)).toBe('none');
    expect(activeDwellBucket(-1)).toBe('none');
    expect(activeDwellBucket(Number.NEGATIVE_INFINITY)).toBe('none');
    expect(activeDwellBucket(Number.POSITIVE_INFINITY)).toBe('extended');
  });
});

describe('replyDepthBucket', () => {
  it('maps reply-depth counts to depth buckets', () => {
    expect(replyDepthBucket(0)).toBe('none');
    expect(replyDepthBucket(1)).toBe('shallow');
    expect(replyDepthBucket(2)).toBe('moderate');
    expect(replyDepthBucket(3)).toBe('moderate');
    expect(replyDepthBucket(4)).toBe('deep');
    expect(replyDepthBucket(6)).toBe('deep');
  });

  it('floors fractional input and clamps junk to none', () => {
    expect(replyDepthBucket(1.9)).toBe('shallow');
    expect(replyDepthBucket(-3)).toBe('none');
    expect(replyDepthBucket(Number.NaN)).toBe('none');
  });

  it('maps +Infinity to the TOP bucket (monotone), -Infinity to none', () => {
    expect(replyDepthBucket(Number.POSITIVE_INFINITY)).toBe('deep');
    expect(replyDepthBucket(Number.NEGATIVE_INFINITY)).toBe('none');
  });
});

describe('returnVisitCountBucket', () => {
  it('maps genuine return counts to buckets', () => {
    expect(returnVisitCountBucket(0)).toBe('none');
    expect(returnVisitCountBucket(2)).toBe('few');
    expect(returnVisitCountBucket(3)).toBe('several');
    expect(returnVisitCountBucket(5)).toBe('several');
    expect(returnVisitCountBucket(6)).toBe('many');
    expect(returnVisitCountBucket(1000)).toBe('many');
  });

  it('maps +Infinity to the TOP bucket (monotone), NaN/-Infinity to none', () => {
    expect(returnVisitCountBucket(Number.POSITIVE_INFINITY)).toBe('many');
    expect(returnVisitCountBucket(Number.NEGATIVE_INFINITY)).toBe('none');
    expect(returnVisitCountBucket(Number.NaN)).toBe('none');
  });
});

describe('sessionBucket', () => {
  it('floors instants within a window to the same label', () => {
    const windowMs = 3_600_000;
    const base = Date.UTC(2026, 5, 9, 13, 0, 0);
    expect(sessionBucket(base, windowMs)).toBe(sessionBucket(base + 59 * 60_000, windowMs));
    expect(sessionBucket(base, windowMs)).not.toBe(sessionBucket(base + windowMs, windowMs));
  });

  it('produces an ISO label at the window start and tolerates junk input', () => {
    const windowMs = 3_600_000;
    expect(sessionBucket(Date.UTC(2026, 5, 9, 13, 30), windowMs)).toBe('2026-06-09T13:00:00.000Z');
    expect(sessionBucket(Number.NaN)).toBe('1970-01-01T00:00:00.000Z');
    // A non-positive window falls back to the default rather than dividing by 0.
    expect(() => sessionBucket(Date.now(), 0)).not.toThrow();
  });

  it('stays total for extreme finite epochs (clamps to the valid Date range, no throw)', () => {
    // Beyond ±8.64e15 ms, Date#toISOString throws — the clamp keeps it total.
    expect(() => sessionBucket(1e16)).not.toThrow();
    expect(() => sessionBucket(-1e16)).not.toThrow();
    expect(typeof sessionBucket(1e16)).toBe('string');
  });
});

describe('bucketing properties', () => {
  // Every double: NaN, the infinities, -0 and the subnormals are all drawn.
  const anyNumber = fc.double();
  const ordered = fc
    .tuple(fc.double({ noNaN: true }), fc.double({ noNaN: true }))
    .map(([a, b]): [number, number] => (a <= b ? [a, b] : [b, a]));

  describe.each([
    ['activeDwellBucket', activeDwellBucket, DWELL_BUCKETS],
    ['replyDepthBucket', replyDepthBucket, REPLY_DEPTH_BUCKETS],
    ['returnVisitCountBucket', returnVisitCountBucket, RETURN_VISIT_BUCKETS],
  ] as [string, (n: number) => string, readonly string[]][])('%s', (_name, bucket, buckets) => {
    it('is total', async () => {
      await fc.assert(
        fc.property(anyNumber, (n) => buckets.includes(bucket(n))),
        { seed: 1, numRuns: 1000 },
      );
    });

    it('is monotone: a larger input never lands in an earlier bucket', async () => {
      await fc.assert(
        fc.property(
          // Wide draws rarely fall between two boundaries, so small ones join them.
          fc.oneof(
            ordered,
            fc
              .tuple(fc.integer({ min: -5, max: 400_000 }), fc.nat(400_000))
              .map(([a, step]): [number, number] => [a, a + step]),
            fc
              .tuple(fc.integer({ min: -2, max: 12 }), fc.nat(12))
              .map(([a, step]): [number, number] => [a, a + step]),
          ),
          ([low, high]) => buckets.indexOf(bucket(low)) <= buckets.indexOf(bucket(high)),
        ),
        { seed: 2, numRuns: 1000 },
      );
    });
  });

  it('sessionBucket is total for any instant and any window', async () => {
    await fc.assert(
      fc.property(anyNumber, anyNumber, (at, window) =>
        Number.isFinite(Date.parse(sessionBucket(at, window))),
      ),
      { seed: 3, numRuns: 1000 },
    );
  });

  it('sessionBucket labels the start of the window that holds the instant', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 4_102_444_800_000 }), (at) => {
        const start = Date.parse(sessionBucket(at));
        expect(start).toBeLessThanOrEqual(at);
        expect(at - start).toBeLessThan(SESSION_BUCKET_WINDOW_MS);
        // Relabelling a label changes nothing, which the egress schema relies on.
        expect(sessionBucket(start)).toBe(sessionBucket(at));
      }),
      { seed: 4, numRuns: 1000 },
    );
  });
});

describe('attentionAggregateSchema', () => {
  const valid = {
    aggregate_id: '11111111-1111-4111-8111-111111111111',
    user_id_or_privacy_bucket: '22222222-2222-4222-8222-222222222222',
    story_id: '33333333-3333-4333-8333-333333333333',
    session_bucket: '2026-06-09T13:00:00.000Z',
    active_dwell_bucket: 'medium',
    source_opened: true,
    context_opened: false,
    reply_depth_bucket: 'moderate',
    return_visit_count_bucket: 'few',
    privacy_level: 'standard',
    created_at: '2026-06-09T13:45:00.000Z',
  };

  it('accepts a well-formed aggregate with exactly the eleven §22.1 fields', () => {
    const parsed = attentionAggregateSchema.parse(valid);
    expect(Object.keys(parsed)).toHaveLength(11);
  });

  it('rejects an unknown dwell bucket', () => {
    expect(() =>
      attentionAggregateSchema.parse({ ...valid, active_dwell_bucket: 'forever' }),
    ).toThrow();
  });

  it('rejects a raw dwell number leaking into the bucket field', () => {
    expect(() =>
      attentionAggregateSchema.parse({ ...valid, active_dwell_bucket: 240_000 }),
    ).toThrow();
  });

  it('rejects a non-uuid story id', () => {
    expect(() => attentionAggregateSchema.parse({ ...valid, story_id: 'not-a-uuid' })).toThrow();
  });
});

describe('coherentAttentionItem (§25.5 client-aggregates-are-hints gate)', () => {
  it('neutralizes reply-depth traversal claimed with zero active dwell', () => {
    const result = coherentAttentionItem({
      active_dwell_bucket: 'none',
      reply_depth_bucket: 'deep',
      source_opened: false,
    });
    expect(result.item.reply_depth_bucket).toBe('none');
    expect(result.neutralized).toEqual(['reply_depth_without_dwell']);
    // Fields other than the incoherent one are preserved.
    expect(result.item.source_opened).toBe(false);
  });

  it('leaves a coherent item unchanged (same reference, no annotations)', () => {
    const coherent = { active_dwell_bucket: 'medium', reply_depth_bucket: 'deep' } as const;
    const result = coherentAttentionItem(coherent);
    expect(result.item).toBe(coherent);
    expect(result.neutralized).toEqual([]);
    // Traversal with SOME dwell is genuine; never neutralized.
    expect(
      coherentAttentionItem({ active_dwell_bucket: 'glance', reply_depth_bucket: 'shallow' })
        .neutralized,
    ).toEqual([]);
    // Zero-dwell WITHOUT traversal is coherent (instant source click, etc.).
    expect(
      coherentAttentionItem({ active_dwell_bucket: 'none', reply_depth_bucket: 'none' })
        .neutralized,
    ).toEqual([]);
  });
});
