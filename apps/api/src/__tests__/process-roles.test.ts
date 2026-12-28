// SPDX-License-Identifier: AGPL-3.0-or-later
//
// PF.6: what the API and the worker share, and what only one of them does.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startSettingsRefresh } from '../lib/settings-refresh.js';

const SRC = resolve(import.meta.dirname, '..');

describe('background jobs', () => {
  const sources = readdirSync(SRC, { recursive: true, encoding: 'utf-8' })
    .filter((file) => file.endsWith('.ts') && !file.includes('__tests__'))
    .map((file) => ({ file, text: readFileSync(join(SRC, file), 'utf-8') }));
  const started = readFileSync(join(SRC, 'background-jobs.ts'), 'utf-8');

  it('are all started by the one function that only a worker calls', () => {
    const defined = sources.flatMap(({ text }) =>
      [...text.matchAll(/export function (start\w+Scheduler)\(/g)].map((match) => match[1] ?? ''),
    );
    expect(defined.length).toBeGreaterThan(10);
    for (const name of defined) expect(started, name).toContain(`${name}(`);
    const callers = sources.filter(({ text }) => /(?<!function )start\w+Scheduler\(/.test(text));
    expect(callers.map(({ file }) => file)).toEqual(['background-jobs.ts']);
  });

  it('each have a lease of their own', () => {
    const names = sources.flatMap(({ text }) =>
      [...text.matchAll(/_JOB_LEASE = '([^']+)'/g)].map((match) => match[1]),
    );
    expect(names.length).toBeGreaterThan(10);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('settings refresh', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reloads every source each minute; one failure is named and stops no other', async () => {
    vi.useFakeTimers();
    const good = vi.fn(async () => {});
    const failed: string[] = [];
    const stop = startSettingsRefresh(
      {
        bad: async () => {
          throw new Error('database down');
        },
        good,
      },
      (_err, source) => failed.push(source),
    );
    expect(good).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(good).toHaveBeenCalledTimes(2);
    expect(failed).toEqual(['bad', 'bad']);
    await stop();
  });
});
