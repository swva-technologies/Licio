// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M.4.2c — who may be a voter, and how a room's vote can end.

import { z } from 'zod';

/** What Licio knows about a member who asks to be a voter.  null = unknown. */
export const voterFactsSchema = z.object({
  userId: z.string().min(1).max(128),
  membershipDays: z.number().int().min(0).nullable(),
  contributionCount: z.number().int().min(0).nullable(),
  verifiedIdentity: z.boolean(),
  /** Days since the wallet that would vote was linked; null before one is chosen. */
  walletAgeDays: z.number().int().min(0).nullable(),
});
export type VoterFacts = z.infer<typeof voterFactsSchema>;

export const ELIGIBILITY_REJECTION_CODES = [
  'not_designated_signer',
  'membership_too_new',
  'insufficient_contributions',
  'identity_unverified',
  'wallet_cooling_off',
  'facts_unavailable',
] as const;

export type EligibilityDecision =
  | { readonly eligible: true; readonly reason: string }
  | {
      readonly eligible: false;
      readonly code: (typeof ELIGIBILITY_REJECTION_CODES)[number];
      readonly reason: string;
    };

/** How a law-pack fixture says a vote stands. */
export const VOTE_OUTCOMES = ['open', 'passed', 'rejected'] as const;
