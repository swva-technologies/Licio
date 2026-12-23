// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One deliberate violation per doctrine rule.  Each case copies the REAL policy
// documents, breaks one fact in one canonical block, and names the message the
// validator must answer with — so deleting a rule from validate.ts fails here.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POLICY_FILES, validatePolicyDocs } from '../validate.ts';

const POLICY_DIR = resolve(import.meta.dirname, '../../../docs/policy');
const SPEC_PATH = resolve(POLICY_DIR, '..', 'SPEC.md');
const BLOCK = /```json\s*\n([\s\S]*?)```/;

type Doc = keyof typeof POLICY_FILES;
type Row = Record<string, unknown>;
type Json = Record<string, Row[]>;

let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'licio-policy-rules-'));
  cpSync(POLICY_DIR, dir, { recursive: true });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Validate the documents with one file rewritten, then put the file back. */
function validateWith(doc: Doc, rewrite: (raw: string) => string): string[] {
  const target = join(dir, POLICY_FILES[doc]);
  const raw = readFileSync(target, 'utf-8');
  const changed = rewrite(raw);
  expect(changed, 'the mutation must change the document').not.toBe(raw);
  writeFileSync(target, changed);
  try {
    return validatePolicyDocs(dir, SPEC_PATH);
  } finally {
    writeFileSync(target, raw);
  }
}

/** The same, with the change applied to the parsed canonical block. */
function validateJson(doc: Doc, mutate: (json: Json) => void): string[] {
  return validateWith(doc, (raw) => {
    const json = JSON.parse(BLOCK.exec(raw)?.[1] ?? '') as Json;
    mutate(json);
    return raw.replace(BLOCK, () => `\`\`\`json\n${JSON.stringify(json, null, 2)}\n\`\`\``);
  });
}

/** Overwrite fields of the first row of `list` that matches `where`. */
const set =
  (list: string, fields: Row, where: Row = {}) =>
  (json: Json): void => {
    const row = json[list]?.find((each) =>
      Object.entries(where).every(([key, value]) => each[key] === value),
    );
    if (row === undefined) throw new Error(`no row of ${list} matches ${JSON.stringify(where)}`);
    Object.assign(row, fields);
  };
const drop =
  (list: string) =>
  (json: Json): void => {
    json[list]?.shift();
  };
const put =
  (key: string, value: unknown) =>
  (json: Json): void => {
    Object.assign(json, { [key]: value });
  };
/** Give the second row of `list` the first row's `key`. */
const repeat =
  (list: string, key: string) =>
  (json: Json): void => {
    const [first, second] = json[list] ?? [];
    if (first === undefined || second === undefined) throw new Error(`${list} is too short`);
    second[key] = first[key];
  };

