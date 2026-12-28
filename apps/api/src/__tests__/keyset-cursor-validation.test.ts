// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A MALFORMED CURSOR IS REFUSED.  IT DOES NOT 500, AND IT DOES NOT SERVE PAGE ONE AGAIN.
//
// `?cursor=` is a client-supplied string, and its two parts go into a store that casts
// them `::timestamptz` and `::uuid`.  Three of the five queues that page this way checked
// only that both parts were non-empty, so any two tokens — a truncated cursor, one from a
// different queue, a hand-typed one — reached Postgres, raised 22P02, and came back as a
// 500 on a plain read endpoint.  Two of the five DID validate, which is the whole story:
// the check is what a decoder here is for, and five hand-written copies do not all get it.
//
// The decoder is now one module.  These cases are the shapes that used to get through.
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  isCursorUuid,
  keysetCursorSchema,
  parseKeysetPosition,
} from '../lib/keyset-cursor.js';
import { decodeQueueCursor } from '../moderation/review.js';
import { createV1Routes } from '../routes/v1.js';

const UUID = '3f2b6a10-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const WHEN = '2026-07-30T12:00:00.000Z';

const encodeRaw = (raw: string): string => Buffer.from(raw, 'utf-8').toString('base64url');

describe('the keyset cursor is shape-validated, not just non-empty', () => {
  it('round-trips a well-formed position', () => {
    expect(decodeKeysetCursor(encodeKeysetCursor(WHEN, UUID))).toEqual({ time: WHEN, id: UUID });
  });

  it.each([
    ['absent', undefined],
    ['empty', ''],
    ['one part', encodeRaw(UUID)],
    ['empty time', encodeRaw(`|${UUID}`)],
    ['empty id', encodeRaw(`${WHEN}|`)],
    // Each of these is two non-empty tokens — exactly what the old check accepted.
    ['non-timestamp time', encodeRaw(`yesterday|${UUID}`)],
    // V8's `Date.parse` reads these two; `::timestamptz` does not.
    ['a bare number for the time', encodeRaw(`1|${UUID}`)],
    ['the year zero', encodeRaw(`0000-01-01T00:00:00.000Z|${UUID}`)],
    ['a third part', encodeRaw(`${WHEN}|${UUID}|x`)],
    ['non-uuid id', encodeRaw(`${WHEN}|not-a-uuid`)],
    ['parts swapped', encodeRaw(`${UUID}|${WHEN}`)],
    ['a SQL fragment', encodeRaw(`${WHEN}|') OR 1=1 --`)],
    ['not base64url at all', '!!!!'],
  ])('refuses %s', (_label, cursor) => {
    expect(decodeKeysetCursor(cursor)).toBeNull();
    if (cursor !== undefined) expect(keysetCursorSchema.safeParse(cursor).success).toBe(false);
  });

  it('reads a position in the clear, by its own separator only', () => {
    expect(parseKeysetPosition(`${WHEN}~${UUID}`, '~')).toEqual({ time: WHEN, id: UUID });
    expect(parseKeysetPosition(`${WHEN}|${UUID}`, '~')).toBeNull();
  });

  it('reads both sections of the report queue and the start-of-standard sentinel', () => {
    expect(decodeQueueCursor(encodeRaw(`e|${WHEN}|${UUID}`))).toEqual({
      section: 'e',
      sla: WHEN,
      id: UUID,
    });
    expect(decodeQueueCursor(encodeRaw('s||'))).toEqual({ section: 's', sla: '', id: '' });
    expect(decodeQueueCursor(encodeRaw(`x|${WHEN}|${UUID}`))).toBeNull();
    expect(decodeQueueCursor(encodeRaw(`e||${UUID}`))).toBeNull();
  });

  it('accepts a uuid on its own for the id-only cursor form', () => {
    // The audit trail's legacy cursor carries an exact id whose timestamp is unused, so
    // that form checks the id alone rather than discarding a usable cursor.
    expect(isCursorUuid(UUID)).toBe(true);
    expect(isCursorUuid('not-a-uuid')).toBe(false);
    expect(isCursorUuid('')).toBe(false);
  });
});

describe('every public list refuses a cursor it cannot read', () => {
  it.each([
    '/v1/feed',
    `/v1/rooms/${UUID}/feed`,
    '/v1/rooms',
    `/v1/rooms/${UUID}/threads`,
    '/v1/threads',
    `/v1/threads/${UUID}/contributions?root=${UUID}`,
    `/v1/stories/${UUID}/comments`,
    '/v1/search?q=water',
  ])('%s', async (path) => {
    const app = new Hono().route('/v1', createV1Routes());
    const separator = path.includes('?') ? '&' : '?';
    const res = await app.request(`${path}${separator}cursor=not-a-cursor`);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('cursor');
  });
});
