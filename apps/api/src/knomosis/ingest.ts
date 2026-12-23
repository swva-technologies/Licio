// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.3.3a/b — ledger event ingestion.  Licio reads the gateway's event log by
// cursor, one page of whole log entries at a time.  An entry is one applied
// action, and a `nonceAdvanced` event in it names the account and the nonce that
// were spent.  That pair is how an entry finds the action Licio forwarded: the
// ledger applies one action per nonce, and Licio holds one live action per nonce.
//
// The pair says THAT something was applied, not what.  A signer can spend the
// nonce on an action Licio never saw, so the entry must also show the action's
// money moving, or the room event the action makes; when it does not, the action
// can no longer be applied and has failed.
//
// Events about Licio's own rooms go to `RoomLedgerPort.onEvent`, whoever signed
// them.  Everything else in the log is other people's business and is passed over.
//
// A 409 `{oldestSeq}` GAP (the cursor fell behind the retained window) FAILS
// CLOSED: an unknown range of events was lost, reconciliation for the
// deployment HALTS, a critical divergence is recorded, and the cursor advances
// only after `rebuildFromSnapshot` has re-anchored what the lost range could
// have touched.

import { parseLedgerAction } from '@licio/shared';
import type { AuditStore } from '../identity/audit.js';
import type { GatewayEvent, KnomosisGateway } from './gateway.js';
import { balanceChangedSchema, nonceAdvancedSchema } from './gateway-schemas.js';
import type { RoomLedgerPort } from './ports.js';
import { type ReceiptDeps, writeReceipts } from './receipts.js';
import { canonicalText, roomEventOf } from './room-events.js';
import {
  inFlightActions,
  type KnomosisActionRecordEntity,
  type KnomosisActionStore,
  type OnChainEventStore,
  type ReconciliationStore,
} from './stores.js';
import { applyTransition } from './submission.js';

export interface IngestDeps extends ReceiptDeps {
  actions: KnomosisActionStore;
  events: OnChainEventStore;
  reconciliation: ReconciliationStore;
  audit: AuditStore;
  gateway: () => KnomosisGateway | null;
  roomLedger: RoomLedgerPort;
  log: (event: string, meta: Record<string, unknown>) => void;
  alert: (event: string, meta: Record<string, unknown>) => void;
  /** Notify the actor of a user-visible state change (push/inbox seam). */
  notifyActor: (userId: string, actionRecordId: string, state: string) => Promise<void>;
}

export type IngestOutcome =
  | { kind: 'ok'; settled: number; cursor: string }
  | { kind: 'halted'; reason: 'gap' | 'unreadable_event'; detail: string }
  | { kind: 'unavailable' };

/** What one log entry did, as far as Licio's actions are concerned. */
interface LedgerEntry {
  seq: string;
  /** The nonces it spent, each with the event that says so. */
  spent: { event: GatewayEvent; signer: string; nonce: string }[];
  /** `account/resource` → what the balance changed by. */
  moved: Map<string, bigint>;
  /** Everything else it logged: `type payload`, and the event. */
  other: Map<string, GatewayEvent>;
}

const eventText = ({ type, payload }: Pick<GatewayEvent, 'type' | 'payload'>): string =>
  `${type} ${canonicalText(payload)}`;

/** Read the entries of a page; null when an event is not what the contract says. */
function readEntries(events: readonly GatewayEvent[]): LedgerEntry[] | null {
  const entries: LedgerEntry[] = [];
  for (const event of events) {
    let entry = entries.at(-1);
    if (entry?.seq !== event.seq) {
      entry = { seq: event.seq, spent: [], moved: new Map(), other: new Map() };
      entries.push(entry);
    }
    if (event.type === 'nonceAdvanced') {
      const { data } = nonceAdvancedSchema.safeParse(event.payload);
      if (data === undefined) return null;
      entry.spent.push({ event, signer: data.actor, nonce: data.oldNonce });
    } else if (event.type === 'balanceChanged') {
      const { data } = balanceChangedSchema.safeParse(event.payload);
      if (data === undefined) return null;
      const cell = `${data.actor}/${data.resource}`;
      const change = BigInt(data.newValue) - BigInt(data.oldValue);
      entry.moved.set(cell, (entry.moved.get(cell) ?? 0n) + change);
    } else {
      entry.other.set(eventText(event), event);
    }
  }
  return entries;
}

/** Whether the entry did what this action does. */
function appliedIn(entry: LedgerEntry, record: KnomosisActionRecordEntity): boolean {
  const { action, signer } = parseLedgerAction(record.signedAction.ledger);
  if (action.kind === 'transfer') {
    return (
      entry.moved.get(`${signer}/${action.resource}`) === -action.amount &&
      entry.moved.get(`${action.recipient}/${action.resource}`) === action.amount
    );
  }
  return 'room' in action && entry.other.has(eventText(roomEventOf(action, `${signer}`)));
}

