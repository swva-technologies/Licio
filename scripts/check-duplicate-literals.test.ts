// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { findDuplicateLiterals, isScanned } from './check-duplicate-literals.js';
import { withParsedSources } from './ts-source.js';

const scan = (files: Record<string, string>) =>
  withParsedSources(
    Object.entries(files).map(([path, content]) => ({ path, content })),
    findDuplicateLiterals,
  );

describe('lists', () => {
  it('reports a list spelled in two files, with both lines', () => {
    const [finding, ...rest] = scan({
      'a.ts': `export const A_STATES = ['open', 'held', 'done', 'gone'] as const;`,
      'b.ts': `\nconst schema = z.enum(['open', 'held', 'done', 'gone']);`,
    });
    expect(rest).toEqual([]);
    expect(finding?.what).toBe('[done, gone, held, open]');
    expect(finding?.sites).toEqual([
      { file: 'a.ts', line: 1 },
      { file: 'b.ts', line: 2 },
    ]);
  });

  it('reports a reordered copy, and a copy in the same file', () => {
    expect(
      scan({ 'a.ts': `f(['a', 'b', 'c', 'd']);\ng(new Set(['d', 'c', 'b', 'a']));` }),
    ).toHaveLength(1);
  });

  it('leaves alone short lists, different lists and lists that are not all strings', () => {
    expect(
      scan({
        'a.ts': `f(['a', 'b', 'c']); f(['a', 'b', 'c', 'd']); f(['a', 'b', 'c', x]);`,
        'b.ts': `f(['a', 'b', 'c']); f(['a', 'b', 'c', 'e']); f(['a', 'b', 'c', x]);`,
      }),
    ).toEqual([]);
  });

  it('ignores a list inside a comment or a string', () => {
    expect(
      scan({
        'a.ts': `f(['a', 'b', 'c', 'd']);`,
        'b.ts': `// ['a', 'b', 'c', 'd']\nconst s = "['a', 'b', 'c', 'd']";`,
      }),
    ).toEqual([]);
  });
});

describe('constants', () => {
  it.each([
    ['a number, however it is grouped', '1_024', '1024'],
    ['arithmetic', '8 * 1024', '8 * 1_024'],
    ['a string', `'licio'`, `"licio"`],
    ['a pattern', '/^a+$/', '/^a+$/'],
    ['a short set', `new Set(['a', 'b'])`, `['b', 'a'] as const`],
  ])('reports a private copy of an exported constant: %s', (_name, first, second) => {
    const findings = scan({
      'a.ts': `export const MAX_ITEMS = ${first};`,
      'b.ts': `const MAX_ITEMS = ${second};`,
    });
    expect(findings.map((finding) => finding.what)).toEqual(['MAX_ITEMS']);
  });

  it('leaves alone different values, private pairs and computed values', () => {
    expect(
      scan({
        'a.ts': `export const MAX_ITEMS = 1; const DAY_MS = 2; export const API_BASE = f();`,
        'b.ts': `const MAX_ITEMS = 2; const DAY_MS = 2; const API_BASE = f();`,
      }),
    ).toEqual([]);
  });
});

describe('the reason marker', () => {
  const original = `export const A_STATES = ['a', 'b', 'c', 'd'];`;

  it('accepts a copy with a reason directly above it', () => {
    expect(
      scan({
        'a.ts': original,
        'b.ts': `// duplicate-literal: a separate scale\n// that happens to match.\nconst B_STATES = ['a', 'b', 'c', 'd'];`,
      }),
    ).toEqual([]);
  });

  it.each([
    ['no reason', `// duplicate-literal:\nf(['a', 'b', 'c', 'd']);`],
    ['a gap', `// duplicate-literal: because\n\nf(['a', 'b', 'c', 'd']);`],
  ])('refuses a marker with %s', (_name, content) => {
    expect(scan({ 'a.ts': original, 'b.ts': content })).toHaveLength(1);
  });

  it('exempts only the marked copy', () => {
    expect(
      scan({
        'a.ts': original,
        'b.ts': `// duplicate-literal: because\nf(['a', 'b', 'c', 'd']);`,
        'c.ts': `f(['a', 'b', 'c', 'd']);`,
      })[0]?.sites.map((site) => site.file),
    ).toEqual(['a.ts', 'c.ts']);
  });
});

describe('scope', () => {
  it.each([
    ['apps/api/src/index.ts', true],
    ['scripts/check-policy.ts', true],
    ['apps/web/src/lib/api.test.ts', false],
    ['apps/web/e2e/feed.spec.ts', false],
    ['packages/shared/src/__tests__/a.ts', false],
    ['packages/db/src/schema/room.ts', false],
    ['packages/db/src/isolation.ts', true],
  ])('%s is scanned: %s', (path, expected) => {
    expect(isScanned(path)).toBe(expected);
  });
});
