// SPDX-License-Identifier: AGPL-3.0-or-later
//
// `pnpm check:residuals` — every residual entry has a status, an owner in the
// plan and evidence that is still in the tree, and the Markdown register
// matches the YAML.  `--write` regenerates the Markdown.  See `residuals.ts`.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadRegister, REGISTER_PATH, RENDERED_PATH } from './residuals.js';

const ROOT = resolve(import.meta.dirname, '..');
const target = resolve(ROOT, RENDERED_PATH);
const { entries, problems, rendered } = loadRegister(ROOT);
const failures = [...problems];

if (failures.length === 0) {
  if (process.argv.includes('--write')) {
    writeFileSync(target, rendered);
  } else if (!existsSync(target) || readFileSync(target, 'utf8') !== rendered) {
    failures.push(`${RENDERED_PATH} is out of date; run \`pnpm check:residuals --write\``);
  }
}

if (failures.length > 0) {
  console.error(`check:residuals FAILED (${REGISTER_PATH}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

const unfinished = entries.filter(({ status }) => status === 'open' || status === 'partial').length;
console.log(`check:residuals: ${entries.length} entries, ${unfinished} open or partial. OK`);