/** Store the event and drive the action it settles.  Every step is idempotent,
 *  so an entry that was cut short is simply taken in again. */
async function settle(
  deps: IngestDeps,
  chainId: number,
  event: GatewayEvent,
  record: KnomosisActionRecordEntity,
  final: boolean,
): Promise<boolean> {
  const { record: stored } = await deps.events.ingest({
    eventId: deps.uuid(),
    deploymentId: record.deploymentId,
    chainId,
    blockNumber: null,
    txHash: null,
    logIndex: null,
    eventType: event.type,
    decodedPayload: event.payload,
    eventSource: 'gateway',
    gatewaySeq: event.seq,
    gatewayIndex: event.index,
    // The log holds applied actions only (upstream l1-ingest + kernel).
    reorgState: 'confirmed',
    reorgDetectedAt: null,
    indexedAt: new Date(deps.now()).toISOString(),
  });
  if (record.submissionState === 'failed' || record.submissionState === 'reserving') {
    // Applied, though Licio gave it up or never sent it: the state cannot be
    // walked back, so the event is tied to the record and reconciliation
    // reports the contradiction.
    await deps.actions.update({
      ...record,
      indexedEventRef: stored.eventId,
      reconciliationState: 'pending',
      updatedAt: new Date(deps.now()).toISOString(),
    });
    return false;
  }
  const target = final ? 'finalized' : 'settled';
  const updated = await applyTransition(
    deps,
    { ...record, indexedEventRef: stored.eventId, failureReason: null },
    target,
    null,
  );
  if (updated === null) {
    const current = await deps.actions.getById(record.actionRecordId);
    if (current === null) return false; // erased with its account
    // The gateway's verdict got in first.  The cursor is about to pass this
    // entry, so it is settled now, from the state the verdict left.
    if (current.submissionState !== record.submissionState) {
      return settle(deps, chainId, event, current, final);
    }
    // Already there: the receipts are written again, which repairs a crash
    // between the state and its receipt (WS-L.3.3a).  Notifications are not
    // deduplicated, so none is sent.
    if (current.submissionState === target) await writeReceipts(deps, current);
    return false;
  }
  await writeReceipts(deps, updated);
  await deps.notifyActor(updated.actorUserId, updated.actionRecordId, target);
  return true;
}

/** Fail an action whose nonce went to another one, whatever state a concurrent
 *  verdict leaves it in. */
async function failSpent(deps: IngestDeps, record: KnomosisActionRecordEntity): Promise<void> {
  const reason = 'its nonce was spent on another action';
  if ((await applyTransition(deps, record, 'failed', reason)) !== null) return;
  const current = await deps.actions.getById(record.actionRecordId);
  if (current !== null && current.submissionState !== record.submissionState) {
    await failSpent(deps, current);
  }
}

/** Finalize what was settled while the ledger could still undo it.  Its entries
 *  are behind the cursor, so no event will come for them again: the receipts
 *  are written first, and an action whose receipts failed is still `settled`
 *  for the next pass. */
async function finalizeSettled(deps: IngestDeps, deploymentId: string): Promise<number> {
  let finalized = 0;
  for await (const record of inFlightActions(deps.actions, deploymentId)) {
    if (record.submissionState !== 'settled') continue;
    await writeReceipts(deps, { ...record, submissionState: 'finalized' });
    const updated = await applyTransition(deps, record, 'finalized', null);
    if (updated === null) continue;
    await deps.notifyActor(updated.actorUserId, updated.actionRecordId, 'finalized');
    finalized += 1;
  }
  return finalized;
}

/**
 * Pull + apply one page of ledger events for a deployment (WS-L.3.3a).
 * Returns `halted` (fail closed, cursor NOT advanced) on a gap or an event that
 * does not read as the pinned contract says.
 */
