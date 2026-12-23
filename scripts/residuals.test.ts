// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Failing fixtures for `check:residuals`: each rule rejects a register that
// breaks it.  The control entry passes, so no fixture fails for another reason.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { ownersInPlan, readRegister, renderRegister } from './residuals.js';

const PLAN = '| Unit | Work |\n|---|---|\n| CR.1 | Something |\n';
const GOOD = {
  id: 'JUL-001',
  source: 'fixture',
  severity: 'high',
  status: 'open',
  owner: 'CR.1',
  title: 'A finding',
  evidence: [{ path: 'code.ts', contains: 'await perRowQuery(' }],
};

let root = '';
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'residuals-'));
  writeFileSync(join(root, 'code.ts'), 'for (const r of rows) await perRowQuery(r);\n');
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const problemsFor = (...entries: object[]) =>
  readRegister(stringify({ entries }), PLAN, root).problems;
const without = (key: keyof typeof GOOD) => {
  const { [key]: _dropped, ...rest } = GOOD;
  return rest;
};

describe('check:residuals', () => {
  it('accepts a complete entry (the control)', () => {
    expect(problemsFor(GOOD)).toEqual([]);
  });

  it.each(['status', 'evidence', 'severity', 'owner'] as const)(
    'rejects an entry with no %s',
    (key) => {
      expect(problemsFor(without(key)).join()).toContain(`entries.0.${key}`);
    },
  );

  it('rejects an empty evidence list and an unfalsifiable string', () => {
    expect(problemsFor({ ...GOOD, evidence: [] })).toHaveLength(1);
    expect(
      problemsFor({ ...GOOD, evidence: [{ path: 'code.ts', contains: '  r  ' }] }),
    ).toHaveLength(1);
  });

  it('rejects evidence whose string has left the file, so a fix forces an update', () => {
    const stale = { ...GOOD, evidence: [{ path: 'code.ts', contains: 'await batchedQuery(' }] };
    expect(problemsFor(stale)[0]).toContain('no longer in code.ts');
  });

  it('rejects a missing file, a path outside the repository, and the register itself', () => {
    const at = (path: string) =>
      problemsFor({ ...GOOD, evidence: [{ path, contains: 'anything' }] })[0];
    expect(at('gone.ts')).toContain('does not exist');
    expect(at('.')).toContain('does not exist');
    expect(at('../outside.ts')).toContain('leaves the repository');
    expect(at('docs/planning/residuals.yaml')).toContain('register itself');
  });

  it('rejects an owner the plan does not define, and a duplicate id', () => {
    expect(problemsFor({ ...GOOD, owner: 'CR.9' })[0]).toContain('CR.9');
    expect(problemsFor(GOOD, GOOD)).toEqual(['JUL-001: duplicate id']);
  });

  it.each(['partial', 'accepted'])('requires a note on a %s entry', (status) => {
    expect(problemsFor({ ...GOOD, status })).toHaveLength(1);
    expect(problemsFor({ ...GOOD, status, note: 'What remains.' })).toEqual([]);
  });

  it('rejects an unknown key and text that is not YAML', () => {
    expect(problemsFor({ ...GOOD, sevrity: 'low' })).toHaveLength(1);
    expect(readRegister('entries: [', PLAN, root).problems[0]).toContain('not valid YAML');
  });

  it('reads units and workstreams from the plan, and nothing else', () => {
    expect([...ownersInPlan(PLAN)].sort()).toEqual(['CR', 'CR.1']);
  });

  it('renders open entries before closed ones and escapes table pipes', () => {
    const { entries } = readRegister(
      stringify({
        entries: [
          { ...GOOD, id: 'JUL-002', status: 'closed' },
          { ...GOOD, title: 'a | b' },
        ],
      }),
      PLAN,
      root,
    );
    const text = renderRegister(entries);
    expect(text.indexOf('JUL-001')).toBeLessThan(text.indexOf('JUL-002'));
    expect(text).toContain('a \\| b');
  });
});
