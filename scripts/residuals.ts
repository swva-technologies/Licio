// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The residual register: every known defect and piece of debt as DATA, with
// evidence the gate can check.
//
// The register used to be prose.  Prose cannot notice that it is out of date:
// by December 2026 most of the findings the July document listed as open had
// been fixed, and a plan had been costed on the stale list.  So each entry here
// cites evidence as a file and a string that file must contain.  When somebody
// fixes an OPEN entry the cited defect disappears, the check fails, and the
// entry has to be updated in the same change; when somebody deletes the test
// that proves a CLOSED entry, the check fails too.
//
// What this does not do: a string being present shows that the cited code or
// test exists, not that it is right.  Whether evidence supports its entry is
// for the reviewer of the change that adds it.
//
// `docs/planning/residuals.md` is GENERATED from the YAML
// (`pnpm check:residuals --write`), and the check fails when it has drifted.

import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

export const REGISTER_PATH = 'docs/planning/residuals.yaml';
export const RENDERED_PATH = 'docs/planning/residuals.md';
const PLAN_PATH = 'docs/planning/23-remediation-plan.md';

// duplicate-literal: how bad a defect is, not how risky a compliance case is
const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
const STATUSES = ['open', 'partial', 'accepted', 'closed'] as const;

const evidenceSchema = z.strictObject({
  path: z.string().min(1),
  // Long enough that the match means something: an empty or one-word string is
  // contained in almost any file, which would make the evidence unfalsifiable.
  contains: z.string().trim().min(6),
});

const entrySchema = z
  .strictObject({
    id: z.string().regex(/^[A-Z]{3}-\d{3}$/, 'must look like JUL-001'),
    source: z.string().min(1),
    severity: z.enum(SEVERITIES),
    status: z.enum(STATUSES),
    owner: z.string().min(1),
    title: z.string().min(1),
    /** Where the finding was reported.  Line numbers are as of that audit. */
    location: z.string().min(1).optional(),
    evidence: z.array(evidenceSchema).min(1),
    note: z.string().min(1).optional(),
    /** A claim that waits for a system outside this repository (`CLAUDE.md`,
     *  the implement-the-improvement rule). */
    external: z
      .strictObject({
        system: z.string().min(1),
        /** An event somebody can observe, not an intention. */
        closes_when: z.string().trim().min(20),
      })
      .optional(),
  })
  .refine((entry) => entry.id.startsWith('EXT-') === (entry.external !== undefined), {
    path: ['external'],
    message: 'an EXT- entry, and no other, names its external system and what closes it',
  })
  .refine((entry) => !['partial', 'accepted'].includes(entry.status) || entry.note !== undefined, {
    path: ['note'],
    message: 'a partial or accepted entry must say what remains, or why it is accepted',
  });

const registerSchema = z.strictObject({ entries: z.array(entrySchema).min(1) });

type ResidualEntry = z.infer<typeof entrySchema>;

interface RegisterResult {
  readonly entries: readonly ResidualEntry[];
  readonly problems: readonly string[];
}

/** Every owner the plan defines: a unit (`CR.7`) or its workstream (`CR`). */
export function ownersInPlan(plan: string): Set<string> {
  const owners = new Set<string>();
  for (const [, workstream, unit] of plan.matchAll(/^\| ([A-Z]{2})\.(\d+) \|/gm)) {
    if (workstream === undefined || unit === undefined) continue;
    owners.add(workstream);
    owners.add(`${workstream}.${unit}`);
  }
  return owners;
}

/** The text of a file, or null when there is no readable file there.  One read,
 *  not a check and then a read, so the answer describes a single moment. */
