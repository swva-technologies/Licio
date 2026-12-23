// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Duplicate-literal gate — a vocabulary is spelled once.
//
// A list of strings written out in two places is two sources of truth that
// happen to agree today.  The type checker cannot see the pair: when one copy
// gains a value, both files still compile, and the other one rejects, drops or
// hides that value at run time.  Two rules, both read from the parse:
//
//   1. LISTS — an array of four or more string literals may appear once.  The
//      comparison is on the SET, because a reordered copy is still a copy.
//      Below four, equal lists are mostly coincidence.
//   2. CONSTANTS — a file may not declare a constant whose name and literal
//      value match one another file EXPORTS.  There is already something to
//      import.  Two private constants that share a name are left alone.
//
// NOT SCANNED: tests, which spell expected values out on purpose, and
// `packages/db/src/schema/**`.  A Postgres enum's list is the stored vocabulary
// and moves with the migration chain; `enum-vocab-parity.test.ts` holds it
// equal to both the migrations and `@licio/shared`.
//
// Where two equal lists really are separate facts, or no import between them is
// allowed, a comment directly above one says why:
//
//     // duplicate-literal: <reason>
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyntaxKind } from 'typescript/unstable/ast';
import {
  lineAt,
  newlineIndex,
  type ParsedSource,
  type Syntax,
  walk,
  withParsedSources,
} from './ts-source.js';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');

/** The shortest list worth holding to one source. */
const MIN_LIST_LENGTH = 4;

const NOT_SCANNED =
  /\.(?:test|spec)\.tsx?$|\/(?:__tests__|e2e|test)\/|\.d\.ts$|\/routeTree\.gen\.ts$|^packages\/db\/src\/schema\//;

const MARKER = /duplicate-literal:\s*\S/;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/;
const CONSTANT_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

export interface Site {
  readonly file: string;
  readonly line: number;
}

export interface DuplicateLiteral {
  /** The constant's name, or the list's values. */
  readonly what: string;
  readonly sites: readonly Site[];
}

export function isScanned(path: string): boolean {
  return !NOT_SCANNED.test(path);
}

const isString = (node: Syntax): boolean =>
  node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral;

/** `[…] as const`, `(…)` and `[…] satisfies T` are all the literal inside. */
function unwrap(node: Syntax): Syntax {
  let current = node;
  while (
    current.expression !== undefined &&
    (current.kind === SyntaxKind.AsExpression ||
      current.kind === SyntaxKind.SatisfiesExpression ||
      current.kind === SyntaxKind.ParenthesizedExpression)
  ) {
    current = current.expression;
  }
  return current;
}

/** The distinct values of an all-string array literal, or null. */
function stringSet(node: Syntax): string[] | null {
  if (node.kind !== SyntaxKind.ArrayLiteralExpression) return null;
  const elements = [...(node.elements ?? [])];
  if (elements.length === 0 || !elements.every(isString)) return null;
  return [...new Set(elements.map((element) => element.text ?? ''))].sort();
}

/**
 * A key equal for equal literals, or null when the value is not one.
 *
 * Arithmetic is compared as written: `8 * 1024` against `8192` is not caught.
 */
function literalKey(initializer: Syntax): string | null {
  const node = unwrap(initializer);
  if (isString(node)) return `string:${node.text ?? ''}`;
  if (node.kind === SyntaxKind.NumericLiteral || node.kind === SyntaxKind.BigIntLiteral) {
    return `number:${node.getText().replaceAll('_', '')}`;
  }
  if (node.kind === SyntaxKind.RegularExpressionLiteral) return `regex:${node.getText()}`;
  if (node.kind === SyntaxKind.BinaryExpression && node.left && node.right && node.operatorToken) {
    const left = literalKey(node.left);
    const right = literalKey(node.right);
    return left === null || right === null ? null : `(${left} ${node.operatorToken.kind} ${right})`;
  }
  if (node.kind === SyntaxKind.NewExpression && node.expression?.text === 'Set') {
    const [only, ...rest] = [...(node.arguments ?? [])];
    return only === undefined || rest.length > 0 ? null : literalKey(only);
  }
  const values = stringSet(node);
  return values === null ? null : `list:${JSON.stringify(values)}`;
}

