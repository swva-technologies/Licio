// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where a room's proposal stands (GL.7).  The ledger is asked every time and no
// verdict is stored: Licio's row holds the text and the effect, the ledger the
// counts, and the state follows from its record and its current turn.

import { LEDGER_TURN_SECONDS, ledgerVoteStanding, PAYOUT_CATEGORY } from '@licio/governance';
import type { LedgerVoteWire, ProductionProposal, ProductionProposalState } from '@licio/shared';
import { hashFinancialWalletAddress } from '../identity/siwe.js';
import type { KnomosisGateway } from '../knomosis/gateway.js';
import type { GatewayProposal } from '../knomosis/gateway-schemas.js';
import { canonicalText } from '../knomosis/room-events.js';
import type { FinancialWalletStore, GovernanceProposalRecord } from '../knomosis/stores.js';
import type { TreasuryStore } from './stores.js';

export interface StandingDeps {
  treasuries: TreasuryStore;
  gateway: () => KnomosisGateway | null;
  now: () => number;
}

export interface ProposalStanding {
  state: ProductionProposalState;
  /** The ledger's counts; null while it has no vote on it. */
  vote: LedgerVoteWire | null;
}

/** The states in which a payout may still be made. */
export const PENDING_STATES: ReadonlySet<ProductionProposalState> = new Set([
  'voting',
  'waiting',
  'enactable',
]);

const UNAVAILABLE: ProposalStanding = { state: 'unavailable', vote: null };

export async function proposalStanding(
  deps: StandingDeps,
  proposal: GovernanceProposalRecord,
): Promise<ProposalStanding> {
  const treasury = await deps.treasuries.getByRoom(proposal.roomId);
  const read = await deps
    .gateway()
    ?.getProposal(treasury?.ledgerRoom ?? '', proposal.ledgerNumber ?? '');
  if (treasury === null || read === undefined || read.kind === 'unavailable') return UNAVAILABLE;
  if (read.kind === 'missing') {
    const { deliberationEndsAt } = proposal;
    const discussed = deliberationEndsAt == null || Date.parse(deliberationEndsAt) <= deps.now();
    return { state: discussed ? 'ready' : 'deliberating', vote: null };
  }
  // Somebody else took the number.  The row gets another as soon as the event
  // of theirs is read (`room-ledger.ts`).
  if (canonicalText(read.value.effect) !== canonicalText(proposal.ledgerEffect)) return UNAVAILABLE;
  return ledgerStanding(read.value, deps.now());
}

function ledgerStanding(record: GatewayProposal, now: number): ProposalStanding {
  const standing = ledgerVoteStanding(record);
  // The ledger counts in turns; its own turn is the one that is now.
  const at = (turn: bigint): string =>
    new Date(now + Number(turn - record.turn) * LEDGER_TURN_SECONDS * 1000).toISOString();
  return {
    state: standing.state,
    vote: {
      approve: `${record.approve}`,
      reject: `${record.reject}`,
      abstain: `${record.abstain}`,
      electorate: `${record.electorate}`,
      quorum_bps: `${record.rule.quorumBps}`,
      threshold_bps: `${record.rule.thresholdBps}`,
      min_approvals: `${record.rule.minApprovals}`,
      passing: standing.passing,
      confirming: record.confirming,
      voting_ends_at: at(standing.votingEnds),
      enactable_from: at(standing.enactableFrom),
      enactable_until: at(standing.enactableUntil),
    },
  };
}

/** Whether an address is one of this member's linked wallets. */
export async function ownsWallet(
  deps: { wallets: FinancialWalletStore; masterSecret: string },
  userId: string,
  address: string,
): Promise<boolean> {
  const hash = hashFinancialWalletAddress(deps.masterSecret, address.toLowerCase());
  return (await deps.wallets.listByUser(userId, false)).some((w) => w.addressHashHex === hash);
}

/** Whether this member proposed it and disclosed a conflict, or is paid by it:
 *  Licio then offers them no ballot. */
export async function isConflicted(
  deps: { wallets: FinancialWalletStore; masterSecret: string },
  proposal: GovernanceProposalRecord,
  userId: string,
): Promise<boolean> {
  if (proposal.proposerUserId === userId && proposal.conflictDisclosures !== null) return true;
  return proposal.recipientRef !== null && ownsWallet(deps, userId, proposal.recipientRef);
}

/** A production proposal as its reader sees it. */
export async function productionProposalView(
  deps: StandingDeps & { wallets: FinancialWalletStore; masterSecret: string },
  proposal: GovernanceProposalRecord,
  viewerUserId: string | null,
): Promise<ProductionProposal> {
  const { state, vote } = await proposalStanding(deps, proposal);
  return {
    proposal_id: proposal.proposalId,
    room_id: proposal.roomId,
    proposer_user_id: proposal.proposerUserId,
    proposal_type: proposal.proposalType,
    title: proposal.title,
    plain_language_summary: proposal.plainLanguageSummary,
    category: PAYOUT_CATEGORY[proposal.proposalType] ?? null,
    requested_amount: proposal.requestedAmount,
    asset: proposal.asset,
    recipient_ref: proposal.recipientRef,
    conflict_disclosures: proposal.conflictDisclosures,
    risk_assessment: proposal.riskAssessment,
    requested_action: proposal.requestedAction,
    expected_deliverable: proposal.expectedDeliverable,
    law_pack_version_id: proposal.lawPackVersionId ?? null,
    opened_elsewhere: proposal.deliberationEndsAt == null,
    state,
    vote,
    challenge_state: proposal.challengeState,
    deliberation_ends_at: proposal.deliberationEndsAt ?? null,
    viewer_conflicted: viewerUserId !== null && (await isConflicted(deps, proposal, viewerUserId)),
    created_at: proposal.createdAt,
    enacted_at: proposal.executedAt,
  };
}
