// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { ledgerVoteRules } from '../ledger-rules.js';
import type { LawPack } from '../schemas/law-pack.js';

const timing = { votingSeconds: 3600, challengeSeconds: 361, executionSeconds: 720 };
const pack = {
  allowedProposalTypes: ['capped_grant', 'bounty', 'charter_update', 'steward_rotation'],
  quorumRules: {
    capped_grant: { minFraction: 0.07 },
    bounty: { minFraction: 0.2 },
    charter_update: { minFraction: 0.33333 },
    steward_rotation: { minFraction: 0.3 },
  },
  thresholdRules: {
    capped_grant: { minAffirmativeFraction: 0.667 },
    bounty: { minAffirmativeFraction: 0.5, minApprovals: 3 },
    charter_update: { minAffirmativeFraction: 0.99985 },
    steward_rotation: { minAffirmativeFraction: 0.5 },
  },
  treasury: { timelockSeconds: 0 },
  timelockRules: { capped_grant: { seconds: 7200 }, charter_update: { seconds: 60 } },
} as unknown as LawPack;

describe('ledgerVoteRules', () => {
  it('gives each class the strictest of its types, in turns and basis points', () => {
    expect(ledgerVoteRules(pack, timing)).toEqual({
      payoutRule: {
        quorumBps: 2000n,
        thresholdBps: 6670n,
        minApprovals: 3n,
        window: 10n,
        delay: 20n,
        grace: 2n,
      },
      charterRule: {
        quorumBps: 3334n,
        thresholdBps: 9999n,
        minApprovals: 1n,
        window: 10n,
        delay: 2n,
        grace: 2n,
      },
    });
  });

  it('waits out the treasury’s own timelock before a payout, and only there', () => {
    const slow = { ...pack, treasury: { ...pack.treasury, timelockSeconds: 10_800 } };
    const { payoutRule, charterRule } = ledgerVoteRules(slow, timing);
    expect([payoutRule.delay, charterRule.delay]).toEqual([30n, 2n]);
  });

  it('does not round a whole number of basis points up', () => {
    const one = { ...pack, allowedProposalTypes: ['capped_grant'] };
    expect(ledgerVoteRules(one, timing).payoutRule.quorumBps).toBe(700n);
  });

  it('needs everybody where the pack has no rule or no type', () => {
    const rules = ledgerVoteRules({ ...pack, allowedProposalTypes: ['law_pack_upgrade'] }, timing);
    const everybody = { quorumBps: 10_000n, thresholdBps: 9_999n };
    expect(rules).toMatchObject({ charterRule: everybody, payoutRule: everybody });
  });
});
