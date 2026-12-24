// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The workstream status table in CLAUDE.md (TB.1).  Every row uses the status
// vocabulary and cites a test, a gate or an open register entry that exists, and
// README.md states the same status for the same workstream.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRegister } from './residuals.js';

const ROOT = join(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

const STATUSES = new Set(['Proved', 'Real', 'Fake', 'Shadow', 'Frozen', 'Planned']);

/** The table rows of a document whose first cell names a workstream. */
function workstreamRows(markdown: string): { id: string; cells: string[] }[] {
  return markdown.split('\n').flatMap((line) => {
    const id = /^\| (WS-[0-9A-Z])\b/.exec(line)?.[1];
    if (id === undefined) return [];
    return [{ id, cells: line.slice(2, -2).split(' | ') }];
  });
}

const guide = workstreamRows(read('CLAUDE.md'));
const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
const register = new Map(loadRegister(ROOT).entries.map((entry) => [entry.id, entry.status]));

describe('the workstream status table', () => {
  it('has one row for each workstream, WS-0 and WS-A to WS-U', () => {
    const letters = Array.from({ length: 21 }, (_, i) => `WS-${String.fromCharCode(65 + i)}`);
    expect(guide.map((row) => row.id)).toEqual(['WS-0', ...letters]);
  });

  it.each(guide)('$id uses the vocabulary and cites evidence that exists', ({ cells }) => {
    const [, , status = '', evidence = ''] = cells;
    for (const part of status.split('; ')) {
      expect(STATUSES).toContain(part.split(':')[0]);
    }

    const quoted = [...evidence.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');
    const paths = quoted.filter((text) => /\.(ts|md|yml)$/.test(text));
    const gates = quoted.filter((text) => text.startsWith('check:'));
    const entries = evidence.match(/\b(?:JUL|DEC|EXT)-\d{3}\b/g) ?? [];

    expect(paths.filter((path) => !existsSync(join(ROOT, path)))).toEqual([]);
    expect(gates.filter((gate) => scripts[gate] === undefined)).toEqual([]);
    expect(entries.filter((id) => (register.get(id) ?? 'closed') === 'closed')).toEqual([]);

    const tests = paths.filter((path) => /\.(test|spec)\.ts$/.test(path));
    const planned = status === 'Planned' ? paths : [];
    expect([...tests, ...gates, ...entries, ...planned]).not.toEqual([]);
  });

  it('is what README.md says', () => {
    const readme = workstreamRows(read('README.md'));
    expect(readme.map(({ id, cells }) => [id, cells[1]])).toEqual(
      guide.map(({ id, cells }) => [id, cells[2]]),
    );
  });
});
