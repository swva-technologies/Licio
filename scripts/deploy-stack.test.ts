// SPDX-License-Identifier: AGPL-3.0-or-later
//
// OB.1: what the production stack promises that starting it does not show.
// CI's Production Stack job starts it for real.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import { HSTS_HEADER, SECURITY_HEADERS } from '../packages/shared/src/security/response-headers.js';
import { edgeHeadersSnippet } from './generate-edge-headers.js';

const ROOT = resolve(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf-8');

const composeSchema = z.object({
  services: z.record(
    z.string(),
    z.object({
      image: z.string(),
      ports: z.array(z.string()).optional(),
      networks: z.array(z.string()),
      cap_drop: z.array(z.string()),
      security_opt: z.array(z.string()),
      environment: z.record(z.string(), z.string()).optional(),
    }),
  ),
  networks: z.record(z.string(), z.object({ internal: z.boolean().optional() }).nullable()),
});
const production = composeSchema.parse(parse(read('deploy/compose.yml'), { merge: true }));
const development = z
  .object({ services: z.record(z.string(), z.object({ image: z.string() })) })
  .parse(parse(read('docker-compose.yml'), { merge: true }));

describe('the production stack', () => {
  it.each(['postgres', 'redis'])('runs the pinned %s that CI tests on', (name) => {
    expect(production.services[name]?.image).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(production.services[name]?.image).toBe(development.services[name]?.image);
  });

  it('opens a port on the web server only, and gives the data no route out', () => {
    const open = Object.entries(production.services).filter(([, service]) => service.ports);
    expect(open.map(([name]) => name)).toEqual(['web']);
    expect(production.networks['data']?.internal).toBe(true);
    for (const name of ['postgres', 'redis', 'migrate']) {
      expect(production.services[name]?.networks).toEqual(['data']);
    }
    expect(production.services['web']?.networks).toEqual(['edge']);
    // Certificates are issued through 80 and 443, so those stay the defaults.
    const defaults = production.services['web']?.ports?.map((p) =>
      /:-(\d+)\}:(.+)$/.exec(p)?.slice(1),
    );
    expect(defaults).toEqual([
      ['80', '80'],
      ['443', '443'],
      ['443', '443/udp'],
    ]);
  });

  it('runs the background jobs in the worker and not in the API', () => {
    const { api, worker } = production.services;
    expect(api?.environment?.['LICIO_ROLE']).toBe('api');
    // Any other difference would be a setting that only one of them has.
    expect(worker?.environment).toEqual({
      ...api?.environment,
      LICIO_ROLE: 'worker',
      WORKER_ALIVE_FILE: '/tmp/licio-worker-alive',
    });
    expect(worker?.image).toBe(api?.image);
  });

  it('gives no service a privilege it does not name', () => {
    for (const service of Object.values(production.services)) {
      expect(service.cap_drop).toEqual(['ALL']);
      expect(service.security_opt).toContain('no-new-privileges:true');
    }
  });

  it('builds on pinned images and on the Node major of .nvmrc', () => {
    const bases = [...read('deploy/Dockerfile').matchAll(/^FROM (\S+:\S+)/gm)].map((m) => m[1]);
    expect(bases.length).toBeGreaterThan(0);
    for (const base of bases) expect(base).toMatch(/@sha256:[0-9a-f]{64}$/);
    const node = bases.filter((base) => base?.startsWith('node:'));
    expect(new Set(node).size).toBe(1);
    expect(node[0]).toMatch(new RegExp(`^node:${read('.nvmrc').trim()}-`));
  });

  it('holds no secret in a template', () => {
    for (const template of ['deploy/.env.example', 'deploy/api.env.example']) {
      expect(read(template)).not.toMatch(/^#? ?\w*(?:SECRET|PASSWORD|KEY|KEY_ID)\w*=.+$/m);
    }
  });
});

describe('the page at a story address', () => {
  it('goes to the API by the same rule in production and in the browser tests', () => {
    const rule = '^/stories/[0-9A-Fa-f-]{36}(/comments)?';
    expect(read('deploy/Caddyfile')).toContain(`@story path_regexp ${rule}$\n`);
    expect(read('apps/web/vite.config.ts')).toContain(`'${rule}(\\\\?.*)?$'`);
  });

  it('is asked for without the reader’s address or session', () => {
    const story = /\thandle @story \{\n[\s\S]*?\n\t\}/.exec(read('deploy/Caddyfile'))?.[0];
    expect(story).toContain('header_up -X-Forwarded-For');
    expect(story).toContain('header_up -Cookie');
  });
});

describe('the headers of the static site', () => {
  it('are the ones the API sends', () => {
    const snippet = edgeHeadersSnippet();
    const sent = Object.fromEntries(
      [...snippet.matchAll(/^\t(\S+) `(.*)`$/gm)].map((m) => [m[1], m[2]]),
    );
    expect(sent).toEqual({ ...SECURITY_HEADERS, 'Strict-Transport-Security': HSTS_HEADER });
  });
});
