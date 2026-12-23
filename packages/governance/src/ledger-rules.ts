// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A law-pack's voting rules as the Knomosis ledger takes them (GL.7).
//
// The ledger has two rules per room, one for payouts and one for its charter and
// officers, while a pack has one per proposal type.  Each class gets the
// strictest of its types, so no type is ever easier to pass than its pack says.

import type { LedgerVoteRule } from './ledger-vote.js';
import type { LawPack, TreasuryCategory } from './schemas/law-pack.js';

/** How long one of the ledger's turns takes: the unit of every rule. */
export const LEDGER_TURN_SECONDS = 360;

/** The proposal types that pay money out, and the spend cap each falls under. */
export const PAYOUT_CATEGORY: Readonly<Record<string, TreasuryCategory>> = {
  capped_grant: 'grant',
  bounty: 'bounty',
};

/** The parts of a vote's timing that are the platform's and not the pack's. */
export interface LedgerVoteTiming {
  readonly votingSeconds: number;
  /** The least time between the vote and the enactment, for challenges. */
  readonly challengeSeconds: number;
  readonly executionSeconds: number;
}

const BPS = 10_000;
/** The highest share of approvals a rule can ask for.  The ledger's bar is
 *  exceeded and never met, so one of 100 % could not be passed at all. */
export const MAX_THRESHOLD = (BPS - 1) / BPS;
const isPayout = (type: string): boolean => PAYOUT_CATEGORY[type] !== undefined;
const turns = (seconds: number): bigint => BigInt(Math.ceil(seconds / LEDGER_TURN_SECONDS));
/** Rounded up, past the noise of a float such as `0.07 * 10_000`. */
const bps = (fraction: number): number => Math.ceil(fraction * BPS - 1e-6);

function strictest(pack: LawPack, types: string[], timing: LedgerVoteTiming): LedgerVoteRule {
  // A type without a rule, and a class nobody may propose in, needs everybody.
  const of = (fraction: (type: string) => number | undefined) =>
    types.length === 0 ? BPS : Math.max(...types.map((type) => bps(fraction(type) ?? 1)));
  const delay = Math.max(
    timing.challengeSeconds,
    types.some(isPayout) ? pack.treasury.timelockSeconds : 0,
    ...types.map((type) => pack.timelockRules?.[type]?.seconds ?? 0),
  );
  return {
    quorumBps: BigInt(of((type) => pack.quorumRules?.[type]?.minFraction)),
    // Only the bar for a missing rule is above it: a pack with one is not valid.
    thresholdBps: BigInt(
      Math.min(
        BPS - 1,
        of((type) => pack.thresholdRules?.[type]?.minAffirmativeFraction),
      ),
    ),
    minApprovals: BigInt(
      Math.max(1, ...types.map((type) => pack.thresholdRules?.[type]?.minApprovals ?? 1)),
    ),
    window: turns(timing.votingSeconds),
    delay: turns(delay),
    grace: turns(timing.executionSeconds),
  };
}

/** The two rules a room with this pack is opened with. */
export function ledgerVoteRules(
  pack: LawPack,
  timing: LedgerVoteTiming,
): { readonly charterRule: LedgerVoteRule; readonly payoutRule: LedgerVoteRule } {
  const types = pack.allowedProposalTypes;
  return {
    charterRule: strictest(
      pack,
      types.filter((type) => !isPayout(type)),
      timing,
    ),
    payoutRule: strictest(pack, types.filter(isPayout), timing),
  };
}
