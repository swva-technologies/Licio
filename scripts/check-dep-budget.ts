// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

interface PackageJson {
  dependencies?: Record<string, string>;
}

interface Budget {
  workspace: string;
  path: string;
  limit: number;
}

const BUDGETS: Budget[] = [
  { workspace: 'apps/web', path: 'apps/web/package.json', limit: 15 },
  { workspace: 'apps/api', path: 'apps/api/package.json', limit: 20 },
];

/** Every workspace under `root` at or over its production-dependency budget. */
export function findBudgetOverruns(root: string): string[] {
  const errors: string[] = [];

  for (const budget of BUDGETS) {
    const raw = readFileSync(resolve(root, budget.path), 'utf-8');
    const pkg: PackageJson = JSON.parse(raw);
    const deps = pkg.dependencies ?? {};

    const externalDeps = Object.entries(deps).filter(
      ([, version]) => !version.startsWith('workspace:'),
    );

    const count = externalDeps.length;
    const headroom = budget.limit - count;

    console.log(
      `${budget.workspace}: ${count}/${budget.limit} production deps (headroom: ${headroom})`,
    );

    for (const [name] of externalDeps) {
      console.log(`  - ${name}`);
    }

    if (count >= budget.limit) {
      errors.push(
        `${budget.workspace}: ${count} production deps meets or exceeds budget of ${budget.limit}`,
      );
    }
  }

  return errors;
}

function check(): void {
  const errors = findBudgetOverruns(ROOT);
  if (errors.length > 0) {
    console.error('\nDependency budget check FAILED:');
    for (const error of errors) {
      console.error(`  - ${error}`);
    }
    process.exit(1);
  }

  console.log('\nDependency budget check passed.');
}

// Run as a script, but stay importable by the tests.
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  check();
}
