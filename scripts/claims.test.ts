// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The claims list, docs/CLAIMS.md (TB.2).  Every line cites evidence that exists,
// every debt has an owner in the plan, and every section of README.md and of SPEC
// §1 to §5 is either cited by a claim or listed as making none.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRegister, ownersInPlan } from './residuals.js';

const ROOT = join(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

const document = read('docs/CLAIMS.md');
const readme = read('README.md');
const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
const register = new Map(loadRegister(ROOT).entries.map((entry) => [entry.id, entry]));
const owners = ownersInPlan(read('docs/planning/23-remediation-plan.md')).add('WS-S');

const claims = document.split('\n').flatMap((line) => {
  if (!line.startsWith('| CL-')) return [];
  const [id = '', claim = '', madeIn = '', layer = '', evidence = ''] = line
    .slice(2, -2)
    .split(' | ');
  return [{ id, claim, madeIn, layer, evidence }];
});

const readmeSections = [...readme.matchAll(/^#{2,3} (.+)$/gm)].map((match) => match[1] ?? '');
const specSections = [...read('docs/SPEC.md').matchAll(/^#{1,2} ([1-5](?:\.\d+)?)\.? /gm)].map(
  (match) => match[1] ?? '',
);

/** The sections a cell or paragraph names, as `README: Title` or `SPEC §1, §2.3`. */
function sectionsIn(text: string): string[] {
  return text.split('; ').flatMap((part) => {
    if (part.startsWith('README: ')) return [part.replace(/\.$/, '')];
    return (part.match(/§[\d.]*\d/g) ?? []).map((section) => `SPEC ${section}`);
  });
}

describe('the claims list', () => {
  it('numbers its lines in order, and never reuses a retired number', () => {
    const paragraph = document.match(/Retired: ([^|]+?)\n\n/)?.[1] ?? '';
    const retired = new Set(paragraph.match(/\bCL-\d{2}\b/g));
    const issued = Array.from(
      { length: claims.length + retired.size },
      (_, index) => `CL-${String(index + 1).padStart(2, '0')}`,
    );
    expect(claims.map(({ id }) => id)).toEqual(issued.filter((id) => !retired.has(id)));
  });

  it.each(claims)('$id cites evidence that exists: $claim', ({ layer, evidence }) => {
    expect(['Gate', 'Measured', 'Designed', 'Debt']).toContain(layer);

    const quoted = [...evidence.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');
    const paths = quoted.filter((text) => text.includes('/'));
    const gates = quoted.filter((text) => /^(check|lint):/.test(text));
    expect(paths.filter((path) => !existsSync(join(ROOT, path)))).toEqual([]);
    expect(gates.filter((gate) => scripts[gate] === undefined)).toEqual([]);

    const units = (evidence.match(/\b(?:WS-S|[A-Z]{2}(?:\.\d+)?)\b/g) ?? []).filter((unit) =>
      owners.has(unit),
    );
    const entries = evidence.match(/\b[A-Z]{3}-\d{3}\b/g) ?? [];
    expect(entries.filter((id) => (register.get(id)?.status ?? 'closed') === 'closed')).toEqual([]);

    if (layer === 'Gate') expect([...paths, ...gates]).not.toEqual([]);
    else expect(units).not.toEqual([]);
    if (layer === 'Debt') expect(entries).not.toEqual([]);
  });

  it('covers every section of the README and of SPEC §1 to §5', () => {
    const silent = document.split('## Sections that make no claim of their own')[1] ?? '';
    const covered = new Set(
      [...claims.map(({ madeIn }) => madeIn), silent.trim()].flatMap(sectionsIn),
    );
    const all = [
      'README: introduction',
      ...readmeSections.map((title) => `README: ${title}`),
      ...specSections.map((section) => `SPEC §${section}`),
    ];
    expect([...covered].sort()).toEqual([...all].sort());
  });

  it('is linked from the top of the README', () => {
    expect(readme.split('\n## ')[0]).toContain('](docs/CLAIMS.md)');
  });
});
