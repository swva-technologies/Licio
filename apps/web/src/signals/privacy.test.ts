// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { buildAggregate } from './aggregate.js';
import {
  assertNoRawEgress,
  PRIVACY_BUCKET,
  resolveCollectionPolicy,
  resolveIdentifier,
} from './privacy.js';

describe('resolveIdentifier', () => {
  it('uses the user id at standard and reduced levels', () => {
    expect(resolveIdentifier('user-1', 'standard')).toBe('user-1');
    expect(resolveIdentifier('user-1', 'reduced')).toBe('user-1');
  });

  it('uses a coarse bucket at minimum privacy', () => {
    expect(resolveIdentifier('user-1', 'minimum')).toBe(PRIVACY_BUCKET);
  });

  it('uses a coarse bucket when there is no user id', () => {
    expect(resolveIdentifier(null, 'standard')).toBe(PRIVACY_BUCKET);
  });
});

describe('resolveCollectionPolicy', () => {
  it('stops collection when personalization is disabled', () => {
    const policy = resolveCollectionPolicy(
      { personalization_enabled: false, privacy_level: 'standard' },
      'user-1',
    );
    expect(policy.collect).toBe(false);
  });

  it('collects with the user id when personalization is on at standard privacy', () => {
    const policy = resolveCollectionPolicy(
      { personalization_enabled: true, privacy_level: 'standard' },
      'user-1',
    );
    expect(policy).toEqual({ collect: true, privacyLevel: 'standard', identifier: 'user-1' });
  });

  it('stops collection for an anonymous session (WS-E: uploads are authenticated)', () => {
    const policy = resolveCollectionPolicy(
      { personalization_enabled: true, privacy_level: 'standard' },
      null,
    );
    expect(policy.collect).toBe(false);
  });
});

describe('assertNoRawEgress', () => {
  const AGGREGATE = buildAggregate({
    storyId: '11111111-1111-4111-8111-111111111111',
    identifier: '99999999-9999-4999-8999-999999999999',
    privacyLevel: 'standard',
    sessionBucketLabel: '2026-06-09T13:00:00.000Z',
    cappedDwellMs: 45_000,
    sourceOpened: true,
    contextOpened: false,
    distinctReplyDepthLevels: 2,
    returnCount: 1,
    now: Date.UTC(2026, 5, 9, 13, 30),
  });

  it('passes a bucketed aggregate', () => {
    expect(() => assertNoRawEgress(AGGREGATE)).not.toThrow();
  });

  // No list of raw-trace names is consulted, so a name nobody thought of fails
  // the same way as an obvious one.
  it.each(['scrollY', 'raw_events', 'duration_ms', 'reading_path', 'x'])(
    'refuses the extra field %s',
    (field) => {
      expect(() => assertNoRawEgress({ ...AGGREGATE, [field]: 1 })).toThrow(/unrecognized/i);
    },
  );

  it.each(Object.keys(AGGREGATE))('refuses an aggregate without %s', (field) => {
    const { [field]: _dropped, ...rest } = AGGREGATE as Record<string, unknown>;
    expect(() => assertNoRawEgress(rest)).toThrow();
  });

  it('refuses a trace carried in a field that is allowed', () => {
    for (const session_bucket of ['10,240,980', '2026-06-09T13:07:41.200Z']) {
      expect(() => assertNoRawEgress({ ...AGGREGATE, session_bucket })).toThrow();
    }
    expect(() =>
      assertNoRawEgress({ ...AGGREGATE, user_id_or_privacy_bucket: 'y=1200' }),
    ).toThrow();
  });

  it('refuses a user id at minimum privacy, and accepts the shared bucket', () => {
    const minimum = { ...AGGREGATE, privacy_level: 'minimum' };
    expect(() => assertNoRawEgress(minimum)).toThrow(/never names the reader/);
    expect(() =>
      assertNoRawEgress({ ...minimum, user_id_or_privacy_bucket: PRIVACY_BUCKET }),
    ).not.toThrow();
  });

  it.each([null, undefined, [], 'aggregate', [AGGREGATE]])('refuses the non-aggregate %j', (v) => {
    expect(() => assertNoRawEgress(v)).toThrow();
  });
});
