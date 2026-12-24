// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A throwaway copy of the repository in which one gate COMMAND can be run over
// one planted violation.
//
// Every gate resolves the tree it judges from its own location, so running the
// copy's script judges the copy.  That is what makes this a test of the command
// CI runs rather than of a function inside it: the listing, the scan, the
// verdict and the exit code are all in the loop.
import { execFileSync, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

/** New file content, or an edit of the content already there. */
export type Plant = string | ((current: string) => string);

/** An edit that refuses to be a no-op once the text it targets has moved on. */
export function swap(from: string, to: string): (current: string) => string {
  return (current) => {
    if (!current.includes(from)) throw new Error(`the fixture edits text that is gone: ${from}`);
    return current.replace(from, () => to);
  };
}

export interface GateRun {
  readonly code: number | null;
  readonly output: string;
}

/** Tracked and new files alike, so a gate not yet committed is copied too. */
function repositoryFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf-8',
    maxBuffer: 1 << 26,
  })
    .split('\0')
    .filter((path) => path !== '' && existsSync(join(ROOT, path)));
}

/**
 * Give `workspace` the installed packages, with each `@licio/*` link pointing
 * into the COPY.  Linking the directory whole would resolve them back to the
 * real tree, where the planted violation does not exist.
 */
function linkPackages(tree: string, workspace: string): void {
  const installed = join(ROOT, workspace, 'node_modules');
  if (!existsSync(installed) || !existsSync(join(tree, workspace))) return;
  const target = join(tree, workspace, 'node_modules');
  mkdirSync(target);
  for (const name of readdirSync(installed)) {
    if (name !== '@licio') {
      symlinkSync(join(installed, name), join(target, name));
      continue;
    }
    mkdirSync(join(target, name));
    for (const own of readdirSync(join(installed, name))) {
      const real = realpathSync(join(installed, name, own));
      symlinkSync(join(tree, relative(ROOT, real)), join(target, name, own));
    }
  }
  if (workspace !== '.') return;
  // The root declares no workspace package.  `scripts/` reaches them through the
  // NODE_PATH that pnpm's shims set, which names the real tree.
  mkdirSync(join(target, '@licio'));
  for (const name of readdirSync(join(ROOT, 'packages'))) {
    symlinkSync(join(tree, 'packages', name), join(target, '@licio', name));
  }
}

/** Every workspace directory, the root included. */
function workspaces(): string[] {
  return [
    '.',
    ...['apps', 'packages'].flatMap((parent) =>
      readdirSync(join(ROOT, parent)).map((name) => join(parent, name)),
    ),
  ];
}

/** Build the copy.  `keep` limits it to paths with one of those prefixes. */
export function buildTree(
  plants: Readonly<Record<string, Plant>>,
  keep: readonly string[] = [''],
): string {
  const tree = realpathSync(mkdtempSync(join(tmpdir(), 'licio-gate-fixture-')));
  for (const path of repositoryFiles()) {
    if (!keep.some((prefix) => path.startsWith(prefix))) continue;
    cpSync(join(ROOT, path), join(tree, path));
  }
  for (const [path, plant] of Object.entries(plants)) {
    const full = join(tree, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof plant === 'string' ? plant : plant(readFileSync(full, 'utf-8')));
  }
  // Several gates list their corpus with `git ls-files`, so the copy is a
  // repository of its own.  Indexed before the packages are linked.
  execFileSync('git', ['init', '--quiet'], { cwd: tree });
  execFileSync('git', ['add', '--all', '--force'], { cwd: tree, stdio: 'ignore' });
  for (const workspace of workspaces()) linkPackages(tree, workspace);
  return tree;
}

/** Run a package.json command line in `tree`, as `pnpm run` would. */
export function runCommand(
  tree: string,
  command: string,
  env: Readonly<Record<string, string>> = {},
): Promise<GateRun> {
  // A nested vitest must not take itself for a worker of the outer one.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('VITEST')),
  );
  return new Promise((settle, fail) => {
    const child = spawn(command, {
      cwd: tree,
      shell: true,
      env: {
        ...inherited,
        ...env,
        PATH: `${join(ROOT, 'node_modules', '.bin')}${delimiter}${process.env['PATH'] ?? ''}`,
      },
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on('error', fail);
    child.on('close', (code) => settle({ code, output }));
  });
}

export function removeTree(tree: string): void {
  rmSync(tree, { recursive: true, force: true });
}
