// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.3.3a/b — ledger event ingestion.  Licio reads the gateway's final events
// by cursor, one page of whole log entries at a time.  An entry is one applied
// action, and a `nonceAdvanced` event in it names the account and the nonce that
// were spent.  That pair is how an entry finds the action Licio forwarded: the
// ledger applies one action per nonce, and Licio holds one live action per nonce.
//
// The pair says THAT something was applied, not what.  A signer can spend the
// nonce on an action Licio never saw, so the entry must also show the action's
// money moving, or the event that a room's or a deal's action makes; when it
// does not, the action can no longer be applied and has failed.
//
// Events about Licio's own rooms go to `RoomLedgerPort.onEvent`, whoever signed
// them.  Everything else in the log is other people's business and is passed over.

import { parseLedgerAction } from '@licio/shared';
import type { GatewayEvent, KnomosisGateway } from './gateway.js';
import { balanceChangedSchema, nonceAdvancedSchema } from './gateway-schemas.js';
import type { RoomLedgerPort } from './ports.js';
import { type ReceiptDeps, writeReceipts } from './receipts.js';
import { canonicalText, ledgerEventOf } from './room-events.js';
import type {
  KnomosisActionRecordEntity,
  KnomosisActionStore,
  OnChainEventStore,
} from './stores.js';
import { applyTransition } from './submission.js';

export interface IngestDeps extends ReceiptDeps {
  actions: KnomosisActionStore;
  events: OnChainEventStore;
  gateway: () => KnomosisGateway | null;
  roomLedger: RoomLedgerPort;
  log: (event: string, meta: Record<string, unknown>) => void;
  alert: (event: string, meta: Record<string, unknown>) => void;
  /** Notify the actor of a user-visible state change (push/inbox seam). */
  notifyActor: (userId: string, actionRecordId: string, state: string) => Promise<void>;
}

export type IngestOutcome =
  | { kind: 'ok'; finalized: number; cursor: string }
  /** An event does not read as the pinned contract says. */
  | { kind: 'halted'; detail: string }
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
  const event = ledgerEventOf(action, `${signer}`);
  return event !== null && entry.other.has(eventText(event));
}

/** Store the event and finalize the action it is about.  Every step is idempotent,
 *  so an entry that was cut short is simply taken in again. */
async function finalize(
  deps: IngestDeps,
  chainId: number,
  event: GatewayEvent,
  record: KnomosisActionRecordEntity,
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
  const updated = await applyTransition(
    deps,
    { ...record, indexedEventRef: stored.eventId, failureReason: null },
    'finalized',
    null,
  );
  if (updated === null) {
    const current = await deps.actions.getById(record.actionRecordId);
    if (current === null) return false; // erased with its account
    // The gateway's verdict got in first.  The cursor is about to pass this
    // entry, so it is finalized now, from the state the verdict left.
    if (current.submissionState !== record.submissionState) {
      return finalize(deps, chainId, event, current);
    }
    // Already there: the receipts are written again, which repairs a crash
    // between the state and its receipt (WS-L.3.3a).  Notifications are not
    // deduplicated, so none is sent.
    if (current.submissionState === 'finalized') await writeReceipts(deps, current);
    return false;
  }
  await writeReceipts(deps, updated);
  await deps.notifyActor(updated.actorUserId, updated.actionRecordId, 'finalized');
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

/**
 * Pull + apply one page of ledger events for a deployment (WS-L.3.3a).
 * Returns `halted` (fail closed, cursor NOT advanced) on an event that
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

  const entries = readEntries(page.events);
  if (entries === null) {
    deps.alert('knomosis.ingest.unreadable_event', { deployment_id: deploymentId, cursor });
    return {
      kind: 'halted',
      detail: `an event after ${cursor ?? 'the start'} is not the pinned contract’s`,
    };
  }

  let finalized = 0;
  for (const entry of entries) {
    for (const { event, signer, nonce } of entry.spent) {
      // At most one record is live; the dead ones behind it are looked at only
      // when the entry applied one of them after all.
      const records = await deps.actions.listByLedgerNonce(deploymentId, signer, nonce);
      const applied = records.find((record) => appliedIn(entry, record));
      for (const record of records) {
        if (record === applied) {
          if (await finalize(deps, chainId, event, record)) finalized += 1;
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
  return { kind: 'ok', finalized, cursor: page.nextCursor };
}
