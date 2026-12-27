// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a room may pay out (GL.7): the law pack's spending caps, and the money
// that is there.  Asked when a payout is proposed and again when its vote is
// opened, as of the first moment it could be paid.  It is not asked when the
// payout is made: by then the members have decided and only the steward's cancel
// stops it, and the ledger itself checks the balance.

import {
  decCompare,
  decSum,
  evaluateTreasuryAction,
  type LawPack,
  LEDGER_TURN_SECONDS,
  type LedgerVoteRule,
  PAYOUT_CATEGORY,
  type TreasuryCategory,
} from '@licio/governance';
import { ledgerTreasuryAccount } from '@licio/shared';
import { pinnedDeployment } from '../knomosis/pin.js';
import type { GovernanceProposalStore, KnomosisActionStore } from '../knomosis/stores.js';
import { mapBounded } from '../lib/concurrency.js';
import { paidBy } from './payouts-made.js';
import { type TreasuryGovernanceError, tgErr } from './profile.js';
import { PENDING_STATES, proposalStanding, type StandingDeps } from './proposal-standing.js';
import type { TreasuryRecord } from './stores.js';

export interface PayoutLimitDeps extends StandingDeps {
  proposals: GovernanceProposalStore;
  actions: KnomosisActionStore;
}

export interface PayoutRequest {
  /** Its own row, which must not count against it. */
  proposalId: string;
  category: TreasuryCategory;
  asset: string;
  amount: string;
  /** What leaves the treasury: a held grant also takes the deposit for a jury. */
  taken: string;
  /** The first moment it could be paid. */
  payableAt: number;
}

/** The earliest a payout could be paid whose vote opens at `opensAt` under this
 *  rule, which is the one the ledger holds for the room.  The ledger counts
 *  whole turns and the one the vote opens in as the first of them, however late
 *  in it that is, so up to a turn less may pass. */
export function payableAt({ window, delay }: LedgerVoteRule, opensAt: number): number {
  return opensAt + Number(window + delay - 1n) * LEDGER_TURN_SECONDS * 1000;
}

export async function payoutObjection(
  deps: PayoutLimitDeps,
  treasury: TreasuryRecord,
  pack: LawPack,
  payout: PayoutRequest,
): Promise<TreasuryGovernanceError | null> {
  if (treasury.reconciliationState === 'divergent') {
    return tgErr(409, 'treasury_divergent', 'The treasury’s books do not match the ledger.');
  }
  const payableAt = new Date(payout.payableAt).toISOString();
  const { caps, minIntervalSeconds } = pack.treasury;
  const reach = Math.max(minIntervalSeconds, ...caps.map((cap) => cap.windowSeconds));
  const rows = await deps.proposals.listLedgerPayouts(
    treasury.roomId,
    new Date(payout.payableAt - reach * 1000).toISOString(),
  );
  // On their way to the ledger.  Read before the ledger is: one that lands in
  // between is found there.
  const unsettled = await Promise.all([
    deps.actions.listUnsettledByRoom(treasury.roomId, 'payout_proposal'),
    deps.actions.listUnsettledByRoom(treasury.roomId, 'deal_proposal'),
  ]);
  const opening = new Set(
    unsettled.flat().map((action) => action.signedAction.message['proposalId']),
  );
  const others = await mapBounded(
    rows.filter((row) => row.proposalId !== payout.proposalId),
    8,
    async (row) => ({
      row,
      state: row.executedAt === null ? (await proposalStanding(deps, row)).state : 'enacted',
    }),
  );
  const history: { category: TreasuryCategory; amount: string; timestamp: string }[] = [];
  const promised: string[] = [];
  for (const other of others) {
    if (!other.ok || other.value.state === 'unavailable') return ledgerAway();
    const { row, state } = other.value;
    const pending = PENDING_STATES.has(state) || (state === 'ready' && opening.has(row.proposalId));
    if (!pending && state !== 'enacted') continue;
    const amount = paidBy(row);
    history.push({
      category: PAYOUT_CATEGORY[row.proposalType] ?? payout.category,
      amount,
      timestamp: row.executedAt ?? payableAt,
    });
    if (pending && row.asset === payout.asset) promised.push(amount);
  }
  const verdict = evaluateTreasuryAction(
    {
      category: payout.category,
      amount: payout.amount,
      asset: payout.asset,
      coiDeclared: true,
      // The ledger's own delay is at least the pack's timelock.
      proposedAt: new Date(deps.now()).toISOString(),
      targetAllocation: null,
    },
    pack.treasury,
    history,
    { cryptoEnabled: true, now: payableAt },
  );
  if (!verdict.accepted) return tgErr(409, verdict.code, verdict.reason);

  const balances = await deps.gateway()?.getBalances(ledgerTreasuryAccount(treasury.ledgerRoom));
  if (balances === undefined || balances.kind === 'unavailable') return ledgerAway();
  const resource = pinnedDeployment(treasury.deploymentId)?.resources[payout.asset] ?? '';
  const held = balances.kind === 'ok' ? (balances.value.balances[resource] ?? '0') : '0';
  if (decCompare(decSum([payout.taken, ...promised]), held) > 0) {
    return tgErr(409, 'insufficient_funds', 'The treasury cannot cover this proposal.');
  }
  return null;
}

export const ledgerAway = (): TreasuryGovernanceError =>
  tgErr(503, 'gateway_unavailable', 'The Knomosis ledger is not available.');
