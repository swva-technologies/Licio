// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-H.1.1c — the reason-code vocabulary is pinned to its version.
import { describe, expect, it } from 'vitest';
import {
  REASON_CODE_REGISTRY_VERSION,
  REASON_CODES,
  withReasonCodeRegistry,
} from '../schemas/reason-codes.js';

/** What each version contained. Append a version; never edit one that has shipped,
 *  because stored rows name it. */
const PUBLISHED: Record<number, readonly string[]> = {
  1: [
    'APPROXIMATION_FALLBACK',
    'COMPUTE_ERROR',
    'CONFIG_REJECTED',
    'INSUFFICIENT_COVERAGE',
    'MATRIX_LOG_FALLBACK',
    'MATROID_FALLBACK',
    'NULL_CALIBRATION_STALE',
    'SAFETY_GATE_REQUIRED',
    'SAMPLER_NONCONVERGENCE',
    'STRUCTURAL_OBSTRUCTION',
    'SUPPRESSED_K_ANONYMITY',
    'TIMEOUT',
  ],
};

describe('the reason-code registry version', () => {
  it('names exactly the vocabulary in force, so a changed list needs a new version', () => {
    expect([...REASON_CODES].sort()).toEqual(PUBLISHED[REASON_CODE_REGISTRY_VERSION]);
    expect(Math.max(...Object.keys(PUBLISHED).map(Number))).toBe(REASON_CODE_REGISTRY_VERSION);
  });

  it('is recorded beside whatever else an output records', () => {
    expect(withReasonCodeRegistry({ config: 1 })).toEqual({
      config: 1,
      reason_code_registry_version: REASON_CODE_REGISTRY_VERSION,
    });
    expect(withReasonCodeRegistry(null)).toEqual({
      reason_code_registry_version: REASON_CODE_REGISTRY_VERSION,
    });
  });
});
