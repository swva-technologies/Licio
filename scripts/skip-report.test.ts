// SPDX-License-Identifier: AGPL-3.0-or-later
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildTree, removeTree, runCommand } from './gate-fixture-tree.js';
import { EXPECTED_SKIPS, judgeSkips, renderSkips } from './skip-report.js';

const ROOT = resolve(import.meta.dirname, '..');
const ENTRY = { file: 'a.test.ts', name: 'suite > slow', reason: 'a benchmark' };

describe('judgeSkips', () => {
  it('accounts for a listed skip and reports the rest per suite', () => {
    const verdict = judgeSkips(
      [
        { file: 'a.test.ts', name: 'suite > slow one' },
        { file: 'a.test.ts', name: 'suite > fast' },
        { file: 'b.test.ts', name: 'store > reads' },
        { file: 'b.test.ts', name: 'store > writes' },
      ],
      [ENTRY],
    );
    expect(verdict.expected).toEqual(['a.test.ts: a benchmark (1 test)']);
    expect(verdict.unexpected).toEqual(['a.test.ts: suite (1 test)', 'b.test.ts: store (2 tests)']);
    expect(verdict.stale).toEqual([]);
  });

  it('names an entry that no longer skips', () => {
    expect(judgeSkips([], [ENTRY, { file: 'c.test.ts', reason: 'x' }]).stale).toEqual([
      'a.test.ts: suite > slow',
      'c.test.ts',
    ]);
  });
});

describe('renderSkips', () => {
  it('mentions stale entries only where they are judged', () => {
    const verdict = judgeSkips([], [ENTRY]);
    expect(renderSkips(verdict, false)).not.toContain('a.test.ts');
    expect(renderSkips(verdict, true)).toContain('a.test.ts: suite > slow');
    expect(renderSkips(verdict, true)).toContain('None.');
  });
});

describe('EXPECTED_SKIPS', () => {
  it('names tests that exist', () => {
    for (const { file, name } of EXPECTED_SKIPS) {
      expect(existsSync(resolve(ROOT, file)), file).toBe(true);
      const title = name?.split(' > ').at(-1);
      if (title) expect(readFileSync(resolve(ROOT, file), 'utf-8')).toContain(title);
    }
  });
});

describe('the reporter in a real run', () => {
  const PLANTED = 'packages/shared/src/__tests__/planted.test.ts';
  const COMMAND = `vitest run --project shared ${PLANTED} --reporter=./scripts/skip-report.ts`;
  const run = async (env: Readonly<Record<string, string>>) => {
    const tree = buildTree(
      {
        [PLANTED]:
          "import { describe, expect, it } from 'vitest';\n" +
          "describe.skipIf(!process.env['PLANTED_URL'])('planted store', () => {\n" +
          "  it('reads', () => expect(1).toBe(1));\n});\n" +
          "it('runs', () => expect(1).toBe(1));\n",
      },
      ['scripts/', 'packages/', 'vitest', 'package.json', 'tsconfig'],
    );
    try {
      return await runCommand(tree, COMMAND, { GITHUB_STEP_SUMMARY: '', ...env });
    } finally {
      removeTree(tree);
    }
  };

  it('fails on a suite that skipped itself, and names it', async () => {
    const { code, output } = await run({ REFUSE_SILENT_SKIPS: '1' });
    expect(output).toContain(`${PLANTED}: planted store (1 test)`);
    expect(code).not.toBe(0);
  });

  it('lists the same suite without failing a run that is not CI', async () => {
    const { code, output } = await run({ REFUSE_SILENT_SKIPS: '' });
    expect(output).toContain(`${PLANTED}: planted store (1 test)`);
    expect(code).toBe(0);
  });
});
