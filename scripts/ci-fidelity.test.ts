// SPDX-License-Identifier: AGPL-3.0-or-later
//
// SG.7: a gated suite means the same thing on a developer's machine as in CI.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

const ROOT = resolve(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf-8');

const servicesSchema = z.record(z.string(), z.object({ image: z.string().optional() }));
const ciSchema = z.object({
  jobs: z.record(
    z.string(),
    z.object({
      services: servicesSchema.optional(),
      steps: z.array(
        z.object({ run: z.string().optional(), env: z.record(z.string(), z.string()).optional() }),
      ),
    }),
  ),
});

const ci = ciSchema.parse(parse(read('.github/workflows/ci.yml')));
const compose = z
  .object({ services: servicesSchema })
  .parse(parse(read('docker-compose.yml'), { merge: true }));
const jobs = Object.values(ci.jobs);

describe('the gated suites run against one set of servers', () => {
  const services = jobs.flatMap((job) => Object.entries(job.services ?? {}));

  it.each(['postgres', 'redis'])('%s is the same pinned image in CI and in Compose', (name) => {
    const images = services.filter(([key]) => key === name).map(([, service]) => service.image);
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) {
      expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
      expect(image).toBe(compose.services[name]?.image);
    }
  });

  it('the session hook reads both majors from the workflow', () => {
    const hook = read('.claude/hooks/session-start.sh');
    const lookup = /^ci_image_major\(\) \{[\s\S]*?^\}/m.exec(hook)?.[0] ?? '';
    const major = (variable: string): string => {
      const call = new RegExp(`^${variable}="\\$\\((ci_image_major '[^']+')`, 'm').exec(hook)?.[1];
      return execFileSync(
        'bash',
        ['-c', `CI_WORKFLOW=.github/workflows/ci.yml\n${lookup}\n${call}`],
        { cwd: ROOT, encoding: 'utf-8' },
      ).trim();
    };
    expect(major('PG_VERSION')).toBe('16');
    expect(major('REDIS_MAJOR_REQUIRED')).toBe('7');
  });
});

describe('no suite skips itself silently in CI', () => {
  it('the full test run reports skips and refuses one without a reason', () => {
    const full = jobs
      .flatMap((job) => job.steps)
      .filter(({ run }) => run?.startsWith('pnpm test ') === true);
    expect(full).toHaveLength(1);
    expect(full[0]?.run).toContain('--reporter=./scripts/skip-report.ts');
    expect(full[0]?.env?.['REFUSE_SILENT_SKIPS']).toBe('1');
  });
});
