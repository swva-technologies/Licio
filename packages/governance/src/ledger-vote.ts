// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where a room's proposal stands on the Knomosis ledger (GL.7,
// `docs/planning/24-room-votes-on-the-ledger.md`).
//
// The ledger keeps the counts and never a verdict: whether a proposal passed
// follows from them, the rule it was opened under and the current turn.  This
// mirrors `Proposal.passes` and `Proposal.enactable` of Knomosis's
// `LegalKernel/Governance/Action.lean`, which decide what the ledger does.

/** The rule a proposal is voted under: shares in basis points, times in turns. */
export interface LedgerVoteRule {
  readonly quorumBps: bigint;
  readonly thresholdBps: bigint;
  /** The least number of approvals: N, where N of the voters must approve. */
  readonly minApprovals: bigint;
  readonly window: bigint;
  readonly delay: bigint;
  readonly grace: bigint;
}

/** What the ledger keeps of a proposal, and the turn it is now. */
export interface LedgerVoteRecord {
  readonly rule: LedgerVoteRule;
  readonly opened: bigint;
  readonly turn: bigint;
  readonly electorate: bigint;
  readonly approve: bigint;
  readonly reject: bigint;
  readonly abstain: bigint;
  readonly outcome: 'pending' | 'enacted' | 'cancelled';
}

/**
 * `voting`: ballots count.  `rejected`: the vote is over and did not pass.
 * `waiting`: it passed, and the delay before it may be enacted is running.
 * `enactable`: anyone may enact it.  `lapsed`: nobody did in time.
 */
export type LedgerVoteState =
  'voting' | 'rejected' | 'waiting' | 'enactable' | 'lapsed' | 'enacted' | 'cancelled';

export interface LedgerVoteStanding {
  readonly state: LedgerVoteState;
  /** Would it pass if the vote ended with these counts? */
  readonly passing: boolean;
  /** The first turn after the vote, the first it may be enacted in, and the
   *  first it no longer may. */
  readonly votingEnds: bigint;
  readonly enactableFrom: bigint;
  readonly enactableUntil: bigint;
}

const BPS = 10_000n;

export function ledgerVoteStanding(p: LedgerVoteRecord): LedgerVoteStanding {
  const { rule } = p;
  const decided = p.approve + p.reject;
  const passing =
    rule.quorumBps * p.electorate <= BPS * (decided + p.abstain) &&
    rule.thresholdBps * decided < BPS * p.approve &&
    rule.minApprovals <= p.approve;
  const votingEnds = p.opened + rule.window;
  const enactableFrom = votingEnds + rule.delay;
  const enactableUntil = enactableFrom + rule.grace;
  const state = (): LedgerVoteState => {
    if (p.outcome !== 'pending') return p.outcome;
    if (p.turn < votingEnds) return 'voting';
    if (!passing) return 'rejected';
    if (p.turn < enactableFrom) return 'waiting';
    return p.turn < enactableUntil ? 'enactable' : 'lapsed';
  };
  return { state: state(), passing, votingEnds, enactableFrom, enactableUntil };
}
