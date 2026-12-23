// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The gates that walk a TREE, each run against a throwaway one.  A predicate
// test alone cannot see a gate that reads the wrong directory, skips a file it
// should judge, or drops a finding between the scan and the verdict, so every
// case here writes files to disk and asks the gate's own entry point about them.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scheduleTransfer } from '../packages/lcap/src/index.js';
import { measureBundle } from './check-bundle-size.js';
import { findBudgetOverruns } from './check-dep-budget.js';
import { findStaticEdges as findStaticLcapEdges } from './check-lcap-p2p-split.js';
import { findSchedulerViolations } from './check-lcap-scheduler.js';
import { findApplause } from './check-no-applause.js';
import { findStaticEdges as findStaticPrivateEdges } from './check-private-p2p-split.js';
import { findBoundaryViolations } from './check-workspace-deps.js';
import { isLicenseCompatible } from './generate-sbom.js';
import { generateSri } from './generate-sri.js';
import { findSecurityIssues } from './lint-security.js';
import { findInlineCode } from './validate-build.js';

let root = '';

function write(path: string, content: string | Buffer): void {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}
const writeJson = (path: string, value: unknown): void => write(path, JSON.stringify(value));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'licio-gate-'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe('check:workspace-deps', () => {
  const PACKAGES = [
    'shared',
    'db',
    'invariants',
    'ranking',
    'ai-governance',
    'governance',
    'lcap',
    'lcap-p2p',
    'private-p2p',
  ];
  beforeEach(() => {
    for (const name of PACKAGES) {
      writeJson(`packages/${name}/package.json`, { name: `@licio/${name}` });
    }
    for (const app of ['web', 'api']) writeJson(`apps/${app}/package.json`, { name: app });
  });

  it('accepts permitted edges, and ignores packages from outside the workspace', () => {
    writeJson('packages/db/package.json', {
      name: '@licio/db',
      dependencies: { '@licio/shared': 'workspace:*', postgres: '^3.0.0' },
    });
    write('packages/db/src/a.ts', "import { x } from '@licio/shared';");
    expect(findBoundaryViolations(root)).toEqual([]);
  });

  it('rejects a forbidden edge declared in either dependency block', () => {
    writeJson('packages/ranking/package.json', {
      name: '@licio/ranking',
      dependencies: { '@licio/db': 'workspace:*' },
    });
    writeJson('packages/private-p2p/package.json', {
      name: '@licio/private-p2p',
      devDependencies: { '@licio/lcap': 'workspace:*' },
    });
    expect(findBoundaryViolations(root)).toEqual([
      expect.stringContaining('@licio/ranking declares @licio/db in package.json'),
      expect.stringContaining('@licio/private-p2p declares @licio/lcap in package.json'),
    ]);
  });

  it('rejects a forbidden import that package.json never declared, in a nested file', () => {
    write('packages/governance/src/deep/er/x.tsx', "const db = require('@licio/db');");
    expect(findBoundaryViolations(root)).toEqual([
      expect.stringContaining('@licio/governance imports @licio/db in /packages/governance/src/'),
    ]);
  });

  // PRIV-API-RENDEZVOUS-1: the server holds no room key, so it never needs this.
  it('keeps the private-room core out of the server', () => {
    write('apps/api/src/x.ts', "import { v } from '@licio/private-p2p/rendezvous-cap';");
    expect(findBoundaryViolations(root)).toEqual([
      expect.stringContaining('api imports @licio/private-p2p'),
    ]);
  });
});

describe('check:deps', () => {
  const deps = (count: number): Record<string, string> =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`dep-${i}`, '^1.0.0']));

  it('does not count workspace packages', () => {
    writeJson('apps/web/package.json', {
      dependencies: { ...deps(14), '@licio/shared': 'workspace:*' },
    });
    writeJson('apps/api/package.json', {});
    expect(findBudgetOverruns(root)).toEqual([]);
  });

  it('fails a workspace that reaches its budget', () => {
    writeJson('apps/web/package.json', { dependencies: deps(15) });
    writeJson('apps/api/package.json', { dependencies: deps(20) });
    expect(findBudgetOverruns(root)).toEqual([
      'apps/web: 15 production deps meets or exceeds budget of 15',
      'apps/api: 20 production deps meets or exceeds budget of 20',
    ]);
  });
});

