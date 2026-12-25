// SPDX-License-Identifier: AGPL-3.0-or-later
//
// `check:claims` (TB.7): which phrases it reads as counts, and that each rule
// compares.  The gate as a command is in `gate-fixtures.test.ts`.

import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claimProblems, countProblems, planningCards } from './check-claims.js';

const ROOT = join(import.meta.dirname, '..');
const problems = (text: string): string[] => countProblems('doc.md', text, ROOT);

describe('check:claims', () => {
  it('accepts the documents as they are', () => {
    expect(claimProblems(ROOT)).toEqual([]);
  });

  it.each([
    'jobs',
    'migrations',
    'node/jsdom test projects',
    'atomic tasks',
    'workstreams (WS-0 through WS-Q)',
    'workstreams, and more',
    'invariant services — plus some',
    'supporting families',
    'invariant services',
    'ranking-neutrality tests',
    'SPEC §30.6 pay-to-rank properties',
    'that keep the WS-Q visibility tiers',
    'dedicated CI gates',
    'stores',
  ])('compares "N %s" with the tree', (phrase) => {
    expect(problems(`There are 9999 ${phrase}.`)).toEqual([
      expect.stringMatching(/^doc\.md:1: says 9999, but there are [1-9]\d* /),
    ]);
  });

  it('counts the two workstream ranges apart', () => {
    expect(problems('18 workstreams (WS-0 through WS-Q), 22 workstreams')).toEqual([]);
  });

  it('reads digits, words, separators and approximations alike', () => {
    const cards = planningCards(ROOT).length;
    expect(problems(`~${cards} tasks and Twenty-Two workstreams`)).toEqual([]);
    expect(problems('twenty-three workstreams')).toHaveLength(1);
    expect(problems('1,000,000 migrations')).toHaveLength(1);
  });

  it('follows a phrase over a line break and names the line it starts on', () => {
    expect(problems('First line.\nCI runs 99\njobs.')).toEqual([
      expect.stringMatching(/^doc\.md:2: says 99,/),
    ]);
  });

  it.each([
    '12,061 tests',
    'eleven gated suites',
    '40 HTTP routes',
    'an eight-stage pipeline',
    '≈340 of them',
    '17 skipped',
  ])('refuses "%s", which nothing derives', (phrase) => {
    expect(problems(phrase)).toEqual([expect.stringContaining('nothing derives')]);
  });

  it.each([
    'all three gates',
    'the two attention-ingestion routes',
    'SPEC §30 tests',
    'v4.11 tasks',
    'pnpm 11 and its gates',
    'an 80% gate',
  ])('leaves "%s" alone', (phrase) => {
    expect(problems(phrase)).toEqual([]);
  });
});
