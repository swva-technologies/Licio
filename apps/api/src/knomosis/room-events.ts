// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The one event the Knomosis ledger logs for each action of a room (Knomosis
// `LegalKernel/Events/Extract.lean`).  Its payload names everything the action
// decided, so an entry in the log is a given action exactly when it carries the
// event built here from that action.

import type { LedgerAction } from '@licio/shared';
import type { GatewayProposal, GatewayRoom } from './gateway-schemas.js';

type RoomActionKind =
  | 'openRoom'
  | 'setRole'
  | 'proposeCharter'
  | 'proposeOfficers'
  | 'proposePayout'
  | 'castVote'
  | 'cancelProposal'
  | 'enactCharter'
  | 'enactOfficers'
  | 'enactPayout';
export type LedgerRoomAction = Extract<LedgerAction, { kind: RoomActionKind }>;
type EffectAction = Exclude<
  LedgerRoomAction,
  { kind: 'openRoom' | 'setRole' | 'castVote' | 'cancelProposal' }
>;
type CharterFields = Omit<Extract<LedgerAction, { kind: 'proposeCharter' }>, 'kind' | 'proposal'>;
export type LedgerEffect = GatewayProposal['effect'];

const hex = (bytes: Uint8Array): string => `0x${Buffer.from(bytes).toString('hex')}`;

export function charterOf(a: CharterFields): GatewayRoom['charter'] {
  return {
    charterHash: hex(a.charterHash),
    exitAddress: hex(a.exitAddress),
    charterRule: {
      quorumBps: a.charterQuorumBps,
      thresholdBps: a.charterThresholdBps,
      minApprovals: a.charterMinApprovals,
      window: a.charterWindow,
      delay: a.charterDelay,
      grace: a.charterGrace,
    },
    payoutRule: {
      quorumBps: a.payoutQuorumBps,
      thresholdBps: a.payoutThresholdBps,
      minApprovals: a.payoutMinApprovals,
      window: a.payoutWindow,
      delay: a.payoutDelay,
      grace: a.payoutGrace,
    },
  };
}

export function effectOf(a: EffectAction): LedgerEffect {
  switch (a.kind) {
    case 'proposeCharter':
    case 'enactCharter':
      return { kind: 'charter', charter: charterOf(a) };
    case 'proposeOfficers':
    case 'enactOfficers':
      return { kind: 'officers', registrar: `${a.registrar}`, steward: `${a.steward}` };
    default:
      return {
        kind: 'payout',
        resource: `${a.resource}`,
        recipient: `${a.recipient}`,
        amount: a.amount,
      };
  }
}

/** A value as JSON with its keys in order and its numbers in decimal: equal text
 *  is equal content. */
export function canonicalText(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) => {
    if (typeof v === 'bigint') return `${v}`;
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return v;
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)));
  });
}

/** The same value as plain JSON, for an event or a stored row. */
export const plain = (value: unknown): Record<string, unknown> => JSON.parse(canonicalText(value));

export function roomEventOf(
  action: LedgerRoomAction,
  signer: string,
): { type: string; payload: Record<string, unknown> } {
  const event = (type: string, payload: Record<string, unknown>) => ({
    type,
    payload: plain({ signer, room: action.room, ...payload }),
  });
  switch (action.kind) {
    case 'openRoom':
      return event('roomOpened', {
        registrar: action.registrar,
        steward: action.steward,
        charter: charterOf(action),
      });
    case 'setRole':
      return event('roleSet', { actor: action.actor, member: action.member });
    case 'castVote':
      return event('voteCast', { proposal: action.proposal, choice: action.choice });
    case 'cancelProposal':
      return event('proposalCancelled', { proposal: action.proposal });
    case 'proposeCharter':
    case 'proposeOfficers':
    case 'proposePayout':
      return event('proposalOpened', { proposal: action.proposal, effect: effectOf(action) });
    default:
      return event('proposalEnacted', { proposal: action.proposal, effect: effectOf(action) });
  }
}
