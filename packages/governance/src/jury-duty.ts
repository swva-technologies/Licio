// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What Licio asks of its jurors (docs/planning/25-deals-and-juries.md, section 7):
// the weekly duty day, when practice answers are clear, and the points that end a
// place.  The ledger knows none of it.

import type { LedgerSide } from '@licio/shared';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

/** 1970-01-02, a Friday, at 10:00 UTC: when Saturday begins in the first time zone. */
const FIRST_OPENING_MS = DAY_MS + 10 * HOUR_MS;
/** Until noon UTC on Sunday: when Saturday ends in the last one. */
const DUTY_MS = 50 * HOUR_MS;

export interface DutyDay {
  /** Its number, counted from 1970. */
  week: number;
  opens: number;
  closes: number;
}

/** The duty day that is open at a time, or else the next one: a Saturday, as long
 *  as it is Saturday anywhere. */
export function dutyDay(now: number): DutyDay {
  const latest = Math.floor((now - FIRST_OPENING_MS) / WEEK_MS);
  const over = now >= FIRST_OPENING_MS + latest * WEEK_MS + DUTY_MS;
  return dutyDayOf(over ? latest + 1 : latest);
}

export function dutyDayOf(week: number): DutyDay {
  const opens = FIRST_OPENING_MS + week * WEEK_MS;
  return { week, opens, closes: opens + DUTY_MS };
}

/** The practice cases of one duty day. */
export const PRACTICE_CASES = 2;
/** The practice cases that somebody answers rightly before they join. */
export const ENTRY_CASES = 3;
/** Who gave a wrong answer to one of them can try again after this. */
export const ENTRY_RETRY_MS = WEEK_MS;
/** Duty days missed one after the other that end a place. */
export const MISSED_DUTY_DAYS = 2;

/** The first answers to a practice case that count, and how many have to agree. */
export const PRACTICE_JURY = 15;
export const CLEAR_ANSWER = 11;

/** What the first jurors agree on, `unclear` if they do not, and null while fewer
 *  have answered. */
export function clearAnswer(choices: readonly LedgerSide[]): LedgerSide | 'unclear' | null {
  if (choices.length < PRACTICE_JURY) return null;
  const forPayee = choices.slice(0, PRACTICE_JURY).filter((one) => one === 'payee').length;
  if (forPayee >= CLEAR_ANSWER) return 'payee';
  return PRACTICE_JURY - forPayee >= CLEAR_ANSWER ? 'payer' : 'unclear';
}

/** Points for an answer against a clear one, and what an answer with it takes off. */
export const WRONG_POINTS = 3;
export const RIGHT_POINTS = 1;
/** A juror with this many is warned, and one with that many loses the place. */
export const WARNING_POINTS = 9;
export const OUT_POINTS = 18;

/** A juror's points after these answers, the oldest first. */
export const jurorPoints = (outcomes: readonly ('right' | 'wrong')[]): number =>
  outcomes.reduce(
    (points, one) => (one === 'wrong' ? points + WRONG_POINTS : Math.max(0, points - RIGHT_POINTS)),
    0,
  );

/** The duty days that a quarter's bonus asks for, and how many may be missed. */
export const BONUS_DUTY_DAYS = 10;
export const BONUS_MISSED_DAYS = 1;

/** The last quarter that is over, as the time it began and the time it ended. */
export function lastQuarter(now: number): { from: number; to: number } {
  const date = new Date(now);
  const month = date.getUTCMonth() - (date.getUTCMonth() % 3);
  return {
    from: Date.UTC(date.getUTCFullYear(), month - 3),
    to: Date.UTC(date.getUTCFullYear(), month),
  };
}
