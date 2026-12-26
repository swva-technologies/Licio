// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reading one command's reply out of a Redis MULTI.
//
// `exec()` RESOLVES when a single command inside the transaction fails: that
// command's slot is `[error, undefined]` and nothing is thrown.  A limiter that
// reads the missing count as zero therefore admits every attempt for as long as
// the fault lasts, which is when its limit matters most.

/** The count that command `index` replied with.  Throws when it did not reply
 *  with one, so an unreadable count can never be mistaken for a low one. */
export function readCountReply(
  results: ReadonlyArray<readonly [Error | null, unknown]> | null,
  index: number,
): number {
  const [error, count] = results?.[index] ?? [null, undefined];
  if (typeof count === 'number') return count;
  throw new Error('Redis did not return the count a limit depends on', { cause: error });
}
