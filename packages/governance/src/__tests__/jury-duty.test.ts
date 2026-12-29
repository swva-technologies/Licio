// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The duty day, clear answers and points of Licio's jurors.
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  clearAnswer,
  dutyDay,
  dutyDayOf,
  jurorPoints,
  lastQuarter,
  OUT_POINTS,
  PRACTICE_JURY,
} from '../jury-duty.js';

const HOUR = 3_600_000;
const seed = 20261228;
const side = fc.constantFrom('payer' as const, 'payee' as const);
const outcome = fc.constantFrom('right' as const, 'wrong' as const);

describe('the duty day', () => {
  it('is open while it is Saturday anywhere', () => {
    // 2026-12-26 was a Saturday.
    const saturday = Date.UTC(2026, 11, 26);
    const day = dutyDay(saturday);
    expect(day.opens).toBe(saturday - 14 * HOUR);
    expect(day.closes).toBe(saturday + 36 * HOUR);
    expect(dutyDay(day.closes - 1)).toEqual(day);
    expect(dutyDay(day.closes)).toEqual(dutyDayOf(day.week + 1));
  });

  it('is always the first one that is not over', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 4e12 }), (now) => {
        const { week, closes } = dutyDay(now);
        expect(closes).toBeGreaterThan(now);
        expect(dutyDayOf(week - 1).closes).toBeLessThanOrEqual(now);
      }),
      { seed },
    );
  });
});

describe('a clear answer', () => {
  it('needs eleven of the first fifteen, whatever comes later', () => {
    fc.assert(
      fc.property(fc.array(side, { maxLength: 40 }), (choices) => {
        const first = choices.slice(0, PRACTICE_JURY);
        const forPayee = first.filter((one) => one === 'payee').length;
        const expected =
          choices.length < 15
            ? null
            : forPayee >= 11
              ? 'payee'
              : forPayee <= 4
                ? 'payer'
                : 'unclear';
        expect(clearAnswer(choices)).toBe(expected);
      }),
      { seed },
    );
  });
});

describe('points', () => {
  it('are never below zero, and a wrong answer never helps', () => {
    fc.assert(
      fc.property(fc.array(outcome), fc.nat(), (outcomes, at) => {
        const points = jurorPoints(outcomes);
        expect(points).toBeGreaterThanOrEqual(0);
        const worse = outcomes.map((one, index) =>
          index === at % outcomes.length ? 'wrong' : one,
        );
        expect(jurorPoints(worse)).toBeGreaterThanOrEqual(points);
      }),
      { seed },
    );
  });

  it('end the place of who is wrong as often as a coin, not of who is rarely wrong', () => {
    const every = (n: number) =>
      Array.from({ length: 104 }, (_, i) =>
        i % n === 0 ? ('wrong' as const) : ('right' as const),
      );
    expect(jurorPoints(every(2))).toBeGreaterThan(OUT_POINTS);
    expect(jurorPoints(every(5))).toBeLessThan(OUT_POINTS / 2);
    expect(jurorPoints(Array.from({ length: 6 }, () => 'wrong' as const))).toBe(OUT_POINTS);
  });
});

it('the last quarter is the three months before this one', () => {
  expect(lastQuarter(Date.UTC(2027, 1, 3))).toEqual({
    from: Date.UTC(2026, 9),
    to: Date.UTC(2027, 0),
  });
});
