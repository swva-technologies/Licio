// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the ledger has paid out of a room's treasury (GL.7).  Anyone may enact a
// payout that passed, with Licio or without it, so the proposals say what left
// the account and not Licio's own actions or receipts.

import { dealDeposit, decCompare, decSum } from '@licio/governance';
import { gatewayProposalSchema } from '../knomosis/gateway-schemas.js';
import type { LedgerEffect } from '../knomosis/room-events.js';
import type { GovernanceProposalRecord, GovernanceProposalStore } from '../knomosis/stores.js';
import { proposalStanding, type StandingDeps } from './proposal-standing.js';

const total = (rows: readonly GovernanceProposalRecord[]): string => decSum(rows.map(paidBy));

/** What an effect takes out of the treasury: a held grant also takes the deposit
 *  that pays a jury. */
export function takenBy(effect: LedgerEffect): string {
  if (effect.kind === 'payout') return `${effect.amount}`;
  if (effect.kind !== 'deal') return '0';
  const { amount, minJurorPay } = effect.terms;
  return `${amount + dealDeposit(amount, minJurorPay)}`;
}

export const effectOf = (row: GovernanceProposalRecord): LedgerEffect =>
  gatewayProposalSchema.shape.effect.parse(row.ledgerEffect);

/** What a held grant that is closed has given back: what the payee and the jurors
 *  did not get. */
export function givenBack(row: GovernanceProposalRecord): string {
  const back = row.ledgerResult?.['toPayer'];
  return typeof back === 'string' ? back : '0';
}

/** What a payout has cost the treasury, or would. */
export const paidBy = (row: GovernanceProposalRecord): string =>
  `${BigInt(takenBy(effectOf(row))) - BigInt(givenBack(row))}`;

/**
 * The sum of an asset's payouts.  While the ones Licio has read the events of
 * come to less than `atLeast`, the ledger is asked about the others: one may
 * have been made whose event has not been read yet.  Null when it cannot say.
 */
export async function payoutsMade(
  deps: StandingDeps & { proposals: GovernanceProposalStore },
  roomId: string,
  asset: string,
  atLeast: string,
): Promise<string | null> {
  const rows = (await deps.proposals.listLedgerPayouts(roomId, null)).filter(
    (row) => row.asset === asset,
  );
  const paid = total(rows.filter((row) => row.executedAt !== null));
  if (decCompare(paid, atLeast) >= 0) return paid;
  const unread: GovernanceProposalRecord[] = [];
  for (const row of rows) {
    if (row.executedAt !== null) continue;
    const { state } = await proposalStanding(deps, row);
    if (state === 'unavailable') return null;
    if (state === 'enacted') unread.push(row);
  }
  return decSum([paid, total(unread)]);
}