const RULES: Array<[Doc, string, (json: Json) => void]> = [
  ['SIGNAL_MATRIX', 'does not match the "SIG-ATT-" convention', set('signals', { id: 'X' })],
  ['SIGNAL_MATRIX', 'has unknown kind "odd"', set('signals', { kind: 'odd' })],
  ['SIGNAL_MATRIX', 'expected 7 attention signals, found 6', drop('signals')],
  [
    'SIGNAL_MATRIX',
    'has malformed RNT id "RNT-1"',
    set('signals', { rnt: 'RNT-1' }, { kind: 'prohibited' }),
  ],
  [
    'SIGNAL_MATRIX',
    'has malformed suite test "WS-X"',
    set('signals', { suite: 'WS-X' }, { kind: 'prohibited' }),
  ],
  [
    'SIGNAL_MATRIX',
    'RNT ids are not unique: RNT-002',
    set('signals', { rnt: 'RNT-002' }, { rnt: 'RNT-001' }),
  ],
  [
    'SIGNAL_MATRIX',
    'has unknown conditioning "MFCI-9"',
    set('signals', { conditioning: ['MFCI-9'] }, { kind: 'anti' }),
  ],
  [
    'SIGNAL_MATRIX',
    'has no matching RNT test in SIGNAL_TEST_MAP',
    set('signals', { id: 'SIG-PROH-OTHER' }, { kind: 'prohibited' }),
  ],

  ['MODERATION_TAXONOMY', 'unknown severity "mild"', set('severities', { severity: 'mild' })],
  ['MODERATION_TAXONOMY', 'missing severity level "minor"', drop('severities')],
  [
    'MODERATION_TAXONOMY',
    'severity "minor" SLA "1h" != canonical "72h"',
    set('severities', { sla_target: '1h' }),
  ],
  ['MODERATION_TAXONOMY', 'expected 12 policy categories, found 11', drop('categories')],
  [
    'MODERATION_TAXONOMY',
    'malformed category id "illegal"',
    set('categories', { category_id: 'illegal' }),
  ],
  [
    'MODERATION_TAXONOMY',
    'namespace must be "MOD_ILLEGAL_*"',
    set('categories', { namespace: 'MOD_*' }),
  ],
  [
    'MODERATION_TAXONOMY',
    'bad severity "mild"',
    set('categories', { severity_range: ['mild', 'critical'] }),
  ],
  [
    'MODERATION_TAXONOMY',
    'severity_range is inverted',
    set('categories', { severity_range: ['critical', 'minor'] }),
  ],
  [
    'MODERATION_TAXONOMY',
    'category ids not unique: MOD_ILLEGAL',
    repeat('categories', 'category_id'),
  ],
  ['MODERATION_TAXONOMY', 'expected 15 crypto modes, found 14', drop('crypto_modes')],
  ['MODERATION_TAXONOMY', 'malformed crypto mode id "x"', set('crypto_modes', { mode_id: 'x' })],
  [
    'MODERATION_TAXONOMY',
    'crypto mode ids not unique: MOD_CRYPTO_DRAIN',
    repeat('crypto_modes', 'mode_id'),
  ],
  [
    'MODERATION_TAXONOMY',
    'crypto mode "MOD_CRYPTO_NEW" has no reason code',
    set('crypto_modes', { mode_id: 'MOD_CRYPTO_NEW' }),
  ],
  [
    'MODERATION_TAXONOMY',
    'malformed reason code "MOD_ILLEGAL_1"',
    set('reason_codes', { reason_code: 'MOD_ILLEGAL_1' }),
  ],
  [
    'MODERATION_TAXONOMY',
    'references unknown category "MOD_NONE"',
    set('reason_codes', { category_id: 'MOD_NONE' }),
  ],
  [
    'MODERATION_TAXONOMY',
    'does not live under namespace "MOD_ILLEGAL_*"',
    set('reason_codes', { reason_code: 'MOD_SPAM_999' }),
  ],
  [
    'MODERATION_TAXONOMY',
    'has unknown severity "mild"',
    set('reason_codes', { severity_default: 'mild' }),
  ],
  [
    'MODERATION_TAXONOMY',
    'missing boolean "appealable"',
    set('reason_codes', { appealable: 'yes' }),
  ],
  [
    'MODERATION_TAXONOMY',
    'reason codes not unique: MOD_ILLEGAL_001',
    repeat('reason_codes', 'reason_code'),
  ],
  [
    'MODERATION_TAXONOMY',
    'category "MOD_ILLEGAL" has fewer than 3',
    (json) => {
      json['reason_codes'] = (json['reason_codes'] ?? []).filter(
        (row) => row['category_id'] !== 'MOD_ILLEGAL',
      );
    },
  ],
  ['MODERATION_TAXONOMY', 'has no operated_by role(s)', set('layers', { operated_by: [] })],
  ['MODERATION_TAXONOMY', 'has no escalation_trigger', set('layers', { escalation_trigger: '' })],
  [
    'MODERATION_TAXONOMY',
    'lacks the non-appealable exception row',
    (json) => {
      for (const row of json['appeal_eligibility'] ?? []) row['appealable'] = true;
    },
  ],
  [
    'MODERATION_TAXONOMY',
    'role_id "ROLE_NOBODY" is not a defined steward role',
    set('appeal_eligibility', { role_id: 'ROLE_NOBODY' }),
  ],

  [
    'TRANSPARENCY_DICTIONARY',
    'expected 13 product-health metrics, found 12',
    drop('product_health_metrics'),
  ],
  ['TRANSPARENCY_DICTIONARY', 'expected 8 Knomosis metrics, found 7', drop('knomosis_metrics')],
  [
    'TRANSPARENCY_DICTIONARY',
    'malformed product metric id "x"',
    set('product_health_metrics', { metric_id: 'x' }),
  ],
  [
    'TRANSPARENCY_DICTIONARY',
    'missing privacy_threshold',
    set('product_health_metrics', { privacy_threshold: '' }),
  ],
  [
    'TRANSPARENCY_DICTIONARY',
    'malformed Knomosis metric id "x"',
    set('knomosis_metrics', { metric_id: 'x' }),
  ],
  [
    'TRANSPARENCY_DICTIONARY',
    'missing guards_against',
    set('knomosis_metrics', { guards_against: '' }),
  ],
  [
    'TRANSPARENCY_DICTIONARY',
    'metric "KM-GRANT" missing aggregation method',
    set('knomosis_metrics', { aggregation: '' }),
  ],
  [
    'TRANSPARENCY_DICTIONARY',
    'missing expansion-blocking metric "KM-P2RLEAK"',
    set('knomosis_metrics', { metric_id: 'KM-X' }, { metric_id: 'KM-P2RLEAK' }),
  ],
  [
    'TRANSPARENCY_DICTIONARY',
    '"KM-RECONGAP" must be expansion_blocking=true',
    set('knomosis_metrics', { expansion_blocking: false }, { metric_id: 'KM-RECONGAP' }),
  ],
  [
    'TRANSPARENCY_DICTIONARY',
    'malformed anti-metric id "x"',
    set('anti_metrics', { anti_metric_id: 'x' }),
  ],
  [
    'TRANSPARENCY_DICTIONARY',
    'missing AM-ENGAGEONLY',
    set('anti_metrics', { anti_metric_id: 'AM-X' }, { anti_metric_id: 'AM-ENGAGEONLY' }),
  ],
  [
    'TRANSPARENCY_DICTIONARY',
    'metric ids not unique: AM-OUTRAGE',
    repeat('anti_metrics', 'anti_metric_id'),
  ],

  ['SIGNAL_TEST_MAP', 'expected 14 signal-level tests, found 13', drop('signal_tests')],
  ['SIGNAL_TEST_MAP', 'expected 4 suite-level tests, found 3', drop('suite_tests')],
  ['SIGNAL_TEST_MAP', 'malformed RNT id "R1"', set('signal_tests', { rnt_id: 'R1' })],
  [
    'SIGNAL_TEST_MAP',
    'references non-prohibited signal "SIG-ATT-DWELL"',
    set('signal_tests', { signal_id: 'SIG-ATT-DWELL' }),
  ],
  [
    'SIGNAL_TEST_MAP',
    'references unknown prohibited signal "SIG-PROH-OTHER"',
    set('signal_tests', { signal_id: 'SIG-PROH-OTHER' }),
  ],
  ['SIGNAL_TEST_MAP', 'malformed suite test "x"', set('signal_tests', { suite_test: 'x' })],
  ['SIGNAL_TEST_MAP', 'has unknown method', set('signal_tests', { method: 'hope' })],
  ['SIGNAL_TEST_MAP', 'has unknown frequency', set('signal_tests', { frequency: 'never' })],
  ['SIGNAL_TEST_MAP', 'missing failure_action', set('signal_tests', { failure_action: '' })],
  ['SIGNAL_TEST_MAP', 'RNT ids not unique: RNT-001', repeat('signal_tests', 'rnt_id')],
  ['SIGNAL_TEST_MAP', 'signal ids not unique: SIG-PROH-LIKES', repeat('signal_tests', 'signal_id')],
  ['SIGNAL_TEST_MAP', 'unexpected suite-level test "x"', set('suite_tests', { suite_test: 'x' })],

  ['STEWARD_ROLES', 'expected 5 roles, found 4', drop('roles')],
  ['STEWARD_ROLES', 'missing required role "ROLE_COMMUNITY"', drop('roles')],
  ['STEWARD_ROLES', 'malformed role id "x"', set('roles', { role_id: 'x' })],
  ['STEWARD_ROLES', 'has no actions', set('roles', { actions: [] })],
  ['STEWARD_ROLES', 'role ids not unique: ROLE_COMMUNITY', repeat('roles', 'role_id')],
  [
    'STEWARD_ROLES',
    'action "ban" must be exclusive to ROLE_SAFETY',
    set('roles', { actions: ['ban'] }),
  ],

  ['CRYPTO_FEATURE_MATRIX', 'expected 5 tiers, found 4', drop('tiers')],
  ['CRYPTO_FEATURE_MATRIX', 'missing tier "CRYPTO_T0"', drop('tiers')],
  [
    'CRYPTO_FEATURE_MATRIX',
    'unexpected tier id "CRYPTO_T9"',
    set('tiers', { tier_id: 'CRYPTO_T9' }),
  ],
  [
    'CRYPTO_FEATURE_MATRIX',
    'default_state "perhaps" not in jurisdiction vocabulary',
    set('tiers', { default_state: 'perhaps' }),
  ],
  [
    'CRYPTO_FEATURE_MATRIX',
    'expected 10 per-tier requirements, found 9',
    drop('per_tier_requirements'),
  ],
  [
    'CRYPTO_FEATURE_MATRIX',
    'core_social_independent must be true',
    put('core_social_independent', false),
  ],

  ['JURISDICTION_MATRIX', 'cell vocabulary must be exactly', drop('cell_vocabulary')],
  ['JURISDICTION_MATRIX', 'expected 8 feature categories, found 7', drop('feature_categories')],
  [
    'JURISDICTION_MATRIX',
    'missing required jurisdiction-row field "region_code"',
    drop('jurisdiction_row_fields'),
  ],
  ['JURISDICTION_MATRIX', 'missing legal_review_state "pending"', drop('legal_review_states')],
  [
    'JURISDICTION_MATRIX',
    'must keep core_social enabled',
    set('exemplar_rows', { cells: { core_social: 'disabled' } }),
  ],
  ['JURISDICTION_MATRIX', 'must keep core_social enabled', set('exemplar_rows', { cells: null })],
  [
    'JURISDICTION_MATRIX',
    'cell "governance" value "" not in vocabulary',
    set('exemplar_rows', { cells: { core_social: 'enabled', governance: 1 } }),
  ],

  ['PRIVACY_REGULATION_MAP', 'missing regulation "GDPR"', drop('regulations')],
  ['PRIVACY_REGULATION_MAP', 'expected 6 data categories, found 5', drop('data_categories')],
  [
    'PRIVACY_REGULATION_MAP',
    'minors_excluded_from_financial_features must be true',
    put('minors_excluded_from_financial_features', false),
  ],
  [
    'PRIVACY_REGULATION_MAP',
    'never_sells_attention_data must be true',
    put('never_sells_attention_data', false),
  ],
  [
    'PRIVACY_REGULATION_MAP',
    'behavioral_advertising must be false',
    put('behavioral_advertising', true),
  ],
  [
    'PRIVACY_REGULATION_MAP',
    'missing user right "View Signal Ledger"',
    set('user_rights_endpoints', { right: 'Something else' }),
  ],
  [
    'PRIVACY_REGULATION_MAP',
    'missing default_handling',
    set('attention_signal_handling', { default_handling: '' }),
  ],
];

