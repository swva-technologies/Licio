// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.3.4a/b — three-source reconciliation and divergence detection.  Licio
// compares (1) its own action records, (2) the receipts written for them, and
// (3) the ledger: the event that settled each action, and what each room's
// treasury account holds there.  In-flight submissions are IN-FLIGHT, not
// mismatches.
//
// Divergences classify as warning (small unexplained delta) or critical
// (material delta / lost events); critical fires an un-silenceable alert and
// opens a treasury freeze REVIEW (a human decides — never an automatic freeze),
// and ANY unexplained divergence blocks treasury expansion (§28.3: the gap must
// be zero or explained before expansion).

import { decCompare } from '@licio/governance';
import type { KnomosisGateway } from './gateway.js';
import { pinnedDeployment } from './pin.js';
import type { RoomTreasuryPort } from './ports.js';
import {
  inFlightActions,
  type KnomosisActionRecordEntity,
  type KnomosisActionStore,
  type KnomosisReceiptStore,
  type OnChainEventStore,
  type ReconciliationResultRecord,
  type ReconciliationStore,
  UNCONFIRMED_RECEIPT_STATE,
} from './stores.js';

export interface ReconciliationDeps {
  actions: KnomosisActionStore;
  events: OnChainEventStore;
  receipts: KnomosisReceiptStore;
  reconciliation: ReconciliationStore;
  /** Which ledger account holds a room's money. */
  roomTreasuries: RoomTreasuryPort;
  gateway: () => KnomosisGateway | null;
  config: () => { divergenceCriticalThresholdMinorUnits: string };
  now: () => number;
  uuid: () => string;
  log: (event: string, meta: Record<string, unknown>) => void;
  alert: (event: string, meta: Record<string, unknown>) => void;
}

/** States that are legitimately in flight (never a mismatch on their own).
 *  `settled` is on-chain but PRE-FINALITY (a reorg can still revert it), so it
 *  stays in-flight until it finalizes/reverts rather than being compared against
 *  the finalized/reverted event pair (which would mis-flag it as a mismatch). */
const IN_FLIGHT_STATES = new Set(['submitted', 'accepted', 'settled', 'challenged', 'frozen']);

export interface ActionReconcileOutcome {
  outcome: 'match' | 'mismatch' | 'in_flight';
  detail: string;
}

/**
 * Reconcile ONE action record against BOTH independent sources: the ledger event
 * that applied it (`eventIndexed`) AND the receipt written for it (`receiptState`
 * = the public receipt's `finalState`, or null when NO receipt exists).  The
 * receipt is verified as a genuine third observation — never echoed from the
 * product-DB state — so a missing or disagreeing receipt is itself a divergence
 * (WS-L.3.4a).  Pure decision logic, exported for exhaustive unit testing.
 */
export function decideActionReconciliation(
  record: Pick<KnomosisActionRecordEntity, 'submissionState'>,
  eventIndexed: boolean,
  receiptState: string | null,
): ActionReconcileOutcome {
  const state = record.submissionState;
  if (IN_FLIGHT_STATES.has(state)) {
    // A pending record is noted but not a mismatch by itself (WS-L.3.4a).
    return { outcome: 'in_flight', detail: `in flight (${state})` };
  }
  if (state === 'failed') {
    // Never applied: an event that applied it, or a receipt (written only for a
    // settled action), contradicts the record.
    if (eventIndexed) {
      return { outcome: 'mismatch', detail: 'failed record but the ledger applied it' };
    }
    if (receiptState !== null) {
      return { outcome: 'mismatch', detail: `failed record but receipt ${receiptState}` };
    }
    return { outcome: 'match', detail: 'never applied; no indexed event or receipt' };
  }
  if (!eventIndexed) {
    return { outcome: 'mismatch', detail: `record ${state} but no indexed event` };
  }
  if (receiptState !== state) {
    return { outcome: 'mismatch', detail: `record ${state} vs receipt ${receiptState ?? 'none'}` };
  }
  return { outcome: 'match', detail: 'record agrees with the ledger event and the receipt' };
}

/** Classify a divergence (WS-L.3.4b). */
export function classifyDivergence(
  deltaMinorUnits: string,
  criticalThreshold: string,
): 'warning' | 'critical' {
  return decCompare(deltaMinorUnits, criticalThreshold) >= 0 ? 'critical' : 'warning';
}

