// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M maintenance sweeps, run from the lease-guarded knomosis tick (the house
// pattern: each task in its own try/catch, each ITEM inside a task isolated
// from its siblings; every task idempotent):
//
//  - intent expiry (WS-M.3.1b): timed pre-submission intents → abandoned;
//  - intent reconciliation (WS-M.3.1b/d): action-record states → intent states,
//    receipts attached at finality;
//  - the voter lists (GL.7): the registrar writes every role that is due;
//  - treasury reconciliation (WS-M.5.2a): the zero-or-explained three-source
//    snapshot per treasury (divergence alerts + the §28.3 expansion block).

import { mapBounded } from '../lib/concurrency.js';
import { abandonExpiredReorgs, expireIntents, reconcileIntents } from './intents.js';
import type { TreasuryServices } from './services.js';
import { reconcileTreasury } from './treasury-reconciliation.js';
import { syncVoters } from './voters.js';

/** Treasuries swept in parallel per tick.  Bounded, not unbounded: the
 *  per-item work is a burst of independent queries against the shared pool, so
 *  a wide fan-out would starve the request path this tick shares a process
 *  with.  Same order of magnitude as the sibling sweeps
 *  (`REMODERATION_SWEEP_CONCURRENCY`, the debate sweeps). */
const WSM_SWEEP_CONCURRENCY = 4;

export type WsmSchedulerTask =
  | 'wsm_intent_expiry'
  | 'wsm_intent_reconcile'
  | 'wsm_intent_reorg_recovery'
  | 'wsm_voter_sync'
  | 'wsm_treasury_reconcile';

export async function runWsmTick(
  services: TreasuryServices,
  onError: (error: unknown, task: WsmSchedulerTask) => void = () => {},
): Promise<void> {
  // RECOVER, then reap.  Reconcile attaches the durable action a died-mid-flow
  // client left behind (W13), taking the intent out of the timed states; expiry
  // then abandons only what is genuinely dead.  The other order let one tick
  // reap the very intent the next line would have rescued — the reaper is
  // guarded independently (`expireIntents` will not abandon an intent whose
  // action exists), but the order should not need the guard to be right.
  try {
    await reconcileIntents(services);
  } catch (error) {
    onError(error, 'wsm_intent_reconcile');
  }
  try {
    await expireIntents(services);
  } catch (error) {
    onError(error, 'wsm_intent_expiry');
  }
  try {
    // A reorg that never re-confirms within its grace window is abandoned for a
    // clean terminal audit trail (runs AFTER reconcile, so a re-confirmed reorg
    // recovers first).
    await abandonExpiredReorgs(services);
  } catch (error) {
    onError(error, 'wsm_intent_reorg_recovery');
  }
  try {
    await syncVoters(services, (error) => onError(error, 'wsm_voter_sync'));
  } catch (error) {
    onError(error, 'wsm_voter_sync');
  }
  try {
    const treasuries = await services.treasuries.listAll();
    // ISOLATED PER TREASURY — the poison-item philosophy the sibling knomosis
    // tick follows for deployments: one treasury whose ledger walk throws must
    // not leave every later one unreconciled, on this tick and the next.
    for (const outcome of await mapBounded(treasuries, WSM_SWEEP_CONCURRENCY, (treasury) =>
      reconcileTreasury(services, treasury.treasuryId),
    )) {
      if (!outcome.ok) onError(outcome.error, 'wsm_treasury_reconcile');
    }
  } catch (error) {
    onError(error, 'wsm_treasury_reconcile');
  }
}
