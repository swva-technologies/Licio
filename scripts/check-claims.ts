// SPDX-License-Identifier: AGPL-3.0-or-later
//
// `pnpm check:claims` — a number written in README.md or CLAUDE.md is the number
// the tree gives, and AGENTS.md is CLAUDE.md byte for byte.
//
// Counts of tests, routes, jobs and the like go stale without anybody touching
// the sentence they stand in.  So each counted phrase either has a rule in
// `COUNTS` that derives it, or it is refused: a number nothing can check is
// removed from the document, or gets a rule.  Test totals are in the second
// group, because only a full run with live services knows them.
//
// `COUNTED` lists the things this covers.  Numbers up to three in words are
// prose ("both", "all three") and are not read as counts, and a phrase about
// something else ("three layers", listed in the same sentence) is out of scope.

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { INVARIANT_TYPE_NAMES } from '../packages/invariants/src/types.js';

const DOCUMENTS = ['README.md', 'CLAUDE.md'] as const;
const GUIDE = 'CLAUDE.md';
const TWIN = 'AGENTS.md';

const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const UNITS = (
  'one two three four five six seven eight nine ten eleven twelve thirteen ' +
  'fourteen fifteen sixteen seventeen eighteen nineteen'
).split(' ');
/** The value of every number word this reads: four to ninety-nine. */
const WORDS = new Map<string, number>([
  ...UNITS.map((word, i): [string, number] => [word, i + 1]).slice(3),
  ...TENS.flatMap((ten, t): [string, number][] => [
    [ten, 20 + 10 * t],
    ...UNITS.slice(0, 9).map((unit, u): [string, number] => [`${ten}-${unit}`, 21 + 10 * t + u]),
  ]),
]);

/** One number, in digits or words, and not part of a version, path or section. */
const NUMBER = `(?<![\\w.§/-])[≈~]?(?<n>\\d[\\d,]*|${[...WORDS.keys()]
  .sort((a, b) => b.length - a.length)
  .join('|')})\\+?`;

/** A counted thing, or a figure marked `≈`: that sign says somebody measured it once. */
const COUNTED = new RegExp(
  `≈\\d[\\d,]*|${NUMBER}(?:[\\s-]+(?!(?:and|or|of|in|to|for|the)\\b)[\\w.§/*\`-]+){0,2}?[\\s-]+(?:tests?|suites?|pass(?:ed)?|skip(?:s|ped)?|` +
    'routes?|endpoints?|migrations?|jobs?|gates?|tasks?|cards?|workstreams?|services?|families|' +
    'stages?|stores?|projects?|properties)\\b',
  'gi',
);

const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8');
const occurrences = (text: string, pattern: RegExp): number => [...text.matchAll(pattern)].length;

/** The id of every task card in the numbered planning documents. */
export function planningCards(root: string): string[] {
  const planning = 'docs/planning';
  return readdirSync(join(root, planning))
    .filter((name) => /^\d\d-.*\.md$/.test(name))
    .flatMap((name) => [
      ...read(root, join(planning, name)).matchAll(/^\*\*ID:\*\* (WS-[0-9A-U]\.[\w.-]+)/gm),
    ])
    .map((match) => match[1] ?? '');
}

const workstreams = (root: string): string[] => [
  ...new Set(planningCards(root).map((id) => id.slice(0, 4))),
];

