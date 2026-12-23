// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M.4.2c — may a member be on their room's list of voters (§17.5)?  Pure and
// deterministic: every fact is passed in, so the registrar and the law-pack
// fixtures run the same rules.  The ledger gives each voter one vote, so there
// is no weight to work out.

import type { EligibilityRules, LawPack } from './schemas/law-pack.js';
import type { EligibilityDecision, VoterFacts } from './schemas/voting.js';

/** A pack without rules asks nothing beyond membership. */
const NO_RULES: EligibilityRules = {
  minMembershipDays: 0,
  minContributions: 0,
  requireVerifiedIdentity: false,
  newWalletCoolingOffDays: 0,
};

/** Voters control the room's money, so a fact that cannot be verified refuses. */
export function checkVoterEligibility(
  facts: VoterFacts,
  pack: Pick<LawPack, 'eligibility' | 'weightModel' | 'multisig'>,
): EligibilityDecision {
  const refuse = (
    code: Extract<EligibilityDecision, { eligible: false }>['code'],
    reason: string,
  ): EligibilityDecision => ({ eligible: false, code, reason });
  const rules = pack.eligibility ?? NO_RULES;
  const { membershipDays, contributionCount, walletAgeDays } = facts;
  if (pack.weightModel === 'multisig_steward' && !pack.multisig?.signers.includes(facts.userId)) {
    return refuse('not_designated_signer', 'Only this room’s designated signers vote.');
  }
  if (membershipDays === null || contributionCount === null) {
    return refuse(
      'facts_unavailable',
      'Membership or contribution history could not be verified; try again later.',
    );
  }
  if (membershipDays < rules.minMembershipDays) {
    return refuse(
      'membership_too_new',
      `Membership of ${membershipDays}d is below the required ${rules.minMembershipDays}d.`,
    );
  }
  if (contributionCount < rules.minContributions) {
    return refuse(
      'insufficient_contributions',
      `${contributionCount} contributions is below the required ${rules.minContributions}.`,
    );
  }
  if (rules.requireVerifiedIdentity && !facts.verifiedIdentity) {
    return refuse('identity_unverified', 'Voting here requires a verified identity.');
  }
  if (walletAgeDays !== null && walletAgeDays < rules.newWalletCoolingOffDays) {
    return refuse(
      'wallet_cooling_off',
      `A wallet linked ${walletAgeDays}d ago is inside the ${rules.newWalletCoolingOffDays}d cooling-off.`,
    );
  }
  return { eligible: true, reason: 'Meets the room’s eligibility requirements.' };
}
