// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M.5.2a — the treasury side of three-source reconciliation, consuming the
// shipped WS-L machinery.  Per (treasury, asset) the worker compares:
//
//   1. the PRODUCT LEDGER — finalized deposits minus the payouts the ledger made;
//   2. KNOMOSIS RECEIPTS — the same, with only the deposits whose finality
//      receipt was actually written (WS-L.3.4c);
//   3. the OBSERVED balance — what the ledger says the treasury account holds.
//
// The result is ZERO-OR-EXPLAINED (§28.3).  The treasury account has no key, so
// nothing but a deposit or a passed payout moves it, and anybody may pay into it
// without Licio.  So MORE money than the books say is `explained`; LESS is
// `divergent`, and so is a receipt that never arrived within the grace window
// (an incomplete audit trail, what WS-L.3.4a flags as a mismatch): a critical
// alert, the treasury row marked divergent, and a HARD BLOCK on cap/mode
// expansion (consumed by the WS-M.1.1b transition gate).  Snapshots are
// append-only.

import { decCompare, decSub, decSum } from '@licio/governance';
import { ledgerTreasuryAccount } from '@licio/shared';
import type { KnomosisGateway } from '../knomosis/gateway.js';
import { pinnedDeployment } from '../knomosis/pin.js';
import type { GovernanceProposalRecord, GovernanceProposalStore } from '../knomosis/stores.js';
import { appendChainedAudit } from './audit-chain.js';
import type { IntentDeps } from './intents.js';
import { proposalStanding } from './proposal-standing.js';
import type {
  PaymentIntentRecord,
  PaymentIntentStore,
  SnapshotRecord,
  SnapshotStore,
} from './stores.js';

/** Walk a treasury's complete intent history (keyset pages of 1,000). */
export async function allIntentsForTreasury(
  intents: PaymentIntentStore,
  treasuryId: string,
): Promise<PaymentIntentRecord[]> {
  const all: PaymentIntentRecord[] = [];
  let after: string | null = null;
  for (;;) {
    const page = await intents.listByTreasuryPage(treasuryId, after, 1_000);
    all.push(...page);
    if (page.length < 1_000) return all;
    after = page[page.length - 1]?.paymentIntentId ?? null;
    if (after === null) return all;
  }
}

export interface TreasuryReconciliationDeps extends IntentDeps {
  snapshots: SnapshotStore;
  proposals: GovernanceProposalStore;
  gateway: () => KnomosisGateway | null;
  alert: (event: string, meta: Record<string, unknown>) => void;
  /** How long a receipt may lag a finalized deposit before the gap stops being
   *  explainable (default: one reconciliation cadence). */
  reconciliationGraceMs: () => number;
}

/** `a − b`, or zero when that is less: a payout of money that came in without
 *  Licio would otherwise make the books negative. */
function booked(deposits: string[], payouts: string): string {
  const net = decSub(decSum(deposits), payouts);
  return net.startsWith('-') ? '0' : net;
}

const total = (rows: readonly GovernanceProposalRecord[]): string =>
  decSum(rows.map((row) => row.requestedAmount ?? '0'));

const larger = (a: string, b: string): string => (decCompare(a, b) > 0 ? a : b);

/**
 * Reconcile ONE treasury across every asset it has ever moved.  Returns the
 * appended snapshots, none while the ledger cannot be read.  Runs on the
 * scheduler cadence (WS-M.5.2a).
 */
