// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Property tests of the LCAP codec over `fast-check`, with a fixed seed per
// property.  The LDC value generator only produces *encodable* values (ASCII/NFC
// text, in-range integers, string-keyed maps) so the round-trip properties
// exercise the codec, not its input guards (those are tested explicitly elsewhere).

import * as fc from 'fast-check';
import type { LdcKey, LdcValue } from '../cbor/types.js';

/** The source a generator draws from. */
export type Draw = fc.GeneratorValue;

const int = (draw: Draw, min: number, max: number): number => draw(fc.integer, { min, max });

const LOWER = 'abcdefghijklmnopqrstuvwxyz';

/** A short ASCII string (always valid UTF-8 and NFC). */
export function genAscii(draw: Draw, maxLen = 6): string {
  const len = int(draw, 0, maxLen);
  let out = '';
  for (let i = 0; i < len; i++) out += LOWER[int(draw, 0, LOWER.length - 1)];
  return out;
}

function genBytes(draw: Draw, maxLen = 8): Uint8Array {
  const len = int(draw, 0, maxLen);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = int(draw, 0, 255);
  return out;
}

/** Generate an encodable LDC value of bounded depth (maps use string keys). */
export function genValue(draw: Draw, depth: number): LdcValue {
  const leaf = ['uint', 'nint', 'tstr', 'bstr', 'bool', 'null'] as const;
  const branch = ['array', 'map'] as const;
  const kind =
    depth > 0 ? draw(fc.constantFrom, ...leaf, ...branch) : draw(fc.constantFrom, ...leaf);
  switch (kind) {
    case 'uint':
      return int(draw, 0, 1_000_000);
    case 'nint':
      return -int(draw, 1, 1_000_000);
    case 'tstr':
      return genAscii(draw);
    case 'bstr':
      return genBytes(draw);
    case 'bool':
      return draw(fc.boolean);
    case 'null':
      return null;
    case 'array': {
      const n = int(draw, 0, 4);
      const arr: LdcValue[] = [];
      for (let i = 0; i < n; i++) arr.push(genValue(draw, depth - 1));
      return arr;
    }
    default: {
      const n = int(draw, 0, 4);
      const keys = new Set<string>();
      while (keys.size < n) keys.add(genAscii(draw) + keys.size);
      const map = new Map<LdcKey, LdcValue>();
      for (const key of keys) map.set(key, genValue(draw, depth - 1));
      return map;
    }
  }
}

function toBig(value: number | bigint): bigint {
  return typeof value === 'bigint' ? value : BigInt(value);
}

/** Structural LDC equality: integers compare by value, maps order-independent. */
export function deepEqualLdc(a: LdcValue, b: LdcValue): boolean {
  if (a instanceof Uint8Array || b instanceof Uint8Array) {
    if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((child, i) => deepEqualLdc(child, b[i] as LdcValue));
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) return false;
    for (const [key, value] of a) {
      if (!b.has(key)) return false;
      if (!deepEqualLdc(value, b.get(key) as LdcValue)) return false;
    }
    return true;
  }
  if (
    (typeof a === 'number' || typeof a === 'bigint') &&
    (typeof b === 'number' || typeof b === 'bigint')
  ) {
    return toBig(a) === toBig(b);
  }
  return a === b;
}

/** Check `predicate` on `runs` generated values.  Must be awaited. */
export async function forAll(
  seed: number,
  runs: number,
  generate: (draw: Draw) => LdcValue,
  predicate: (value: LdcValue) => boolean | string,
): Promise<void> {
  await fc.assert(
    fc.property(fc.gen(), (draw) => {
      const result = predicate(generate(draw));
      if (result !== true) throw new Error(result === false ? 'property violated' : result);
    }),
    { seed, numRuns: runs },
  );
}
