// SPDX-License-Identifier: AGPL-3.0-or-later
//
// SG.7: a Vitest reporter that names every skipped test.
//
// A gated suite skips itself when its service is absent, and the run stays
// green.  The only trace is a number in the last line, so CI could lose its
// database and go on passing.  This reporter lists each skip with its reason,
// in the output and in the GitHub run summary.  Under `REFUSE_SILENT_SKIPS=1`,
// which the CI test job sets, a skip that EXPECTED_SKIPS does not name fails the
// run, and so does an entry there that no longer skips.
import { appendFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { Reporter, TestModule, TestRunEndReason, Vitest } from 'vitest/node';

const ROOT = resolve(import.meta.dirname, '..');

export interface ExpectedSkip {
  /** Repository path of the test file. */
  readonly file: string;
  /** What the full test name starts with; the whole file when absent. */
  readonly name?: string;
  readonly reason: string;
}

const PERF = 'a benchmark, run on request with RUN_PERF=1';

/** Everything that skips in a CI run with both services up. */
export const EXPECTED_SKIPS: readonly ExpectedSkip[] = [
  { file: 'packages/invariants/src/__tests__/performance.test.ts', reason: PERF },
  { file: 'apps/api/src/__tests__/ingestion-performance.test.ts', reason: PERF },
  { file: 'apps/api/src/__tests__/ranking-performance.test.ts', reason: PERF },
  {
    file: 'apps/api/src/events/__tests__/redis-event-stores.integration.test.ts',
    name: 'Redis event-pipeline adapters integration (WS-E) > replay nonces (WS-E.1.3b) > meets the WS-E.1.3b nonce-check latency budget',
    reason: PERF,
  },
  {
    file: 'apps/api/src/__tests__/knomosis-gateway-contract.test.ts',
    reason: 'needs the gateway binary, which the Knomosis Contract job builds and tests',
  },
  {
    file: 'apps/api/src/__tests__/jury-live.test.ts',
    reason: 'needs the whole Knomosis system, and is run by hand when the pin moves',
  },
];

export interface SkippedTest {
  readonly file: string;
  readonly name: string;
}

export interface SkipVerdict {
  /** Skips an entry accounts for, one line per file and reason. */
  readonly expected: readonly string[];
  /** Skips nothing accounts for, one line per file. */
  readonly unexpected: readonly string[];
  /** Entries that matched no skip. */
  readonly stale: readonly string[];
}

/** Count the lines and keep the order they first appeared in. */
function counted(lines: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return [...counts].map(([line, n]) => `${line} (${n} ${n === 1 ? 'test' : 'tests'})`);
}

export function judgeSkips(
  skipped: readonly SkippedTest[],
  entries: readonly ExpectedSkip[] = EXPECTED_SKIPS,
): SkipVerdict {
  const used = new Set<ExpectedSkip>();
  const expected: string[] = [];
  const unexpected: string[] = [];
  for (const test of skipped) {
    const entry = entries.find(
      ({ file, name }) => file === test.file && test.name.startsWith(name ?? ''),
    );
    if (entry) {
      used.add(entry);
      expected.push(`${test.file}: ${entry.reason}`);
    } else {
      // The suite, not each test: a missing service skips hundreds at once.
      unexpected.push(`${test.file}: ${test.name.split(' > ')[0]}`);
    }
  }
  return {
    expected: counted(expected),
    unexpected: counted(unexpected),
    stale: entries
      .filter((entry) => !used.has(entry))
      .map(({ file, name }) => (name ? `${file}: ${name}` : file)),
  };
}

/** The report as Markdown, which also reads well enough in a terminal. */
export function renderSkips(verdict: SkipVerdict, strict: boolean): string {
  const section = (title: string, lines: readonly string[]): string[] =>
    lines.length === 0 ? [] : ['', title, '', ...lines.map((line) => `- ${line}`)];
  const none = verdict.expected.length + verdict.unexpected.length === 0;
  return [
    '### Skipped tests',
    ...(none ? ['', 'None.'] : []),
    ...section(
      strict
        ? '**Skipped without a listed reason. This fails the run:**'
        : 'Not run here. CI runs these, with PostgreSQL and Redis up:',
      verdict.unexpected,
    ),
    // A partial or local run says nothing about whether an entry is stale.
    ...(strict
      ? section(
          '**Listed in `EXPECTED_SKIPS` but not skipped. This fails the run:**',
          verdict.stale,
        )
      : []),
    ...section('Expected:', verdict.expected),
    '',
  ].join('\n');
}

export default class SkipReport implements Reporter {
  private filtered = false;

  onInit(vitest: Vitest): void {
    // `-t` marks every test it leaves out as skipped.
    this.filtered = vitest.config.testNamePattern !== undefined;
  }

  onTestRunEnd(
    modules: readonly TestModule[],
    _errors: readonly unknown[],
    reason: TestRunEndReason,
  ): void {
    if (reason === 'interrupted') return;
    const strict = process.env['REFUSE_SILENT_SKIPS'] === '1';
    if (this.filtered && !strict) return;
    const skipped = modules.flatMap((module) =>
      [...module.children.allTests('skipped')].map((test) => ({
        file: relative(ROOT, module.moduleId),
        name: test.fullName,
      })),
    );
    const verdict = judgeSkips(skipped);
    if (!strict && skipped.length === 0) return;
    const report = renderSkips(verdict, strict);
    process.stdout.write(`\n${report}\n`);
    const summary = process.env['GITHUB_STEP_SUMMARY'];
    if (summary) appendFileSync(summary, `${report}\n`);
    if (strict && verdict.unexpected.length + verdict.stale.length > 0) process.exitCode = 1;
  }
}
