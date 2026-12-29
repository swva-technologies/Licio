// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The deals and juries of the in-memory ledger (dev + tests): what Knomosis's
// `DealAction.apply` (`LegalKernel/Deals/Action.lean`) does, with the same
// refusals, so that a flow that works here is not refused by the real one.  Only
// the draw is its own: L1 does not draw here, so a hash of the period stands in.

import { createHash } from 'node:crypto';
import {
  ANSWER_TURNS,
  APPEAL_TURNS,
  appealBond,
  appealJurorPay,
  DEAL_DAY_TURNS,
  DRAW_PERIOD_TURNS,
  dealDeposit,
  drawTurn,
  JURY_TURNS,
  jurorPay,
  jurySize,
  openSeats,
  STANDING_TURNS,
} from '@licio/governance';
import type { LedgerSide } from '@licio/shared';
import type {
  GatewayDeal,
  GatewayDealClosing,
  GatewayDealTerms,
  GatewayJury,
  GatewayJuryPlace,
  GatewayJuryPool,
  GatewayJuryRound,
} from './gateway-schemas.js';
import { type LedgerDealAction, termsOf } from './room-events.js';

/** The account that holds the money of open deals; nobody signs for it. */
export const COURT = '2';

/** Money an action moves, which the caller does. */
export interface LedgerPayment {
  readonly from: string;
  readonly resource: string;
  readonly credits: readonly { readonly recipient: string; readonly amount: bigint }[];
}

type Place = Omit<GatewayJuryPlace, 'confirming'>;
type Round = GatewayJuryRound;

interface Deal {
  readonly terms: GatewayDealTerms;
  readonly opened: bigint;
  readonly places: bigint;
  readonly accepted: boolean;
  readonly offers: Readonly<Record<LedgerSide, bigint | null>>;
  readonly offered: bigint | null;
  readonly jury: Round | null;
  readonly appeal: (Round & { readonly appellant: string }) | null;
}

interface Result {
  readonly share: bigint;
  readonly loser: LedgerSide | null;
}

const OTHER = { payer: 'payee', payee: 'payer' } as const;

const validTerms = (t: GatewayDealTerms): boolean =>
  t.agent !== t.payee &&
  t.payer !== t.payee &&
  ![t.payer, t.agent, t.payee].includes(COURT) &&
  t.amount > 0n &&
  t.fallbackShare <= t.amount &&
  t.minJurorPay > 0n &&
  3n * t.minJurorPay <= t.amount;

const depositOf = (t: GatewayDealTerms): bigint => dealDeposit(t.amount, t.minJurorPay);
const gapOf = ({ offers }: Deal): bigint => {
  const gap = (offers.payee ?? 0n) - (offers.payer ?? 0n);
  return gap > 0n ? gap : 0n;
};
const payOf = (d: Deal): bigint => jurorPay(gapOf(d), d.terms.minJurorPay);
const bondOf = (d: Deal): bigint => appealBond(payOf(d));
const cast = (r: Round): bigint => r.forPayer + r.forPayee;
const sideOf = (d: Deal, account: string): LedgerSide | null =>
  account === d.terms.agent ? 'payer' : account === d.terms.payee ? 'payee' : null;
const noVotes = (start: bigint): Round => ({
  start,
  forPayer: 0n,
  forPayee: 0n,
  decided: null,
});

/** How a deal ends, once that is final. */
function resultOf(d: Deal, now: bigint): Result | null {
  const { offers, terms, jury, appeal } = d;
  const ruling = (winner: LedgerSide): Result => ({
    share: offers[winner] ?? 0n,
    loser: OTHER[winner],
  });
  if (jury === null) {
    if (offers.payer !== null && offers.payee !== null) {
      return { share: (offers.payer + offers.payee) / 2n, loser: null };
    }
    const only = offers.payer ?? offers.payee;
    if (only !== null) {
      return (d.offered ?? 0n) + ANSWER_TURNS <= now ? { share: only, loser: null } : null;
    }
    if (now < terms.contestBefore) return null;
    return { share: d.accepted ? terms.fallbackShare : 0n, loser: null };
  }
  if (jury.decided === null) {
    return jury.start + JURY_TURNS <= now ? { share: terms.fallbackShare, loser: null } : null;
  }
  const { turn, winner } = jury.decided;
  if (appeal === null) return turn + APPEAL_TURNS <= now ? ruling(winner) : null;
  const over = appeal.start + JURY_TURNS <= now;
  if (appeal.decided === null) return over ? ruling(winner) : null;
  // The other jurors may still vote for a day, and are paid.
  const done = appeal.decided.turn + DEAL_DAY_TURNS <= now || jurySize(true) <= cast(appeal);
  return over || done ? ruling(appeal.decided.winner) : null;
}

