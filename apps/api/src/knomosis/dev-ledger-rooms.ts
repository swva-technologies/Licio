// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The rooms of the in-memory ledger (dev + tests): what Knomosis's
// `RoomAction.apply` (`LegalKernel/Governance/Action.lean`) does, with the same
// refusals, so that a flow that works here is not refused by the real one.

import { LEDGER_TURN_SECONDS, type LedgerVoteRule, ledgerVoteStanding } from '@licio/governance';
import {
  LEDGER_TREASURY_BASE,
  type LedgerAction,
  type LedgerVoteChoice,
  ledgerTreasuryAccount,
} from '@licio/shared';
import { type DevLedgerDeals, type LedgerPayment, openingPayment } from './dev-ledger-deals.js';
import type { GatewayProposal, GatewayRoom } from './gateway-schemas.js';
import {
  canonicalText,
  charterOf,
  effectOf,
  type LedgerEffect,
  type LedgerRoomAction,
} from './room-events.js';

interface Proposal extends Omit<GatewayProposal, 'turn' | 'confirming'> {
  readonly voters: Set<string>;
}

interface Room {
  readonly record: Omit<GatewayRoom, 'members'>;
  /** Each member's account and the turn it joined in. */
  readonly roles: Map<string, bigint>;
  readonly proposals: Map<string, Proposal>;
}

const validRule = (r: LedgerVoteRule): boolean =>
  r.quorumBps <= 10_000n && r.thresholdBps <= 10_000n && r.window > 0n && r.grace > 0n;
const validCharter = (c: GatewayRoom['charter']): boolean =>
  validRule(c.charterRule) && validRule(c.payoutRule);

const sameEffect = (a: LedgerEffect, b: LedgerEffect): boolean =>
  canonicalText(a) === canonicalText(b);

const count = (p: Proposal, choice: LedgerVoteChoice): Proposal => ({
  ...p,
  [choice]: p[choice] + 1n,
});

/** The turns of a ledger that started now and runs on the clock. */
export function runningClock(now: () => number = Date.now): () => bigint {
  const start = now();
  return () => BigInt(Math.floor((now() - start) / (LEDGER_TURN_SECONDS * 1000)));
}

/** What an enacted proposal takes out of the room's treasury, if anything. */
function paymentOf(treasury: string, effect: LedgerEffect): LedgerPayment | null {
  if (effect.kind === 'deal') return openingPayment(effect.terms);
  if (effect.kind !== 'payout') return null;
  const { resource, recipient, amount } = effect;
  return { from: treasury, resource, credits: [{ recipient, amount }] };
}

export class DevLedgerRooms {
  #rooms = new Map<string, Room>();
  readonly #clock: () => bigint;
  #skipped = 1n;

  /** `deals`: where a treasury opens a deal.  `clock`: the turns that have passed
   *  by themselves. */
  constructor(
    private readonly deals: DevLedgerDeals,
    clock: () => bigint = () => 0n,
  ) {
    this.#clock = clock;
  }

  /** The turn the ledger's next entry falls in. */
  get turn(): bigint {
    return this.#skipped + this.#clock();
  }

  /** Let turns pass at once. */
  skip(turns: bigint): void {
    this.#skipped += turns;
  }

  /** Do something to the rooms and the deals, and take it back. */
  tried<T>(work: () => T): T {
    const before = structuredClone(this.#rooms);
    try {
      return this.deals.tried(work);
    } finally {
      this.#rooms = before;
    }
  }

  /** Apply a room action: why it is refused, or the payment it makes, if any.
   *  `canPay` is asked before anything changes. */
  apply(
    signer: string,
    action: LedgerRoomAction,
    canPay: (payment: LedgerPayment) => boolean,
  ): string | LedgerPayment | null {
    const number = `${action.room}`;
    if (action.kind === 'openRoom') return this.#open(number, action);
    const room = this.#rooms.get(number);
    if (room === undefined) return 'no such room';
    if (action.kind === 'setRole') return this.#setRole(room, signer, action);
    const id = `${action.proposal}`;
    const proposal = room.proposals.get(id);
    switch (action.kind) {
      case 'proposeCharter':
      case 'proposeOfficers':
      case 'proposePayout':
      case 'proposeDeal': {
        if (!room.roles.has(signer)) return 'not a member';
        if (proposal !== undefined) return 'proposal exists';
        const effect = effectOf(action);
        if (effect.kind === 'deal' && effect.terms.payer !== room.record.treasury) {
          return 'not the treasury’s deal';
        }
        if (effect.kind === 'charter' && !validCharter(effect.charter)) return 'invalid rule';
        const { charterRule, payoutRule } = room.record.charter;
        room.proposals.set(id, {
          room: number,
          proposal: id,
          effect,
          rule: ['payout', 'deal'].includes(effect.kind) ? payoutRule : charterRule,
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
        if (proposal === undefined) return 'no such proposal';
        const effect = effectOf(action);
        if (!sameEffect(proposal.effect, effect)) return 'another effect than was voted';
        if (this.#standing(proposal).state !== 'enactable') return 'not enactable';
        const payment = paymentOf(room.record.treasury, effect);
        if (payment !== null && !canPay(payment)) return 'insufficient balance';
        if (effect.kind === 'deal') {
          const refusal = this.deals.open(this.turn, id, effect.terms);
          if (refusal !== null) return refusal;
        }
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

  proposal(number: string, id: string): Omit<GatewayProposal, 'confirming'> | null {
    const found = this.#rooms.get(number)?.proposals.get(id);
    if (found === undefined) return null;
    const { voters: _, ...record } = found;
    return { ...record, turn: this.turn };
  }
}
