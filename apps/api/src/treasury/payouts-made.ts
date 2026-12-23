// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the ledger has paid out of a room's treasury (GL.7).  Anyone may enact a
// payout that passed, with Licio or without it, so the proposals say what left
// the account and not Licio's own actions or receipts.

import { decCompare, decSum } from '@licio/governance';
import type { GovernanceProposalRecord, GovernanceProposalStore } from '../knomosis/stores.js';
import { proposalStanding, type StandingDeps } from './proposal-standing.js';

const total = (rows: readonly GovernanceProposalRecord[]): string =>
  decSum(rows.map((row) => row.requestedAmount ?? '0'));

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