function isExported(declaration: Syntax, content: string): boolean {
  const statement = declaration.parent?.parent;
  return (
    statement?.kind === SyntaxKind.VariableStatement &&
    /^export\b/.test(content.slice(statement.getStart(), statement.getStart() + 8))
  );
}

/** Whether the comment block directly above `line` gives a reason. */
function isMarked(lines: readonly string[], line: number): boolean {
  for (let at = line - 2; at >= 0 && COMMENT_LINE.test(lines[at] ?? ''); at -= 1) {
    if (MARKER.test(lines[at] ?? '')) return true;
  }
  return false;
}

export function findDuplicateLiterals(sources: readonly ParsedSource[]): DuplicateLiteral[] {
  const lists = new Map<string, Site[]>();
  const constants = new Map<string, { site: Site; exported: boolean }[]>();
  const push = <T>(map: Map<string, T[]>, key: string, value: T): void => {
    const existing = map.get(key);
    if (existing === undefined) map.set(key, [value]);
    else existing.push(value);
  };

  for (const { path, content, root } of sources) {
    const offsets = newlineIndex(content);
    const lines = content.split('\n');
    for (const node of walk(root)) {
      const values = stringSet(node);
      if (values !== null && values.length >= MIN_LIST_LENGTH) {
        const site = { file: path, line: lineAt(offsets, node.getStart()) };
        if (!isMarked(lines, site.line)) push(lists, JSON.stringify(values), site);
        continue;
      }
      if (node.kind !== SyntaxKind.VariableDeclaration || node.initializer === undefined) continue;
      const name = node.name?.text;
      if (name === undefined || !CONSTANT_NAME.test(name)) continue;
      const key = literalKey(node.initializer);
      if (key === null) continue;
      const site = { file: path, line: lineAt(offsets, node.getStart()) };
      if (isMarked(lines, site.line)) continue;
      push(constants, `${name} = ${key}`, { site, exported: isExported(node, content) });
    }
  }

  const findings: DuplicateLiteral[] = [];
  const reported = new Set<string>();
  for (const [key, sites] of lists) {
    if (sites.length < 2) continue;
    findings.push({ what: `[${(JSON.parse(key) as string[]).join(', ')}]`, sites });
    for (const site of sites) reported.add(`${site.file}:${site.line}`);
  }
  for (const [key, entries] of constants) {
    const files = new Set(entries.map((entry) => entry.site.file));
    if (files.size < 2 || !entries.some((entry) => entry.exported)) continue;
    const sites = entries.map((entry) => entry.site);
    // The same pair already reported as a list needs no second line.
    if (sites.every((site) => reported.has(`${site.file}:${site.line}`))) continue;
    findings.push({ what: key.slice(0, key.indexOf(' = ')), sites });
  }
  return findings;
}

function main(): void {
  const paths = execFileSync(
    'git',
    ['ls-files', '--deduplicate', '--cached', '--others', '--exclude-standard', '*.ts', '*.tsx'],
    { cwd: ROOT, encoding: 'utf-8' },
  )
    .split('\n')
    .filter((path) => path !== '' && isScanned(path) && existsSync(resolve(ROOT, path)));
  // Far below the real count: a listing that broke must not read as clean.
  if (paths.length < 500) {
    throw new Error(`only ${paths.length} source files were listed; refusing to pass`);
  }
  const sources = paths.map((path) => ({
    path,
    content: readFileSync(resolve(ROOT, path), 'utf-8'),
  }));
  const findings = withParsedSources(sources, findDuplicateLiterals);

  if (findings.length > 0) {
    console.error(`check:duplicate-literals FAILED — ${findings.length} literal(s) spelled twice:`);
    for (const { what, sites } of findings) {
      console.error(`  - ${what}`);
      for (const site of sites) console.error(`      ${site.file}:${site.line}`);
    }
    console.error(
      '\n  Export one and import it everywhere else.  If two equal lists are separate\n' +
        '  facts, or no import between them is allowed, say so in a comment directly\n' +
        '  above one of them:  // duplicate-literal: <reason>',
    );
    process.exit(1);
  }
  console.log(`check:duplicate-literals passed: ${paths.length} files, every list has one source.`);
}

// Run as a CLI only; importing for tests must not trigger the scan.
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