describe('every doctrine rule can fail', () => {
  it.each(RULES)('%s: %s', (doc, message, mutate) => {
    expect(validateJson(doc, mutate)).toEqual(
      expect.arrayContaining([expect.stringContaining(message)]),
    );
  });
});

describe('the canonical block itself', () => {
  it.each<[string, string, (raw: string) => string]>([
    ['is missing', 'no canonical JSON enumeration block', (raw) => raw.replace(BLOCK, '')],
    [
      'appears twice',
      'expected exactly one JSON enumeration block, found 2',
      (raw) => `${raw}\n\`\`\`json\n{}\n\`\`\`\n`,
    ],
    [
      'is not an object',
      'canonical enumeration is not a JSON object',
      (raw) => raw.replace(BLOCK, '```json\n[]\n```'),
    ],
    ['does not parse', 'invalid JSON', (raw) => raw.replace(BLOCK, '```json\n{\n```')],
  ])('fails when it %s', (_name, message, rewrite) => {
    expect(validateWith('STEWARD_ROLES', rewrite)).toEqual(
      expect.arrayContaining([expect.stringContaining(message)]),
    );
  });
});

describe('prose and canonical block agree', () => {
  it('rejects an identifier only the prose mentions', () => {
    expect(validateWith('STEWARD_ROLES', (raw) => `${raw}\nSee ROLE_IMAGINARY.\n`)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('prose references unknown identifier "ROLE_IMAGINARY"'),
      ]),
    );
  });

  it('rejects a document without its header fields', () => {
    expect(validateWith('STEWARD_ROLES', (raw) => raw.replaceAll('Changelog', 'History'))).toEqual(
      expect.arrayContaining([
        expect.stringContaining('missing required document field "Changelog"'),
      ]),
    );
  });
});