/**
 * Run reconciliation for a deployment: every unreconciled action, plus what each
 * room's treasury account should hold.  Appends a result per entity; returns the
 * summary.
 */
export async function reconcileDeployment(
  deps: ReconciliationDeps,
  deploymentId: string,
  limit = 200,
): Promise<{ matched: number; mismatched: number; inFlight: number; halted: boolean }> {
  const nowIso = new Date(deps.now()).toISOString();

  // A halted deployment (lost events) stays halted until the rebuild clears it — reconciliation never silently resumes.
  const unresolved = await deps.reconciliation.listUnresolvedMismatches(deploymentId);
  if (unresolved.some((r) => r.outcome === 'halted_event_gap')) {
    deps.log('knomosis.reconcile.halted', { deployment_id: deploymentId });
    return { matched: 0, mismatched: 0, inFlight: 0, halted: true };
  }

  const records = await deps.actions.listUnreconciled(deploymentId, limit);
  const lowWatermark = await deps.events.latestGatewaySeq(deploymentId);

  let matched = 0;
  let mismatched = 0;
  let inFlight = 0;
  for (const record of records) {
    // Source 2 = the ACTUAL persisted public receipt (its finalState), read
    // per-record — never the product state echoed back at itself.
    const receipt = await deps.receipts.getByAction(record.actionRecordId, 'public');
    const receiptState = receipt?.finalState ?? null;
    const eventIndexed =
      record.indexedEventRef !== null &&
      (await deps.events.getById(record.indexedEventRef)) !== null;
    const decision = decideActionReconciliation(record, eventIndexed, receiptState);
    if (decision.outcome === 'in_flight') {
      inFlight += 1;
      continue;
    }
    const result: ReconciliationResultRecord = {
      resultId: deps.uuid(),
      deploymentId,
      entityType: 'action',
      entityRef: record.actionRecordId,
      outcome: decision.outcome,
      severity:
        decision.outcome === 'mismatch'
          ? classifyDivergence(
              record.signedAction.message['amount'] ?? '0',
              deps.config().divergenceCriticalThresholdMinorUnits,
            )
          : null,
      details: {
        sources: {
          product_db: record.submissionState,
          knomosis_receipt: receiptState,
          ledger_event: eventIndexed,
        },
        detail: decision.detail,
      },
      lowWatermarkSeq: lowWatermark,
      createdAt: nowIso,
    };
    if (decision.outcome === 'match') {
      // A resolving `match` SUPERSEDES any prior mismatch for this action (a
      // finalized action whose delayed receipt/event finally arrived), so it stops
      // blocking canExpandTreasury.  This resolution pass only runs because
      // mismatched actions stay in the re-check set (listUnreconciled, WS-L.3.4b).
      await deps.reconciliation.append(result);
      await deps.actions.update({ ...record, reconciliationState: 'matched', updatedAt: nowIso });
      matched += 1;
    } else {
      mismatched += 1;
      // Dedup: an UNCHANGED persistent mismatch is already recorded — don't
      // re-append or re-alert every tick (mirrors the treasury-ledger path).
      const latest = await deps.reconciliation.latestForEntity('action', record.actionRecordId);
      const unchanged =
        latest?.outcome === 'mismatch' &&
        (latest.details as { detail?: string }).detail === decision.detail;
      if (!unchanged) {
        await deps.reconciliation.append(result);
        await deps.actions.update({
          ...record,
          reconciliationState: 'mismatch',
          updatedAt: nowIso,
        });
        await raiseDivergence(deps, result);
      }
    }
  }

  // Even when every action STATE agrees, money missing from a treasury account
  // must surface, or canExpandTreasury would see no blocker on a real imbalance.
  mismatched += await reconcileTreasuries(deps, deploymentId, lowWatermark, nowIso);

  return { matched, mismatched, inFlight, halted: false };
}

/** What each fund-moving action does to its room's treasury. */
const TREASURY_SIGN: Readonly<Record<string, 1n | -1n>> = {
  treasury_deposit: 1n,
  bounty_contribution: 1n,
  grant_payout: -1n,
};

/** A treasury's position in one asset, as Licio's own records have it. */
interface TreasuryPosition {
  roomId: string;
  asset: string;
  /** Finalized deposits less finalized payouts. */
  expected: bigint;
  /** Payouts in flight or never confirmed: the account may be this much lower. */
  leaving: bigint;
}