describe('check:no-applause', () => {
  it('names the file and line of an affordance in every kind of tree it covers', () => {
    write('apps/web/src/components/Card.tsx', 'const a = 1;\nconst karma = a;\n');
    write('packages/lcap/src/record.ts', 'const likeCount = 3;');
    expect(findApplause(root)).toEqual(
      expect.arrayContaining([
        '/apps/web/src/components/Card.tsx:2: karma score',
        '/packages/lcap/src/record.ts:1: popularity count prop/field',
      ]),
    );
  });

  it('skips prose, tests and build output', () => {
    write('apps/web/src/components/A.tsx', '// never karma\nconst quiet = 1;\n');
    write('apps/web/src/components/A.test.tsx', 'const karma = 1;');
    write('apps/courier/node_modules/x/y.ts', 'const karma = 1;');
    expect(findApplause(root)).toEqual([]);
  });
});

describe('lint:security', () => {
  it.each([
    ['a DOM sink', 'node.innerHTML = payload;'],
    ['a computed DOM sink', "node['innerHTML'] = payload;"],
    ['eval', 'eval(payload);'],
    ['the Function constructor', 'new Function(payload)();'],
    ['a string timer', "setTimeout('run()', 1);"],
    ['a javascript: URL', "const href = 'javascript:alert(1)';"],
  ])('rejects %s', (_name, line) => {
    write('packages/ranking/src/x.ts', `export const ok = 1;\n${line}\n`);
    expect(findSecurityIssues(root)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^\/packages\/ranking\/src\/x\.ts:2: /)]),
    );
  });

  it('accepts ordinary code and leaves tests alone', () => {
    write('apps/web/src/a.ts', 'setTimeout(() => run(), 1);');
    write('apps/web/src/a.test.ts', 'eval(payload);');
    expect(findSecurityIssues(root)).toEqual([]);
  });
});

describe('the code-split gates', () => {
  it.each([
    ['check:lcap-p2p-split', findStaticLcapEdges, '@licio/lcap-p2p'],
    ['check:private-p2p-split', findStaticPrivateEdges, '@licio/private-p2p'],
  ])('%s rejects a static edge and accepts a dynamic one', (_name, find, specifier) => {
    write('apps/web/src/lazy.ts', `const m = await import('${specifier}');`);
    write('apps/web/src/node_modules/x.ts', `import '${specifier}';`);
    expect(find(root)).toEqual([]);
    write('apps/web/src/deep/eager.tsx', `import { x } from '${specifier}';`);
    write('apps/web/src/barrel.ts', `export * from '${specifier}';`);
    write('apps/web/src/side.ts', `import '${specifier}';`);
    expect(find(root).sort()).toEqual([
      expect.stringContaining('/apps/web/src/barrel.ts: static re-export'),
      expect.stringContaining('/apps/web/src/deep/eager.tsx: static value import'),
      expect.stringContaining('/apps/web/src/side.ts: side-effect import'),
    ]);
  });
});

describe('check:lcap-scheduler', () => {
  it('accepts the shipped scheduler', () => {
    expect(findSchedulerViolations(scheduleTransfer)).toEqual([]);
  });

  it('rejects one that places media before control objects', () => {
    const mediaFirst: typeof scheduleTransfer = (candidates, options) => ({
      ...scheduleTransfer(candidates, options),
      order: [...candidates].sort((a, b) => b.priority - a.priority),
    });
    expect(findSchedulerViolations(mediaFirst)).toEqual(
      expect.arrayContaining([expect.stringContaining('[all-media-flood] C0 object')]),
    );
  });

  it('rejects one that places a dependent before its dependency', () => {
    const asGiven: typeof scheduleTransfer = (candidates, options) => ({
      ...scheduleTransfer(candidates, options),
      order: [...candidates],
    });
    expect(findSchedulerViolations(asGiven)).toEqual(
      expect.arrayContaining([expect.stringContaining('[deep-chain] n19 placed before')]),
    );
  });
});