/** What a side gives up when it ends the deal itself, before any jury. */
function givesUp(d: Deal, side: LedgerSide): Result | null {
  if (d.jury !== null) return null;
  const { accepted, offers, terms } = d;
  if (side === 'payee') return { share: offers.payer ?? 0n, loser: null };
  return { share: accepted ? (offers.payee ?? terms.amount) : 0n, loser: null };
}

function closingOf(d: Deal, result: Result): GatewayDealClosing {
  const { share, loser } = result;
  const { amount, payee } = d.terms;
  const fee = d.jury === null ? 0n : payOf(d) * cast(d.jury);
  const owes = (side: LedgerSide): bigint => {
    if (loser !== null) return loser === side ? fee : 0n;
    return side === 'payee' ? fee / 2n : fee - fee / 2n;
  };
  const deposit = depositOf(d.terms);
  return {
    payeeShare: share,
    loser,
    toPayer: amount - share + deposit - owes('payer'),
    toPayee: share + (d.offers.payee === null ? 0n : deposit) - owes('payee'),
    toAppellant: d.appeal === null ? 0n : bondOf(d) - appealJurorPay(payOf(d)) * cast(d.appeal),
    appellant: d.appeal?.appellant ?? payee,
  };
}

function afterVote(round: Round, onAppeal: boolean, now: bigint, winner: LedgerSide): Round {
  const count = winner === 'payer' ? 'forPayer' : 'forPayee';
  const voted = { ...round, [count]: round[count] + 1n };
  const decides = round.decided === null && jurySize(onAppeal) < 2n * voted[count];
  return decides ? { ...voted, decided: { turn: now, winner } } : voted;
}

/** The number drawn for a period, once the period has begun. */
const drawn = (period: bigint, now: bigint): bigint | null =>
  now < period * DRAW_PERIOD_TURNS
    ? null
    : createHash('sha256').update(`draw ${period}`).digest().readBigUInt64BE();

const placeOf = (random: bigint, name: string, onAppeal: boolean, seat: bigint, places: bigint) =>
  createHash('sha256').update(`${random} ${name} ${onAppeal} ${seat}`).digest().readBigUInt64BE() %
  places;

export class DevLedgerDeals {
  #pools = new Map<string, GatewayJuryPool>();
  #places = new Map<string, Place>();
  #deals = new Map<string, Deal>();
  #counts = new Map<string, bigint>();
  #ballots = new Map<string, LedgerSide>();

