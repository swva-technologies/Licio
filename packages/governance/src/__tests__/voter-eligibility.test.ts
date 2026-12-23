// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { checkVoterEligibility } from '../voter-eligibility.js';

const facts = {
  userId: 'u1',
  membershipDays: 30,
  contributionCount: 5,
  verifiedIdentity: true,
  walletAgeDays: 7,
};
const pack = {
  eligibility: {
    minMembershipDays: 30,
    minContributions: 5,
    requireVerifiedIdentity: true,
    newWalletCoolingOffDays: 7,
  },
};

describe('checkVoterEligibility', () => {
  it('admits a member who meets every rule exactly', () => {
    expect(checkVoterEligibility(facts, pack)).toMatchObject({ eligible: true });
  });

  it.each([
    [{ membershipDays: 29 }, 'membership_too_new'],
    [{ contributionCount: 4 }, 'insufficient_contributions'],
    [{ verifiedIdentity: false }, 'identity_unverified'],
    [{ walletAgeDays: 6 }, 'wallet_cooling_off'],
    [{ membershipDays: null }, 'facts_unavailable'],
    [{ contributionCount: null }, 'facts_unavailable'],
  ])('refuses %j', (over, code) => {
    expect(checkVoterEligibility({ ...facts, ...over }, pack)).toMatchObject({ code });
  });

  it('refuses unknown facts even when the pack has no rules', () => {
    expect(checkVoterEligibility({ ...facts, walletAgeDays: 0 }, {})).toMatchObject({
      eligible: true,
    });
    expect(checkVoterEligibility({ ...facts, membershipDays: null }, {})).toMatchObject({
      code: 'facts_unavailable',
    });
  });

  it('admits only the named signers of a multisig room', () => {
    const multisig = {
      weightModel: 'multisig_steward' as const,
      multisig: { signers: ['u1', 'u2'], required: 2 },
    };
    expect(checkVoterEligibility(facts, multisig)).toMatchObject({ eligible: true });
    expect(checkVoterEligibility({ ...facts, userId: 'u3' }, multisig)).toMatchObject({
      code: 'not_designated_signer',
    });
  });
});
