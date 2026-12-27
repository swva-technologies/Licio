// SPDX-License-Identifier: AGPL-3.0-or-later
//
// `gen:update-manifest` run as a command, in a tree of its own: what it leaves
// behind has to fit together, also when two builds run at once.

import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const REPO = resolve(import.meta.dirname, '..');
const TIMEOUT_MS = 60_000;
let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'licio-manifest-'));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'apps/web/dist/assets'), { recursive: true });
  // The package as it is in the tree: the tests run before anything is built.
  mkdirSync(join(root, 'packages/shared'), { recursive: true });
  symlinkSync(join(REPO, 'packages/shared/src'), join(root, 'packages/shared/dist'));
  for (const file of ['package.json', 'scripts/build-update-manifest.ts']) {
    copyFileSync(join(REPO, file), join(root, file));
  }
  writeFileSync(join(root, 'apps/web/dist/assets/private-p2p-abc.js'), 'export {};\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const run = () =>
  new Promise<{ code: number | null; output: string }>((done) => {
    const child = spawn(
      join(REPO, 'node_modules/.bin/tsx'),
      [join(root, 'scripts/build-update-manifest.ts')],
      {
        env: { PATH: process.env['PATH'], HOME: process.env['HOME'] },
      },
    );
    let output = '';
    child.stdout.on('data', (part) => (output += part));
    child.stderr.on('data', (part) => (output += part));
    child.once('close', (code) => done({ code, output }));
  });

const json = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf-8'));
const KEYS = '.licio-update-keys/dev-keys.json';
const LOG = '.licio-update-log/licio-code-transparency.json';
const LOCK = '.licio-update-log/.lock';

describe('gen:update-manifest', () => {
  it(
    'keeps its keys, private to the user, and adds a leaf for each build',
    async () => {
      expect((await run()).code).toBe(0);
      const keys = json(KEYS);
      expect(statSync(join(root, KEYS)).mode & 0o777).toBe(0o600);
      expect((await run()).code).toBe(0);
      expect(json(KEYS)).toEqual(keys);
      expect(json(LOG).leafHashes).toHaveLength(2);
      expect(existsSync(join(root, LOCK))).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    'signs nothing while another build does, and says how to go on',
    async () => {
      mkdirSync(join(root, '.licio-update-log'));
      writeFileSync(join(root, LOCK), '1\n');
      const { code, output } = await run();
      expect(code).toBe(1);
      expect(output).toContain(LOCK);
      expect(existsSync(join(root, KEYS))).toBe(false);
      expect(existsSync(join(root, 'apps/web/dist/update-manifest.json'))).toBe(false);
      // The lock is the other build's.
      expect(existsSync(join(root, LOCK))).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    'loses no leaf and no key when builds run at once',
    async () => {
      const builds = await Promise.all([run(), run(), run(), run()]);
      const done = builds.filter(({ code }) => code === 0).length;
      expect(done).toBeGreaterThan(0);
      expect(json(LOG).leafHashes).toHaveLength(done);
      const published = json('apps/web/dist/update-channel-keys.json');
      const { signer, log } = json(KEYS);
      expect(published.signerPublicKeys).toEqual([signer.publicRaw]);
      expect(published.logPublicKey).toBe(log.publicRaw);
    },
    TIMEOUT_MS,
  );
});