export async function reconcileTreasury(
  deps: TreasuryReconciliationDeps,
  treasuryId: string,
): Promise<SnapshotRecord[]> {
  const treasury = await deps.treasuries.getById(treasuryId);
  if (treasury === null) return [];
  // The books first and the ledger second: money that moves in between then
  // shows as a surplus, or as a payout that is looked up below.
  // The FULL intent history via keyset pages — a fixed newest-N slice would
  // silently drop older finalized rows and mask divergences on busy treasuries.
  const intents = await allIntentsForTreasury(deps.intents, treasuryId);
  const payouts = await deps.proposals.listLedgerPayouts(treasury.roomId, null);
  const held = await deps.gateway()?.getBalances(ledgerTreasuryAccount(treasury.ledgerRoom));
  if (held === undefined || held.kind === 'unavailable') return [];
  const balances = held.kind === 'ok' ? held.value.balances : {};
  const resources = pinnedDeployment(treasury.deploymentId)?.resources ?? {};

  const assets = new Set<string>([...treasury.acceptedAssets, ...intents.map((i) => i.asset)]);
  for (const { asset } of payouts) if (asset !== null) assets.add(asset);
  const snapshots: SnapshotRecord[] = [];
  const observedBalances: Record<string, string> = {};
  let anyDivergent = false;
  let anyLagging = false;

  const graceCutoffMs = deps.now() - deps.reconciliationGraceMs();
  for (const asset of assets) {
    const observed = balances[resources[asset] ?? ''] ?? '0';
    observedBalances[asset] = observed;
    const deposits = intents.filter(
      (intent) => intent.asset === asset && intent.executionState === 'finalized',
    );
    const ofAsset = payouts.filter((row) => row.asset === asset);
    let paid = total(ofAsset.filter((row) => row.executedAt !== null));
    const amounts = deposits.map((intent) => intent.amount);
    let product = booked(amounts, paid);
    if (decCompare(observed, product) < 0) {
      // A payout may have been made whose event has not been read yet.
      const unread: GovernanceProposalRecord[] = [];
      for (const row of ofAsset) {
        if (row.executedAt !== null) continue;
        if ((await proposalStanding(deps, row)).state === 'enacted') unread.push(row);
      }
      paid = decSum([paid, total(unread)]);
      product = booked(amounts, paid);
    }
    const unreceipted = deposits.filter((intent) => intent.receiptId === null);
    const receipts = booked(
      deposits.filter((intent) => intent.receiptId !== null).map((intent) => intent.amount),
      paid,
    );
    // The smallest and the largest of the three are never further apart than
    // this: receipts never exceed the product ledger.
    const high = larger(product, observed);
    const low = decCompare(receipts, observed) < 0 ? receipts : observed;
    const missing = decCompare(observed, product) < 0;
    const overdue = unreceipted.some((intent) => Date.parse(intent.updatedAt) < graceCutoffMs);

    let result: SnapshotRecord['result'] = 'synced';
    let explanation: Record<string, unknown> | null = null;
    if (missing || overdue) {
      result = 'divergent';
      anyDivergent = true;
    } else if (unreceipted.length > 0 || decCompare(observed, product) > 0) {
      // Explained REQUIRES the concrete items (WS-M.5.2a: an `explained`
      // result must reference what explains it, never a bare label).
      result = 'explained';
      if (unreceipted.length > 0) anyLagging = true;
      explanation = {
        awaiting_receipt_payment_intent_ids: unreceipted.map((intent) => intent.paymentIntentId),
        received_beyond_the_books: decSub(observed, product),
      };
    }

    const snapshot: SnapshotRecord = {
      snapshotId: deps.uuid(),
      treasuryId,
      asset,
      productLedgerBalance: product,
      receiptsBalance: receipts,
      onchainObservedBalance: observed,
      gap: decSub(high, low),
      explanation,
      result,
      observedAt: new Date(deps.now()).toISOString(),
    };
    await deps.snapshots.append(snapshot);
    snapshots.push(snapshot);
  }

  // Publish the treasury-level state: any divergent asset marks the treasury
  // divergent (the expansion blocker); a receipt still on its way keeps it
  // pending; otherwise the OBSERVED balances become the dashboard's.
  const nowIso = new Date(deps.now()).toISOString();
  if (anyDivergent) {
    await deps.treasuries.setReconciliation(treasuryId, 'divergent', null, null);
    deps.alert('wsm.treasury.reconciliation_divergent', {
      treasury_id: treasuryId,
      room_id: treasury.roomId,
      action: 'treasury_freeze_review_requested',
    });
  } else if (anyLagging) {
    await deps.treasuries.setReconciliation(treasuryId, 'pending', null, null);
  } else {
    await deps.treasuries.setReconciliation(treasuryId, 'synced', observedBalances, nowIso);
  }
  await appendChainedAudit(deps, {
    roomId: treasury.roomId,
    actionType: 'reconciliation_snapshot',
    actorUserId: null,
    details: {
      treasury_id: treasuryId,
      results: snapshots.map((s) => ({ asset: s.asset, result: s.result, gap: s.gap })),
    },
    treasuryId,
  });
  return snapshots;
}

/** §28.3: cap/mode expansion is allowed only with no unexplained divergence. */
export async function canExpandWsmTreasury(
  deps: Pick<TreasuryReconciliationDeps, 'treasuries'>,
  roomId: string,
): Promise<{ allowed: boolean; reason: string | null }> {
  const treasury = await deps.treasuries.getByRoom(roomId);
  if (treasury === null) return { allowed: true, reason: null }; // nothing to diverge
  return treasury.reconciliationState === 'divergent'
    ? {
        allowed: false,
        reason: 'The treasury has an unexplained reconciliation divergence (§28.3).',
      }
    : { allowed: true, reason: null };
}