  /** Do something to the deals and the pools, and take it back. */
  tried<T>(work: () => T): T {
    // What the maps hold is never changed, only replaced.
    const before = [
      new Map(this.#pools),
      new Map(this.#places),
      new Map(this.#deals),
      new Map(this.#counts),
      new Map(this.#ballots),
    ] as const;
    try {
      return work();
    } finally {
      [this.#pools, this.#places, this.#deals, this.#counts, this.#ballots] = before;
    }
  }

  /** Open a deal, by its payer or by the vote of a room: why not, or null. */
  open(now: bigint, number: string, terms: GatewayDealTerms): string | null {
    const name = `${terms.payer}/${number}`;
    if (!validTerms(terms)) return 'invalid terms';
    if (terms.contestBefore <= now) return 'its time is over';
    if (this.#deals.has(name)) return 'deal exists';
    const pool = this.#pools.get(terms.pool);
    if (pool === undefined) return 'no such pool';
    if (terms.resource !== pool.resource) return 'another resource';
    if (terms.amount > pool.largestDeal) return 'too large for the pool';
    const offers = { payer: null, payee: null };
    const none = { accepted: false, offers, offered: null, jury: null, appeal: null };
    this.#deals.set(name, { terms, opened: now, places: pool.places, ...none });
    return null;
  }

  /** Apply an action: why it is refused, or the money it moves, if any.
   *  `canPay` is asked before anything changes. */
  apply(
    now: bigint,
    signer: string,
    action: LedgerDealAction,
    canPay: (payment: LedgerPayment) => boolean,
  ): string | LedgerPayment | null {
    switch (action.kind) {
      case 'openPool':
        return this.#openPool(signer, action);
      case 'setPlace':
        return this.#setPlace(now, signer, action);
      case 'openDeal': {
        const terms = termsOf(action);
        if (signer !== terms.payer) return 'not the payer';
        if (action.deal !== (this.#counts.get(signer) ?? 0n)) return 'not the next deal';
        const payment = openingPayment(terms);
        if (!canPay(payment)) return 'insufficient balance';
        const refusal = this.open(now, `${action.deal}`, terms);
        if (refusal !== null) return refusal;
        this.#counts.set(signer, action.deal + 1n);
        return payment;
      }
      default:
    }
    const name = `${action.payer}/${action.deal}`;
    const deal = this.#deals.get(name);
    if (deal === undefined) return 'no such deal';
    if ('pool' in action && deal.terms.pool !== `${action.pool}`) return 'another pool';
    if ('resource' in action && deal.terms.resource !== `${action.resource}`) {
      return 'another resource';
    }
    const { terms } = deal;
    const side = sideOf(deal, signer);
    const pays = (amount: bigint): LedgerPayment => ({
      from: signer,
      resource: terms.resource,
      credits: [{ recipient: COURT, amount }],
    });
    if (action.kind === 'closeDeal') return this.#close(now, name, deal, side, action);
    switch (action.kind) {
      case 'acceptDeal':
        if (side !== 'payee') return 'not the payee';
        if (deal.accepted) return 'already accepted';
        if (terms.contestBefore <= now) return 'its time is over';
        this.#deals.set(name, { ...deal, accepted: true });
        return null;
      case 'offerSplit': {
        if (side === null) return 'not a side of the deal';
        if (!deal.accepted) return 'not accepted';
        if (resultOf(deal, now) !== null) return 'its result is final';
        if (deal.offers[side] !== null) return 'already offered';
        if (action.payeeShare > terms.amount) return 'more than the amount';
        if (action.deposit !== (side === 'payee' ? depositOf(terms) : 0n)) return 'wrong deposit';
        const payment = pays(action.deposit);
        if (!canPay(payment)) return 'insufficient balance';
        const offers = { ...deal.offers, [side]: action.payeeShare };
        const first = deal.offers[OTHER[side]] === null;
        const next = { ...deal, offers, offered: first ? now : deal.offered };
        const meets = gapOf(next) <= 3n * terms.minJurorPay;
        const jury = first || meets ? null : noVotes(now);
        this.#deals.set(name, { ...next, jury });
        return payment;
      }
      case 'castBallot':
        return this.#vote(now, signer, name, deal, action);
      case 'appealRuling': {
        const winner = deal.jury?.decided?.winner;
        if (winner === undefined || side !== OTHER[winner]) return 'not the side that lost';
        if (deal.appeal !== null) return 'already appealed';
        if (resultOf(deal, now) !== null) return 'its result is final';
        if (action.bond !== bondOf(deal)) return 'wrong bond';
        const payment = pays(action.bond);
        if (!canPay(payment)) return 'insufficient balance';
        this.#deals.set(name, { ...deal, appeal: { ...noVotes(now), appellant: signer } });
        return payment;
      }
    }
  }

  #openPool(
    signer: string,
    action: Extract<LedgerDealAction, { kind: 'openPool' }>,
  ): string | null {
    const pool = `${action.pool}`;
    if (this.#pools.has(pool)) return 'pool exists';
    const { resource, largestDeal } = action;
    this.#pools.set(pool, {
      pool,
      keeper: signer,
      places: 0n,
      resource: `${resource}`,
      largestDeal,
    });
    return null;
  }

  #setPlace(
    now: bigint,
    signer: string,
    action: Extract<LedgerDealAction, { kind: 'setPlace' }>,
  ): string | null {
    const pool = this.#pools.get(`${action.pool}`);
    if (pool === undefined) return 'no such pool';
    const key = `${action.pool}/${action.place}`;
    const place = this.#places.get(key);
    if (action.juror === 0n) {
      if (place === undefined) return 'nobody has the place';
      if (signer === place.juror && place.left === null) {
        this.#places.set(key, { ...place, left: now });
        return null;
      }
      if (signer !== pool.keeper) return 'not the keeper';
      if (place.removed !== null) return 'already removed';
      this.#places.set(key, { ...place, removed: now });
      return null;
    }
    if (signer !== pool.keeper) return 'not the keeper';
    if (action.place !== pool.places) return 'not the next place';
    this.#places.set(key, { juror: `${action.juror}`, since: now, left: null, removed: null });
    this.#pools.set(pool.pool, { ...pool, places: pool.places + 1n });
    return null;
  }

  #vote(
    now: bigint,
    signer: string,
    name: string,
    deal: Deal,
    action: Extract<LedgerDealAction, { kind: 'castBallot' }>,
  ): string | LedgerPayment {
    const jury = this.#jury(now, name, deal);
    if (jury === null || jury.onAppeal !== action.onAppeal) return 'no such jury';
    if (jury.random === null || jury.random !== `${action.random}`) return 'another draw';
    if (jury.period !== action.period || jury.pay !== action.pay) return 'another jury';
    const seat = jury.seats.find((s) => s.seat === `${action.seat}`);
    if (seat?.place !== `${action.place}` || seat.juror !== signer) return 'not the juror drawn';
    if (seat.vote !== null) return 'already voted';
    const round = action.onAppeal ? deal.appeal : deal.jury;
    if (round === null) return 'no such jury';
    const voted = afterVote(round, action.onAppeal, now, action.choice);
    this.#deals.set(name, {
      ...deal,
      ...(action.onAppeal && deal.appeal !== null
        ? { appeal: { ...voted, appellant: deal.appeal.appellant } }
        : { jury: voted }),
    });
    this.#ballots.set(`${name}/${signer}`, action.choice);
    return {
      from: COURT,
      resource: deal.terms.resource,
      credits: [{ recipient: signer, amount: jury.pay }],
    };
  }

  #close(
    now: bigint,
    name: string,
    deal: Deal,
    side: LedgerSide | null,
    action: Extract<LedgerDealAction, { kind: 'closeDeal' }>,
  ): string | LedgerPayment {
    const { terms } = deal;
    const result = resultOf(deal, now) ?? (side === null ? null : givesUp(deal, side));
    if (result === null) return 'no final result';
    const closing = closingOf(deal, result);
    if (
      terms.payee !== `${action.payee}` ||
      closing.appellant !== `${action.appellant}` ||
      closing.toPayer !== action.toPayer ||
      closing.toPayee !== action.toPayee ||
      closing.toAppellant !== action.toAppellant
    ) {
      return 'another payment';
    }
    this.#deals.delete(name);
    return {
      from: COURT,
      resource: terms.resource,
      credits: [
        { recipient: terms.payer, amount: closing.toPayer },
        { recipient: terms.payee, amount: closing.toPayee },
        { recipient: closing.appellant, amount: closing.toAppellant },
      ],
    };
  }

  #jury(now: bigint, name: string, deal: Deal): GatewayJury | null {
    const onAppeal = deal.appeal !== null;
    const round = deal.appeal ?? deal.jury;
    if (round === null || resultOf(deal, now) !== null || cast(round) >= jurySize(onAppeal)) {
      return null;
    }
    const from = drawTurn(round.start);
    const period = from / DRAW_PERIOD_TURNS;
    const random = drawn(period, now);
    const seats: GatewayJury['seats'] = [];
    if (random !== null && deal.places > 0n) {
      const open = openSeats(onAppeal, from, now);
      for (let seat = 0n; seat < open; seat += 1n) {
        const place = placeOf(random, name, onAppeal, seat, deal.places);
        const juror = this.#sitting(deal, round, place);
        const vote = juror === null ? null : (this.#ballots.get(`${name}/${juror}`) ?? null);
        seats.push({ seat: `${seat}`, place: `${place}`, juror, vote });
      }
    }
    return {
      onAppeal,
      period,
      random: random === null ? null : `${random}`,
      pay: onAppeal ? appealJurorPay(payOf(deal)) : payOf(deal),
      seats,
    };
  }

  /** Who has the place, if that account may sit in this round. */
  #sitting(deal: Deal, round: Round, number: bigint): string | null {
    const place = this.#places.get(`${deal.terms.pool}/${number}`);
    if (place === undefined || place.since + STANDING_TURNS > deal.opened) return null;
    if (place.removed !== null && place.removed < deal.opened) return null;
    if (place.left !== null && place.left <= round.start) return null;
    const party = sideOf(deal, place.juror) !== null || place.juror === deal.terms.payer;
    return party ? null : place.juror;
  }

  deal(now: bigint, payer: string, number: string): Omit<GatewayDeal, 'confirming'> | null {
    const d = this.#deals.get(`${payer}/${number}`);
    if (d === undefined) return null;
    const closing = (result: Result | null) => (result === null ? null : closingOf(d, result));
    const result = resultOf(d, now);
    const ifGivenUp = (side: LedgerSide) => closing(result === null ? givesUp(d, side) : null);
    return {
      payer,
      deal: number,
      terms: d.terms,
      opened: d.opened,
      places: d.places,
      accepted: d.accepted,
      payerOffer: d.offers.payer,
      payeeOffer: d.offers.payee,
      offered: d.offered,
      jury: d.jury,
      appeal: d.appeal,
      deposit: depositOf(d.terms),
      jurorPay: payOf(d),
      bond: bondOf(d),
      closing: closing(result),
      payerGivesUp: ifGivenUp('payer'),
      payeeGivesUp: ifGivenUp('payee'),
      turn: now,
    };
  }

  jury(now: bigint, payer: string, number: string): GatewayJury | null {
    const name = `${payer}/${number}`;
    const deal = this.#deals.get(name);
    return deal === undefined ? null : this.#jury(now, name, deal);
  }

  pool(number: string): GatewayJuryPool | null {
    return this.#pools.get(number) ?? null;
  }

  place(pool: string, place: string): Place | null {
    return this.#places.get(`${pool}/${place}`) ?? null;
  }
}

/** What opening a deal takes from its payer: the amount and the deposit. */
export const openingPayment = (terms: GatewayDealTerms): LedgerPayment => ({
  from: terms.payer,
  resource: terms.resource,
  credits: [{ recipient: COURT, amount: terms.amount + depositOf(terms) }],
});