export function readIfFile(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function evidenceProblem(root: string, evidence: ResidualEntry['evidence'][number]): string | null {
  const absolute = resolve(root, evidence.path);
  const inside = relative(root, absolute);
  if (inside.startsWith('..') || isAbsolute(inside)) {
    return `evidence path leaves the repository: ${evidence.path}`;
  }
  if (inside === REGISTER_PATH || inside === RENDERED_PATH) {
    return 'evidence may not cite the register itself';
  }
  const text = readIfFile(absolute);
  if (text === null) return `evidence file does not exist: ${evidence.path}`;
  return text.includes(evidence.contains)
    ? null
    : `evidence is no longer in ${evidence.path}: ${JSON.stringify(evidence.contains)}`;
}

/** Parse the register and check every entry against the tree at `root`. */
export function readRegister(yaml: string, plan: string, root: string): RegisterResult {
  let raw: unknown;
  try {
    raw = parse(yaml);
  } catch (error) {
    return { entries: [], problems: [`not valid YAML: ${String(error)}`] };
  }
  const parsed = registerSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      entries: [],
      problems: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    };
  }

  const { entries } = parsed.data;
  const problems: string[] = [];
  const owners = ownersInPlan(plan);
  // The frozen workstream keeps its own debt until it unfreezes.
  owners.add('WS-S');
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) problems.push(`${entry.id}: duplicate id`);
    seen.add(entry.id);
    if (!owners.has(entry.owner)) {
      problems.push(`${entry.id}: owner ${entry.owner} is not a unit or workstream of the plan`);
    }
    for (const evidence of entry.evidence) {
      const problem = evidenceProblem(root, evidence);
      if (problem !== null) problems.push(`${entry.id}: ${problem}`);
    }
  }
  return { entries, problems };
}

/** A table cell: pipes escaped, line breaks flattened. */
const cell = (text: string): string => text.replaceAll('|', '\\|').replace(/\s*\n\s*/g, ' ');

function renderEntry(entry: ResidualEntry): string {
  const paths = [...new Set(entry.evidence.map(({ path }) => `\`${path}\``))].join(', ');
  const closes =
    entry.external === undefined
      ? ''
      : ` **Waits for ${entry.external.system}.** Closes when: ${entry.external.closes_when}`;
  const note = entry.note === undefined ? '' : `. *${entry.note}*`;
  const title = `${entry.title}${note}${closes}`;
  return `| ${entry.id} | ${entry.severity} | ${entry.owner} | ${cell(title)} | ${paths} |`;
}

/** The Markdown register.  Unfinished work first, most severe first. */
export function renderRegister(entries: readonly ResidualEntry[]): string {
  const lines = [
    '# Residual register',
    '',
    `<!-- GENERATED from ${REGISTER_PATH} by \`pnpm check:residuals --write\`. Do not edit. -->`,
    '',
    'Every known defect and piece of debt, with the plan unit that owns it and the files that show its state. The evidence is checked in CI: each entry in the YAML names a string its files must contain, so an entry cannot stay as it is once the code it cites changes. Owners are units of [the remediation plan](./23-remediation-plan.md). An `EXT-` entry is a claim that waits for a system outside this repository.',
    '',
    '| Status | Critical | High | Medium | Low | Total |',
    '|---|---|---|---|---|---|',
  ];
  for (const status of STATUSES) {
    const group = entries.filter((entry) => entry.status === status);
    const counts = SEVERITIES.map((level) => group.filter((e) => e.severity === level).length);
    lines.push(`| ${status} | ${counts.join(' | ')} | ${group.length} |`);
  }
  for (const status of STATUSES) {
    const group = entries.filter((entry) => entry.status === status);
    if (group.length === 0) continue;
    lines.push(
      '',
      `## ${status.charAt(0).toUpperCase()}${status.slice(1)}`,
      '',
      '| Id | Severity | Owner | Finding | Evidence |',
      '|---|---|---|---|---|',
    );
    for (const level of SEVERITIES) {
      lines.push(...group.filter((entry) => entry.severity === level).map(renderEntry));
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Read, check and render the register of the repository at `root`. */
export function loadRegister(root: string): RegisterResult & { readonly rendered: string } {
  const result = readRegister(
    readFileSync(resolve(root, REGISTER_PATH), 'utf8'),
    readFileSync(resolve(root, PLAN_PATH), 'utf8'),
    root,
  );
  return { ...result, rendered: renderRegister(result.entries) };
}
