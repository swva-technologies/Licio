// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The trust model, docs/TRUST_MODEL.md (TB.5).  Every table line cites code or an
// open register entry and names the plan unit that changes it, or says why it
// stays; and the Knomosis part describes the version Licio is pinned to.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRegister, ownersInPlan } from './residuals.js';

const ROOT = join(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

const document = read('docs/TRUST_MODEL.md');
const register = new Map(loadRegister(ROOT).entries.map((entry) => [entry.id, entry]));
const owners = ownersInPlan(read('docs/planning/23-remediation-plan.md')).add('WS-S');
const knomosis = document.slice(document.indexOf('## What Knomosis guarantees'));

const lines = document.split('\n').flatMap((line) => {
  if (!line.startsWith('| ') || line.endsWith('| Changes with |')) return [];
  const [subject = '', today = '', changes = ''] = line.slice(2, -2).split(' | ');
  return [{ subject, today, changes }];
});

describe('the trust model', () => {
  it('has lines to check', () => {
    expect(lines.length).toBeGreaterThan(30);
  });

  it.each(lines)('$subject: names what changes it, or why it stays', ({ changes }) => {
    if (/^Stays\. \S/.test(changes) || changes === 'Stays') return;
    // Knomosis units belong to another plan, so only Licio's own are looked up.
    const [own = ''] = changes.split(', through Knomosis ');
    const units = own.split(', ').filter((unit) => unit !== 'frozen');
    expect(units).not.toEqual([]);
    expect(units.filter((unit) => !owners.has(unit))).toEqual([]);
  });

  it.each(lines)('$subject: cites evidence', ({ subject, today }) => {
    // The Knomosis lines rest on its own trust model, linked at the pinned commit.
    if (knomosis.includes(`| ${subject} |`)) return;
    expect(today).toMatch(/`[^`]+\/[^`]+`|\b[A-Z]{3}-\d{3}\b/);
  });

  it('cites only files that exist', () => {
    const paths = [...document.matchAll(/`([^`\s]+\/[^`\s]+)`/g)].map((match) => match[1] ?? '');
    expect(paths.length).toBeGreaterThan(20);
    expect(paths.filter((path) => !existsSync(join(ROOT, path)))).toEqual([]);
  });

  it('cites only register entries that are still debt', () => {
    const cited = document.match(/\b[A-Z]{3}-\d{3}\b/g) ?? [];
    expect(cited.length).toBeGreaterThan(5);
    expect(cited.filter((id) => (register.get(id)?.status ?? 'closed') === 'closed')).toEqual([]);
  });

  it('describes the Knomosis version that Licio is pinned to', () => {
    const pin = JSON.parse(read('apps/api/src/knomosis/pin.config.json')) as {
      gateway_contract_version: string;
      knomosis_commit: string;
    };
    expect(knomosis.replaceAll('\n', ' ')).toContain(`version ${pin.gateway_contract_version},`);
    expect(knomosis).toContain(`/blob/${pin.knomosis_commit}/docs/TRUST_MODEL.md`);
  });

  it('is linked from the README and from SPEC §19', () => {
    expect(read('README.md')).toContain('](docs/TRUST_MODEL.md)');
    const privacy = /^# 19\. [\s\S]*?(?=^# 20\. )/m.exec(read('docs/SPEC.md'))?.[0];
    expect(privacy).toContain('](./TRUST_MODEL.md)');
  });
});
