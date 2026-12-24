// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Property tests over `fast-check`.  A property is written as "generate a case,
// then judge it"; the generator draws through the helpers below, so when a case
// fails, fast-check shrinks every draw and reports the smallest failing one.
//
// The seed is fixed per property, which keeps a CI run reproducible.

import * as fc from 'fast-check';

/** The source a generator draws from. */
export type Draw = fc.GeneratorValue;

export const int = (draw: Draw, min: number, max: number): number => draw(fc.integer, { min, max });

/** Any double in [min, max], the endpoints and the subnormals included. */
export const float = (draw: Draw, min: number, max: number): number =>
  draw(fc.double, { min, max, noNaN: true });

export function pick<T>(draw: Draw, values: readonly T[]): T {
  const value = values[int(draw, 0, values.length - 1)];
  if (value === undefined) throw new Error('pick from empty array');
  return value;
}

export const bool = (draw: Draw): boolean => draw(fc.boolean);

/** The members of `values` a coin kept, in order. */
export const someOf = <T>(draw: Draw, values: readonly T[]): T[] => values.filter(() => bool(draw));

/**
 * Check `predicate` on `runs` generated cases.  It returns `true`, or `false`
 * or a sentence saying what broke.  Must be awaited.
 */
export async function forAll<T>(
  seed: number,
  runs: number,
  generate: (draw: Draw) => T,
  predicate: (value: T) => boolean | string,
): Promise<void> {
  await fc.assert(
    fc.property(fc.gen(), (draw) => {
      const value = generate(draw);
      const result = predicate(value);
      if (result === true) return;
      const message = typeof result === 'string' ? result : 'property violated';
      throw new Error(`${message} (value=${JSON.stringify(value)})`);
    }),
    { seed, numRuns: runs },
  );
}
