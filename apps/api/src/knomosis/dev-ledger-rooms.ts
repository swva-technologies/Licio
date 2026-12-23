// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The rooms of the in-memory ledger (dev + tests): what Knomosis's
// `RoomAction.apply` (`LegalKernel/Governance/Action.lean`) does, with the same
// refusals, so that a flow that works here is not refused by the real one.

import { type LedgerVoteRule, ledgerVoteStanding } from '@licio/governance';
import {
  LEDGER_TREASURY_BASE,
  type LedgerAction,
  type LedgerVoteChoice,
  ledgerTreasuryAccount,
} from '@licio/shared';
import type { GatewayProposal, GatewayRoom } from './gateway-schemas.js';

type RoomAction = Extract<
  LedgerAction,
  {
    kind:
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
  }
>;
type CharterFields = Omit<Extract<LedgerAction, { kind: 'proposeCharter' }>, 'kind' | 'proposal'>;
type Effect = GatewayProposal['effect'];

/** A payment out of a room's treasury, which the caller makes. */
export interface LedgerPayout {
  readonly resource: string;
  readonly recipient: string;
  readonly amount: bigint;
}

interface Proposal extends Omit<GatewayProposal, 'turn'> {
  readonly voters: Set<string>;
}

interface Room {
  readonly record: Omit<GatewayRoom, 'members'>;
  /** Each member's account and the turn it joined in. */
  readonly roles: Map<string, bigint>;
  readonly proposals: Map<string, Proposal>;
}

const hex = (bytes: Uint8Array): string => `0x${Buffer.from(bytes).toString('hex')}`;

function charterOf(a: CharterFields): GatewayRoom['charter'] {
  return {
    charterHash: hex(a.charterHash),
    exitAddress: hex(a.exitAddress),
    charterRule: {
      quorumBps: a.charterQuorumBps,
      thresholdBps: a.charterThresholdBps,
      window: a.charterWindow,
      delay: a.charterDelay,
      grace: a.charterGrace,
    },
    payoutRule: {
      quorumBps: a.payoutQuorumBps,
      thresholdBps: a.payoutThresholdBps,
      window: a.payoutWindow,
      delay: a.payoutDelay,
      grace: a.payoutGrace,
    },
  };
}

const validRule = (r: LedgerVoteRule): boolean =>
  r.quorumBps <= 10_000n && r.thresholdBps <= 10_000n && r.window > 0n && r.grace > 0n;
const validCharter = (c: GatewayRoom['charter']): boolean =>
  validRule(c.charterRule) && validRule(c.payoutRule);

function effectOf(a: RoomAction): Effect | null {
  switch (a.kind) {
    case 'proposeCharter':
    case 'enactCharter':
      return { kind: 'charter', charter: charterOf(a) };
    case 'proposeOfficers':
    case 'enactOfficers':
      return { kind: 'officers', registrar: `${a.registrar}`, steward: `${a.steward}` };
    case 'proposePayout':
    case 'enactPayout':
      return {
        kind: 'payout',
        resource: `${a.resource}`,
        recipient: `${a.recipient}`,
        amount: a.amount,
      };
    default:
      return null;
  }
}

const sameEffect = (a: Effect, b: Effect): boolean => {
  const text = (e: Effect) => JSON.stringify(e, (_, v) => (typeof v === 'bigint' ? `${v}` : v));
  return text(a) === text(b);
};

const count = (p: Proposal, choice: LedgerVoteChoice): Proposal => ({
  ...p,
  [choice]: p[choice] + 1n,
});

export class DevLedgerRooms {
  readonly #rooms = new Map<string, Room>();
  /** The turn the ledger's next entry falls in. */
  turn = 1n;

  has(room: string): boolean {
    return this.#rooms.has(room);
  }

