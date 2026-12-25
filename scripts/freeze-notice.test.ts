// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The freeze notice in docs/planning/00-index.md (TB.6).  Its card and unit counts
// come from the planning documents, and each frozen row says what ends the freeze.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PLANNING = join(import.meta.dirname, '..', 'docs', 'planning');
const read = (name: string): string => readFileSync(join(PLANNING, name), 'utf8');

const notice = /^## Frozen work and open work\n[\s\S]*?(?=^---$)/m.exec(read('00-index.md'))?.[0];
const text = (notice ?? '').replaceAll('\n', ' ');

const cards = readdirSync(PLANNING)
  .filter((name) => /^\d\d-.*\.md$/.test(name))
  .flatMap((name) => [...read(name).matchAll(/^\*\*ID:\*\* (WS-[0-9A-U]\.[\w.-]+)/gm)])
  .map((match) => match[1] ?? '');
const frozen = {
  'WS-S,': cards.filter((id) => id.startsWith('WS-S.')),
  'The native Android courier,': cards.filter((id) => id.startsWith('WS-R.15.4')),
  'WS-O,': cards.filter((id) => id.startsWith('WS-O.')),
  'WS-P,': cards.filter((id) => id.startsWith('WS-P.')),
};

describe('the freeze notice', () => {
  it.each(Object.entries(frozen))('%s counts its cards and says what ends it', (name, ids) => {
    const row = notice?.split('\n').find((line) => line.startsWith(`| ${name}`)) ?? '';
    const [, count, , unfreezes = ''] = row.slice(2, -2).split(' | ');
    expect(count).toBe(String(ids.length));
    expect(unfreezes).toMatch(/\S/);
  });

  it('separates the frozen cards from the rest', () => {
    const count = Object.values(frozen).flat().length;
    expect(text).toContain(`hold ${count} of the ~${cards.length} cards`);
    expect(text).toContain(`The other ${cards.length - count} belong`);
  });

  it('counts the open work in units of the remediation plan', () => {
    const units = read('23-remediation-plan.md').match(/^\| [A-Z]{2}\.\d+ \|/gm) ?? [];
    expect(text).toContain(`the ${units.length} units`);
  });
});
