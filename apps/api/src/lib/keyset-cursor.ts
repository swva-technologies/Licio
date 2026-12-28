// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The `(timestamp, uuid)` keyset cursor — encoded, decoded and SHAPE-VALIDATED once.
//
// Five queues page this way (the report queue, the appeal queue, the audit trail, the
// integrity-incident queue and the evidence log) and each had written its own decoder:
// base64url in, split on `|`, both parts truthy, done.  Truthy is not a shape.  A cursor
// is a client-supplied string, and the parts go into a store that casts them
// `::timestamptz` and `::uuid` — so `?cursor=` of any two non-empty tokens reached
// Postgres, raised 22P02, and came back as a 500 on a read endpoint.  One of the five
// did validate, which is the strongest evidence that a shape check is what a decoder
// here is FOR, and that per-call-site copies do not all get it.
//
// Two halves, and both are needed.  A decoder here fails SOFT (null means "no position"),
// so nothing underneath a route can turn a mangled link into a cast error.  The route's
// query schema is built from that same decoder with `readableCursorSchema` and answers
// 400, because a caller that is quietly handed page one again appends it again, forever.
import { isoTimestampSchema } from '@licio/shared';
import { z } from 'zod';

const CURSOR_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A decoded keyset position: the sort key and the tie-breaking id. */
export interface KeysetCursor {
  time: string;
  id: string;
}

/** Encode a keyset position for the wire. */
export const encodeKeysetCursor = (time: string, id: string): string =>
  Buffer.from(`${time}|${id}`, 'utf-8').toString('base64url');

/** Whether a decoded id is a well-formed uuid — for the cursor forms that carry an id
 *  WITHOUT a timestamp beside it (the audit trail's legacy form). */
export const isCursorUuid = (id: string): boolean => CURSOR_UUID_RE.test(id);

/** Whether a decoded time is one Postgres will cast.  `Date.parse` is not the bar: V8
 *  reads `1` and `Date#toString()` output, which `::timestamptz` refuses.  Every cursor
 *  here is minted from `Date#toISOString()`, which is what `isoTimestampSchema` admits;
 *  year zero is the one ISO-8601 value that Postgres does not have. */
export const isCursorInstant = (time: string): boolean =>
  isoTimestampSchema.safeParse(time).success && !time.startsWith('0000-');

/** Read a `time<separator>id` position in the clear, or `null` when it is not exactly
 *  that.  Both parts are checked against what the store will cast them to. */
export function parseKeysetPosition(raw: string, separator: '|' | '~' = '|'): KeysetCursor | null {
  const [time, id, ...rest] = raw.split(separator);
  if (time === undefined || id === undefined || rest.length > 0) return null;
  return isCursorInstant(time) && isCursorUuid(id) ? { time, id } : null;
}

/** Decode a keyset position from its base64url wire form, or `null` when the cursor is
 *  absent or not a well-formed one. */
export function decodeKeysetCursor(cursor: string | undefined): KeysetCursor | null {
  if (!cursor) return null;
  return parseKeysetPosition(Buffer.from(cursor, 'base64url').toString('utf-8'));
}

export const MALFORMED_CURSOR =
  'malformed cursor — pass the `next_cursor` from the previous page, or omit it';

/**
 * A cursor a route will actually be able to READ — validated at the boundary.
 *
 * A decoder fails SOFT (null ⇒ no cursor), which is right for the decoder: a
 * route must not 500 on a mangled link. It is wrong as the whole answer, because
 * the caller cannot tell "here is the next page" from "I could not read your
 * cursor, so here is the FIRST page again" — and a client that appends pages then
 * loops on the same first page forever, adding duplicate rows on every scroll.
 * That is not hypothetical: it is what a `?cursor=garbage` did to the §4.2
 * directory list.
 *
 * So the grammar is checked where the request enters, and a cursor that cannot be
 * read is a `400` naming the field. The schema is BUILT from the decoder, so the
 * two cannot drift: what one accepts is what the other can read. A cursor that is
 * well-formed but names a row that has gone is a different case and stays the
 * route's own to answer.
 */
export const readableCursorSchema = (decode: (cursor: string) => unknown) =>
  z
    .string()
    .min(1)
    .max(512)
    .refine((cursor) => decode(cursor) !== null, { message: MALFORMED_CURSOR });

/** The base64url `time|id` cursor. */
export const keysetCursorSchema = readableCursorSchema(decodeKeysetCursor);