/**
 * Compare each room's treasury account with the finalized deposits and payouts
 * Licio knows of.  Anyone may pay into a treasury on the ledger directly, so
 * only a SHORTFALL is a divergence.  A recorded one is not recorded again until
 * it changes, and a match supersedes it once it is gone.  Returns the number of
 * newly recorded divergences.
 */
async function reconcileTreasuries(
  deps: ReconciliationDeps,
  deploymentId: string,
  lowWatermarkSeq: string | null,
  nowIso: string,
): Promise<number> {
  const gateway = deps.gateway();
  const resources = pinnedDeployment(deploymentId)?.resources;
  if (gateway === null || resources === undefined) return 0;
  const positions = new Map<string, TreasuryPosition>();
  const position = (roomId: string, asset: string): TreasuryPosition => {
    const key = `${roomId}:${asset}`;
    const found = positions.get(key) ?? { roomId, asset, expected: 0n, leaving: 0n };
    positions.set(key, found);
    return found;
  };
  for (const { roomId, actionType, asset, total } of await deps.receipts.sumMovements(
    'finalized',
  )) {
    const sign = TREASURY_SIGN[actionType];
    if (sign !== undefined) position(roomId, asset).expected += sign * BigInt(total);
  }
  // …and payouts whose account was erased before their entry was read.
  for (const { roomId, asset, total } of await deps.receipts.sumMovements(
    UNCONFIRMED_RECEIPT_STATE,
  )) {
    position(roomId, asset).leaving += BigInt(total);
  }
  for await (const { actionType, roomId, signedAction } of inFlightActions(
    deps.actions,
    deploymentId,
  )) {
    const { asset, amount } = signedAction.message;
    if (actionType !== 'grant_payout' || asset === undefined || amount === undefined) continue;
    position(roomId, asset).leaving += BigInt(amount);
  }

  const threshold = deps.config().divergenceCriticalThresholdMinorUnits;
  let recorded = 0;
  for (const { roomId, asset, expected, leaving } of positions.values()) {
    const treasury = await deps.roomTreasuries.treasuryFor(roomId, deploymentId);
    if (treasury === null) continue; // the room's money is on another deployment
    const read = await gateway.getBalances(treasury.account);
    if (read.kind !== 'ok') continue; // retried next tick
    // A snapshot behind the event cursor may not show a deposit Licio already
    // counts: wait until it has caught up (WS-L.3.4a).
    if (lowWatermarkSeq !== null && BigInt(read.value.seq) < BigInt(lowWatermarkSeq)) continue;
    const actual = BigInt(read.value.balances[resources[asset] ?? ''] ?? '0');
    const missing = expected - leaving - actual;
    // The DEPLOYMENT is part of the ref: `latestForEntity` has no such filter.
    const entityRef = `${deploymentId}:${treasury.treasuryId}:${asset}`;
    const latest = await deps.reconciliation.latestForEntity('treasury', entityRef);
    const short = missing > 0n;
    if (!short && latest?.outcome !== 'mismatch') continue;
    if (short && latest?.outcome === 'mismatch' && latest.details['missing'] === `${missing}`) {
      continue;
    }
    const result: ReconciliationResultRecord = {
      resultId: deps.uuid(),
      deploymentId,
      entityType: 'treasury',
      entityRef,
      outcome: short ? 'mismatch' : 'match',
      severity: short ? classifyDivergence(missing.toString(), threshold) : null,
      details: {
        asset,
        expected: expected.toString(),
        in_flight: leaving.toString(),
        actual: actual.toString(),
        ...(short ? { missing: missing.toString() } : {}),
      },
      lowWatermarkSeq,
      createdAt: nowIso,
    };
    await deps.reconciliation.append(result);
    if (short) {
      await raiseDivergence(deps, result);
      recorded += 1;
    }
  }
  return recorded;
}

/** WS-L.3.4b — alert + freeze-review escalation for a mismatch. */
async function raiseDivergence(
  deps: ReconciliationDeps,
  result: ReconciliationResultRecord,
): Promise<void> {
  deps.log('knomosis.reconcile.divergence', {
    entity: result.entityRef,
    severity: result.severity,
  });
  if (result.severity === 'critical') {
    // Un-silenceable critical path: page ops/security AND open the treasury
    // freeze REVIEW (a human decides; never an automatic freeze).
    deps.alert('knomosis.reconcile.critical_divergence', {
      deployment_id: result.deploymentId,
      entity_type: result.entityType,
      entity_ref: result.entityRef,
      action: 'treasury_freeze_review_requested',
    });
  }
}