describe('validate-build', () => {
  it('accepts a document whose code is all external', () => {
    expect(
      findInlineCode('<script src="/a.js"></script><style></style><a href="/x">x</a>'),
    ).toEqual([]);
  });

  it.each([
    ['an inline script', '<script>run()</script>', 'Inline <script>'],
    ['an inline style block', '<style>a{color:red}</style>', 'Inline <style>'],
    ['a style attribute', '<p style="color:red">x</p>', 'Inline style attribute on <p>'],
    ['a handler no list would name', '<p onbeforetoggle="x()">x</p>', 'Event handler attribute'],
    ['a javascript: link', '<a href=" JavaScript:x()">x</a>', 'javascript: URL'],
    ['a data: link', '<a href="data:text/html,x">x</a>', 'data: URL'],
  ])('rejects %s', (_name, html, message) => {
    expect(findInlineCode(html)).toEqual([expect.stringContaining(message)]);
  });
});

/** Text gzip cannot shrink below `kib`, so a budget is genuinely crossed. */
function incompressible(kib: number): string {
  let state = 1;
  let out = '';
  while (gzipSync(out).length <= kib * 1024) {
    for (let i = 0; i < 64 * 1024; i += 1) {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      out += String.fromCharCode(33 + ((state >>> 16) % 90));
    }
  }
  return out;
}

describe('check-bundle-size', () => {
  const html = (...files: string[]): void =>
    write('index.html', files.map((f) => `<script src="/assets/${f}"></script>`).join(''));

  it('refuses a tree with no build in it', () => {
    expect(measureBundle(root)).toEqual([expect.stringContaining('Build first')]);
  });

  it('accepts a small build and writes the report', () => {
    html('index.js');
    write('assets/index.js', 'run()');
    write('assets/lazy.js', 'later()');
    write('assets/private-p2p-x.js', 'plane()');
    write('assets/index.css', 'a{}');
    expect(measureBundle(root)).toEqual([]);
    const report = JSON.parse(readFileSync(join(root, 'bundle-size.json'), 'utf8'));
    expect(report.initialJs.files).toEqual(['index.js']);
    expect(report.privateChunk.files).toEqual(['private-p2p-x.js']);
  });

  it('rejects a lazy-plane chunk that the document preloads', () => {
    html('private-p2p-x.js');
    write('assets/private-p2p-x.js', 'plane()');
    expect(measureBundle(root)).toEqual([expect.stringContaining('index.html PRELOADS it')]);
  });

  it('rejects each budget that is exceeded', () => {
    html('index.js');
    write('assets/index.js', incompressible(480));
    write('assets/index.css', incompressible(50));
    expect(measureBundle(root)).toEqual([
      expect.stringContaining('Initial JS budget exceeded'),
      expect.stringContaining('Total JS budget exceeded'),
      expect.stringContaining('CSS budget exceeded'),
    ]);
  });

  it('holds the lazy planes to their own budget', () => {
    html();
    write('assets/lcap-p2p-x.js', incompressible(2048));
    expect(measureBundle(root)).toEqual([
      expect.stringContaining('Private P2P chunk budget exceeded'),
    ]);
  });
});

describe('generate-sri', () => {
  it('pins every script and stylesheet the document loads, and nothing else', () => {
    write('assets/a.js', 'a()');
    write('assets/a.css', 'a{}');
    write('assets/logo.svg', '<svg/>');
    write(
      'index.html',
      '<link rel="stylesheet" href="/assets/a.css"><script src="/assets/a.js"></script><script src="/other.js"></script>',
    );
    generateSri(root);
    const manifest = JSON.parse(readFileSync(join(root, 'sri-manifest.json'), 'utf8'));
    expect(Object.keys(manifest).sort()).toEqual(['a.css', 'a.js']);
    const html = readFileSync(join(root, 'index.html'), 'utf8');
    expect(html).toContain(`integrity="${manifest['a.js']}"`);
    expect(html).toContain(`integrity="${manifest['a.css']}"`);
    expect(html).toContain('<script src="/other.js"></script>');
  });

  it('writes the manifest without a document, and nothing without a build', () => {
    generateSri(root);
    expect(existsSync(join(root, 'sri-manifest.json'))).toBe(false);
    write('assets/a.js', 'a()');
    generateSri(root);
    expect(existsSync(join(root, 'sri-manifest.json'))).toBe(true);
  });
});

describe('the SBOM license rule', () => {
  it.each(['MIT', '(MIT OR Proprietary)', 'Proprietary OR Apache-2.0'])('accepts %s', (license) => {
    expect(isLicenseCompatible(license)).toBe(true);
  });
  it.each(['Proprietary', 'SSPL-1.0', 'MIT AND SSPL-1.0'])('rejects %s', (license) => {
    expect(isLicenseCompatible(license)).toBe(false);
  });
});
