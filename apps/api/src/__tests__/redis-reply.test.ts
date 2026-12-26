// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { readCountReply } from '../lib/redis-reply.js';

describe('readCountReply', () => {
  it('returns the count the command replied with, zero included', () => {
    expect(
      readCountReply(
        [
          [null, 'OK'],
          [null, 7],
        ],
        1,
      ),
    ).toBe(7);
    expect(readCountReply([[null, 0]], 0)).toBe(0);
  });

  it('throws, and keeps the cause, when the command failed inside the transaction', () => {
    const cause = new Error('WRONGTYPE');
    expect(() => readCountReply([[cause, undefined]], 0)).toThrow(
      expect.objectContaining({ cause }),
    );
  });

  it.each([
    ['a discarded transaction', null],
    ['a missing reply', []],
    ['a reply that is not a number', [[null, '7'] as const]],
  ])('throws on %s', (_name, results) => {
    expect(() => readCountReply(results, 0)).toThrow(/count/);
  });
});