/**
 * §28.3 expansion gate FOR ONE ROOM: the room's own bound deployment.
 *
 * `canExpandAnyActiveDeployment` (below) treats an unresolved mismatch on ANY
 * active deployment as blocking for EVERY room, but a production
 * `TreasuryRecord` is bound to exactly one `deploymentId` — so a divergence on
 * deployment B was refusing expansion to a room whose treasury lives on
 * deployment A until B was repaired.  A gate answering about the wrong
 * deployment is not a conservative gate, it is a wrong one: it holds rooms that
 * nothing has diverged for.
 *
 * A room with NO treasury yet has no deployment to judge, so it falls back to
 * the all-active-deployments read — explicitly conservative, and no more
 * permissive than the behaviour this replaces.
 *
 * The bound deployment must also be ACTIVE, for the reason
 * `canExpandAnyActiveDeployment` states and this path had dropped: a frozen or
 * retired deployment accepts no new submits, so an unresolved mismatch on it cannot
 * describe an imminent expansion — and scoping to it unconditionally left a room
 * whose treasury sits on a retired deployment blocked FOR EVER, which is verbatim
 * the failure the exclusion exists to prevent.  Narrowing from "any active
 * deployment" to "the room's deployment" kept the room half of the rule and lost
 * the active half.  An unknown deployment id is treated the same way, since a
 * deployment the registry cannot describe is not one this gate can clear.
 */
export async function canExpandForRoom(
  deps: Pick<ReconciliationDeps, 'reconciliation'> & {
    deployments: { list(): Promise<ReadonlyArray<{ deploymentId: string; status: string }>> };
    treasuries: { getByRoom(roomId: string): Promise<{ deploymentId: string } | null> };
  },
  roomId: string,
): Promise<{ allowed: boolean; blocking: number }> {
  const treasury = await deps.treasuries.getByRoom(roomId);
  if (treasury !== null) {
    const bound = (await deps.deployments.list()).find(
      (d) => d.deploymentId === treasury.deploymentId,
    );
    if (bound?.status === 'active') return canExpandTreasury(deps, bound.deploymentId);
  }
  return canExpandAnyActiveDeployment(deps);
}

/**
 * §28.3 expansion gate across EVERY ACTIVE deployment.
 *
 * The fallback for a caller with no single deployment to judge.  An unexplained
 * divergence ANYWHERE the room's funds could be flowing blocks expansion, which is
 * the direction §28.3 asks a gate to fail in.  Inactive (frozen/retired)
 * deployments are excluded: they accept no new submits, so an unresolved mismatch
 * there cannot describe an expansion that is about to happen, and including them
 * would leave a retired deployment blocking every room for ever.
 *
 * (This docblock spent a revision stranded ABOVE `canExpandForRoom`'s own, where it
 * documented that function to every reader and contradicted the block beneath it,
 * while the function it describes carried none.)
 */
export async function canExpandAnyActiveDeployment(
  deps: Pick<ReconciliationDeps, 'reconciliation'> & {
    deployments: { list(): Promise<ReadonlyArray<{ deploymentId: string; status: string }>> };
  },
): Promise<{ allowed: boolean; blocking: number }> {
  const deployments = await deps.deployments.list();
  let blocking = 0;
  for (const deployment of deployments) {
    if (deployment.status !== 'active') continue;
    const { blocking: count } = await canExpandTreasury(deps, deployment.deploymentId);
    blocking += count;
  }
  return { allowed: blocking === 0, blocking };
}

/**
 * §28.3 expansion gate: treasury limits may expand ONLY when no unexplained
 * divergence exists for the deployment.
 */
export async function canExpandTreasury(
  deps: Pick<ReconciliationDeps, 'reconciliation'>,
  deploymentId: string,
): Promise<{ allowed: boolean; blocking: number }> {
  const unresolved = await deps.reconciliation.listUnresolvedMismatches(deploymentId);
  return { allowed: unresolved.length === 0, blocking: unresolved.length };
}
