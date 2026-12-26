// SPDX-License-Identifier: AGPL-3.0-or-later
//
// README: axe-core assertions run in every end-to-end page load.  The fixture in
// apps/web/e2e/accessible-test.ts makes that true for a suite that uses its
// `test`; this makes sure that every suite does.

import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const E2E = join(import.meta.dirname, '../apps/web/e2e');
const suites = globSync('**/*.{spec,test}.ts', { cwd: E2E }).sort();

/** What a suite does that would leave a page it loads unchecked. */
function gaps(source: string): string[] {
  const found: string[] = [];
  const fromPlaywright = [
    ...source.matchAll(/import\s+(?!type\b)([^;]*?)\s+from\s+['"]@playwright\/test['"]/g),
  ].map((match) => match[1] ?? '');
  // A default or namespace import carries `test` as well.
  if (fromPlaywright.some((names) => !names.startsWith('{') || /\b(?<!type )test\b/.test(names))) {
    found.push("uses Playwright's own `test`");
  }
  if (!/import\s*\{[^}]*\btest\b[^}]*\}\s*from\s*'\.\/accessible-test\.js'/.test(source)) {
    found.push('does not use the `test` that checks accessibility');
  }
  if (/\.new(?:Context|Page)\(/.test(source) && !/\bexpectAccessible\(/.test(source)) {
    found.push('opens pages of its own and never checks them');
  }
  return found;
}

describe('every end-to-end suite checks the pages it loads for accessibility', () => {
  it('finds the suites', () => {
    expect(suites).toContain('smoke.test.ts');
  });

  it.each(suites)('%s', (suite) => {
    expect(gaps(readFileSync(join(E2E, suite), 'utf8'))).toEqual([]);
  });

  it('notices a suite that does not', () => {
    const ours = "import { expect, test } from './accessible-test.js';\n";
    expect(gaps(ours)).toEqual([]);
    expect(gaps(`import type { Page } from '@playwright/test';\n${ours}`)).toEqual([]);
    expect(gaps("import { expect, test } from '@playwright/test';")).toHaveLength(2);
    expect(gaps(`import { test as base } from '@playwright/test';\n${ours}`)).toHaveLength(1);
    expect(gaps(`import * as pw from '@playwright/test';\n${ours}`)).toHaveLength(1);
    expect(gaps(`${ours}const page = await context.newPage();`)).toHaveLength(1);
  });
});