/** The numbered tests of the neutrality suite; `spec` keeps those SPEC §30.6 asks for. */
function neutralityTests(root: string, spec?: boolean): number {
  const suite = read(root, 'apps/api/src/__tests__/ranking-neutrality.test.ts');
  const titles = suite.match(/^describe\('Test \d+ .*$/gm) ?? [];
  return titles.filter((title) => spec === undefined || /WS-I\.3\.1/.test(title) === spec).length;
}

const coreInvariants = (root: string): number =>
  occurrences(read(root, 'docs/SPEC.md'), /^# \d+\. Core invariant \d+:/gm);

interface Count {
  readonly what: string;
  /** What follows the number.  Order matters: the first rule that fits decides. */
  readonly phrase: RegExp;
  readonly derive: (root: string) => number;
}

const COUNTS: readonly Count[] = [
  {
    what: 'jobs in .github/workflows/ci.yml',
    phrase: /^ jobs\b/,
    derive: (root) => {
      const workflow = parse(read(root, '.github/workflows/ci.yml')) as { jobs: object };
      return Object.keys(workflow.jobs).length;
    },
  },
  {
    what: 'migrations in packages/db/drizzle',
    phrase: /^ migrations\b/,
    derive: (root) =>
      readdirSync(join(root, 'packages/db/drizzle')).filter((name) => name.endsWith('.sql')).length,
  },
  {
    what: 'projects in vitest.config.ts',
    phrase: /^ (?:node\/jsdom )?test projects\b/,
    derive: (root) => occurrences(read(root, 'vitest.config.ts'), /\.\.\.\w+ProjectTest\b/g),
  },
  {
    what: 'task cards in docs/planning',
    phrase: /^ (?:atomic )?(?:tasks|cards)\b/,
    derive: (root) => planningCards(root).length,
  },
  {
    what: 'workstreams WS-0 to WS-Q with cards in docs/planning',
    phrase: /^ workstreams \(WS-0 through WS-Q\)/,
    derive: (root) => workstreams(root).filter((id) => id <= 'WS-Q').length,
  },
  {
    what: 'workstreams with cards in docs/planning',
    phrase: /^ workstreams\b/,
    derive: (root) => workstreams(root).length,
  },
  {
    what: 'core invariants in docs/SPEC.md, §7 to §11',
    phrase: /^ (?:core )?invariant services — plus\b/,
    derive: coreInvariants,
  },
  {
    what: 'invariant types beyond the core ones',
    phrase: /^ supporting (?:families|invariants)\b/,
    derive: (root) => INVARIANT_TYPE_NAMES.length - coreInvariants(root),
  },
  {
    what: 'invariant types in @licio/invariants',
    phrase: /^ invariant services\b/,
    derive: () => INVARIANT_TYPE_NAMES.length,
  },
  {
    what: 'numbered tests in ranking-neutrality.test.ts',
    phrase: /^ ranking-neutrality tests\b/,
    derive: (root) => neutralityTests(root),
  },
  {
    what: 'neutrality tests that carry a WS-I.3.1 id',
    phrase: /^ SPEC §30\.6 pay-to-rank properties\b/,
    derive: (root) => neutralityTests(root, true),
  },
  {
    what: 'neutrality tests without a WS-I.3.1 id',
    phrase: /^ that keep the WS-Q visibility tiers\b/,
    derive: (root) => neutralityTests(root, false),
  },
  {
    what: 'WS-S.1.5 gates in scripts/',
    phrase: /^ dedicated CI gates\b/,
    derive: (root) =>
      readdirSync(join(root, 'scripts')).filter(
        (name) =>
          /^check-.*(?<!\.test)\.ts$/.test(name) &&
          /^\/\/ WS-S\.1\.5 — `check:/m.test(read(root, join('scripts', name))),
      ).length,
  },
  {
    what: 'stores in apps/web/src/stores',
    phrase: /^ stores\b/,
    derive: (root) =>
      readdirSync(join(root, 'apps/web/src/stores')).filter(
        (name) =>
          /(?<!\.test)\.ts$/.test(name) &&
          read(root, join('apps/web/src/stores', name)).includes("from 'zustand'"),
      ).length,
  },
];

/** Every counted phrase of `text` that is wrong, or that nothing can check. */
export function countProblems(path: string, text: string, root: string): string[] {
  // Same length as `text`, so an offset still finds its line; a phrase may wrap.
  const flat = text.replaceAll('\n', ' ');
  const problems: string[] = [];
  const report = (offset: number, problem: string): void => {
    problems.push(`${path}:${text.slice(0, offset).split('\n').length}: ${problem}`);
  };

  const ruled = new Set<number>();
  for (const { index, 0: number, groups } of flat.matchAll(new RegExp(`${NUMBER}(?=\\s)`, 'gi'))) {
    const rest = flat.slice(index + number.length, index + number.length + 200);
    const rule = COUNTS.find(({ phrase }) => phrase.test(rest.replace(/\s+/g, ' ')));
    if (rule === undefined) continue;
    ruled.add(index);
    const written = groups?.['n']?.toLowerCase() ?? '';
    const stated = WORDS.get(written) ?? Number(written.replaceAll(',', ''));
    const derived = rule.derive(root);
    if (stated !== derived) report(index, `says ${number}, but there are ${derived} ${rule.what}`);
  }
  for (const { index, 0: phrase } of flat.matchAll(COUNTED)) {
    if (ruled.has(index)) continue;
    report(
      index,
      `nothing derives "${phrase.replace(/\s+/g, ' ')}"; remove the count or add a rule`,
    );
  }
  return problems;
}

/** Every problem in the documents of the repository at `root`. */
export function claimProblems(root: string): string[] {
  const problems = DOCUMENTS.flatMap((path) => countProblems(path, read(root, path), root));
  if (read(root, GUIDE) !== read(root, TWIN)) problems.push(`${TWIN} is not a copy of ${GUIDE}`);
  return problems;
}

function main(): void {
  const problems = claimProblems(resolve(import.meta.dirname, '..'));
  if (problems.length > 0) {
    console.error('check:claims FAILED:');
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(`check:claims: every count in ${DOCUMENTS.join(' and ')} matches the tree. OK`);
}

// Run as a script, but stay importable by the unit test.
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main();
}