export async function ingestGatewayEvents(
  deps: IngestDeps,
  deploymentId: string,
  chainId: number,
  limit = 200,
): Promise<IngestOutcome> {
  const gateway = deps.gateway();
  if (gateway === null) return { kind: 'unavailable' };

  const cursor = await deps.events.latestGatewaySeq(deploymentId);
  const page = await gateway.getEvents(cursor, limit);
  if (page.kind === 'unavailable') {
    deps.log('knomosis.ingest.unavailable', { deployment_id: deploymentId, detail: page.detail });
    return { kind: 'unavailable' };
  }

  if (page.kind === 'gap') {
    // Persist a HALT (not a mere mismatch): reconcileDeployment blocks on an
    // unresolved `halted_event_gap`, so no tick can reconcile actions against a
    // stream already known to have dropped an unknown range.  The halt (and the
    // cursor) clears only after `rebuildFromSnapshot`.
    await deps.reconciliation.append({
      resultId: deps.uuid(),
      deploymentId,
      entityType: 'action',
      entityRef: `gap:${page.oldestSeq}`,
      outcome: 'halted_event_gap',
      severity: 'critical',
      details: { kind: 'event_window_gap', cursor, oldest_retained_seq: page.oldestSeq },
      lowWatermarkSeq: cursor,
      createdAt: new Date(deps.now()).toISOString(),
    });
    deps.alert('knomosis.ingest.gap', { deployment_id: deploymentId, oldest: page.oldestSeq });
    return { kind: 'halted', reason: 'gap', detail: `events before ${page.oldestSeq} lost` };
  }

  const entries = readEntries(page.events);
  if (entries === null) {
    deps.alert('knomosis.ingest.unreadable_event', { deployment_id: deploymentId, cursor });
    return {
      kind: 'halted',
      reason: 'unreadable_event',
      detail: `an event after ${cursor ?? 'the start'} is not the pinned contract’s`,
    };
  }

  let settled = 0;
  for (const entry of entries) {
    for (const { event, signer, nonce } of entry.spent) {
      // At most one record is live; the dead ones behind it are looked at only
      // when the entry applied one of them after all.
      const records = await deps.actions.listByLedgerNonce(deploymentId, signer, nonce);
      const applied = records.find((record) => appliedIn(entry, record));
      for (const record of records) {
        if (record === applied) {
          if (await settle(deps, chainId, event, record, page.final)) settled += 1;
        } else if (record.submissionState !== 'failed') {
          await failSpent(deps, record);
        }
      }
    }
    for (const event of entry.other.values()) await deps.roomLedger.onEvent(deploymentId, event);
    // Advance the resume cursor only past a WHOLE entry: if anything above
    // throws, the entry is fetched and applied again.
    await deps.events.recordGatewayCursor(deploymentId, entry.seq);
  }
  // Entries that carry no event never appear in a page, so the page's own cursor
  // can be past the last one.
  await deps.events.recordGatewayCursor(deploymentId, page.nextCursor);
  if (page.final) settled += await finalizeSettled(deps, deploymentId);
  return { kind: 'ok', settled, cursor: page.nextCursor };
}

/**
 * FAIL-CLOSED rebuild after a gap.  An in-flight action whose nonce is still
 * the account's next was not touched by the lost range and goes on as it was.
 * One whose nonce is spent may have been applied there: it is FROZEN, so that
 * no retry can mistake "spent" for "spent on something else", and moves again
 * only if its event turns up in the retained window.  A ledger that cannot be
 * read leaves the deployment halted.
 */
export async function rebuildFromSnapshot(
  deps: IngestDeps,
  deploymentId: string,
): Promise<{ frozen: number }> {
  const nowIso = new Date(deps.now()).toISOString();
  const gateway = deps.gateway();
  let frozen = 0;
  // Every row is judged before the halt is cleared below.
  for await (const record of inFlightActions(deps.actions, deploymentId)) {
    const { signer, nonce } = parseLedgerAction(record.signedAction.ledger);
    const account = await gateway?.getAccount(signer.toString());
    if (account?.kind !== 'ok') {
      throw new Error(
        'rebuildFromSnapshot: the ledger account of an in-flight action is unreadable',
      );
    }
    if (BigInt(account.value.nextNonce) <= nonce) continue;
    const reason = 'the ledger events that would settle it were lost';
    if ((await applyTransition(deps, record, 'frozen', reason)) !== null) frozen += 1;
  }
  // Close the gap halt(s) this rebuild re-anchors, so reconciliation resumes.
  for (const result of await deps.reconciliation.listUnresolvedMismatches(deploymentId)) {
    if (result.outcome !== 'halted_event_gap') continue;
    await deps.reconciliation.append({
      resultId: deps.uuid(),
      deploymentId,
      entityType: result.entityType,
      entityRef: result.entityRef,
      outcome: 'match',
      severity: null,
      details: { kind: 'event_window_gap_rebuilt', frozen },
      lowWatermarkSeq: result.lowWatermarkSeq,
      createdAt: nowIso,
    });
    // RE-ANCHOR the resume cursor to the start of the retained window: pages
    // hold what is AFTER the cursor, so one before the oldest retained entry.
    const oldest = result.details['oldest_retained_seq'];
    if (typeof oldest === 'string') {
      await deps.events.recordGatewayCursor(deploymentId, (BigInt(oldest) - 1n).toString());
    }
  }
  await deps.audit.append({
    actorUserId: null,
    eventType: 'knomosis_config_change',
    targetRef: deploymentId,
    context: { setting: 'rebuild_from_snapshot', new_value: String(frozen) },
  });
  deps.log('knomosis.ingest.rebuilt', { deployment_id: deploymentId, frozen });
  return { frozen };
}