  /** Apply a room action: why it is refused, or the payment it makes, if any.
   *  `canPay` is asked before anything changes. */
  apply(
    signer: string,
    action: RoomAction,
    canPay: (payment: LedgerPayout) => boolean,
  ): string | LedgerPayout | null {
    const number = `${action.room}`;
    if (action.kind === 'openRoom') return this.#open(number, action);
    const room = this.#rooms.get(number);
    if (room === undefined) return 'no such room';
    if (action.kind === 'setRole') return this.#setRole(room, signer, action);
    const id = `${action.proposal}`;
    const proposal = room.proposals.get(id);
    const effect = effectOf(action);
    switch (action.kind) {
      case 'proposeCharter':
      case 'proposeOfficers':
      case 'proposePayout': {
        if (!room.roles.has(signer)) return 'not a member';
        if (proposal !== undefined) return 'proposal exists';
        if (effect === null || (effect.kind === 'charter' && !validCharter(effect.charter))) {
          return 'invalid rule';
        }
        const { charterRule, payoutRule } = room.record.charter;
        room.proposals.set(id, {
          room: number,
          proposal: id,
          effect,
          rule: effect.kind === 'payout' ? payoutRule : charterRule,
          opened: this.turn,
          electorate: BigInt(room.roles.size),
          approve: 0n,
          reject: 0n,
          abstain: 0n,
          outcome: 'pending',
          voters: new Set(),
        });
        return null;
      }
      case 'castVote': {
        const joined = room.roles.get(signer);
        if (joined === undefined) return 'not a member';
        if (proposal === undefined) return 'no such proposal';
        if (joined >= proposal.opened) return 'joined after the proposal opened';
        if (this.#standing(proposal).state !== 'voting') return 'the vote is over';
        if (proposal.voters.has(signer)) return 'already voted';
        proposal.voters.add(signer);
        room.proposals.set(id, count(proposal, action.choice));
        return null;
      }
      case 'cancelProposal':
        if (signer !== room.record.steward) return 'not the steward';
        if (proposal?.outcome !== 'pending') return 'no pending proposal';
        if (proposal.effect.kind === 'officers') return 'officers cannot cancel their replacement';
        room.proposals.set(id, { ...proposal, outcome: 'cancelled' });
        return null;
      default: {
        if (proposal === undefined || effect === null) return 'no such proposal';
        if (!sameEffect(proposal.effect, effect)) return 'another effect than was voted';
        if (this.#standing(proposal).state !== 'enactable') return 'not enactable';
        const payment = effect.kind === 'payout' ? effect : null;
        if (payment !== null && !canPay(payment)) return 'insufficient balance';
        room.proposals.set(id, { ...proposal, outcome: 'enacted' });
        const { record } = room;
        if (effect.kind === 'charter') {
          this.#rooms.set(number, { ...room, record: { ...record, charter: effect.charter } });
        } else if (effect.kind === 'officers') {
          const { registrar, steward } = effect;
          this.#rooms.set(number, { ...room, record: { ...record, registrar, steward } });
        }
        return payment;
      }
    }
  }

  #open(room: string, action: Extract<LedgerAction, { kind: 'openRoom' }>): string | null {
    if (action.room >= LEDGER_TREASURY_BASE) return 'invalid room number';
    if (this.#rooms.has(room)) return 'room exists';
    const charter = charterOf(action);
    if (!validCharter(charter)) return 'invalid rule';
    this.#rooms.set(room, {
      record: {
        room,
        treasury: ledgerTreasuryAccount(room),
        registrar: `${action.registrar}`,
        steward: `${action.steward}`,
        charter,
      },
      roles: new Map(),
      proposals: new Map(),
    });
    return null;
  }

  #setRole(
    room: Room,
    signer: string,
    action: Extract<LedgerAction, { kind: 'setRole' }>,
  ): string | null {
    const actor = `${action.actor}`;
    if (signer !== room.record.registrar) return 'not the registrar';
    if (room.roles.has(actor) === action.member) return 'nothing to change';
    if (action.member) room.roles.set(actor, this.turn);
    else room.roles.delete(actor);
    return null;
  }

  #standing(p: Proposal) {
    return ledgerVoteStanding({ ...p, turn: this.turn });
  }

  room(number: string): GatewayRoom | null {
    const room = this.#rooms.get(number);
    return room === undefined ? null : { ...room.record, members: BigInt(room.roles.size) };
  }

  proposal(number: string, id: string): GatewayProposal | null {
    const found = this.#rooms.get(number)?.proposals.get(id);
    if (found === undefined) return null;
    const { voters: _, ...record } = found;
    return { ...record, turn: this.turn };
  }
}
