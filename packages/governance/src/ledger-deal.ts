// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The times and prices of a deal on the Knomosis ledger (Knomosis
// `LegalKernel/Deals/Action.lean`, design `docs/planning/jury_design.md`): the
// one copy of them in Licio, for what its pages say and for the in-memory ledger.
// The ledger itself decides.

/** Turns in a day. */
export const DEAL_DAY_TURNS = 240n;
/** L1 draws once for each period of this many turns. */
export const DRAW_PERIOD_TURNS = 60n;
/** Turns to answer the other side's offer. */
export const ANSWER_TURNS = 3n * DEAL_DAY_TURNS;
/** Turns that the jurors drawn first have to themselves. */
export const FIRST_SET_TURNS = 7n * DEAL_DAY_TURNS;
/** Turns after which more seats open, once those are over. */
export const SPARE_TURNS = DEAL_DAY_TURNS / 2n;
/** Turns that a jury has to decide. */
export const JURY_TURNS = 10n * DEAL_DAY_TURNS;
/** Turns between a ruling and its becoming final, in which it can be appealed. */
export const APPEAL_TURNS = DEAL_DAY_TURNS;
/** Turns between joining a pool and the first deal whose jury can be drawn from it. */
export const STANDING_TURNS = 28n * DEAL_DAY_TURNS;

/** Three jurors, and fifteen on appeal. */
export const jurySize = (onAppeal: boolean): bigint => (onAppeal ? 15n : 3n);

/** The seats that are open in a turn, of a jury drawn in turn `drawnIn`: one for
 *  each juror, and from the seventh day on a few more each half day. */
export function openSeats(onAppeal: boolean, drawnIn: bigint, now: bigint): bigint {
  const since = now + SPARE_TURNS - drawnIn - FIRST_SET_TURNS;
  return jurySize(onAppeal) + (since < 0n ? 0n : (onAppeal ? 3n : 1n) * (since / SPARE_TURNS));
}

/** What a juror of the first jury is paid when this much is in dispute: a
 *  thirtieth of it. */
export function jurorPay(gap: bigint, minJurorPay: bigint): bigint {
  const share = gap / 30n;
  return share > minJurorPay ? share : minJurorPay;
}

/** What an appeal costs at most, when each juror of the first jury was paid `pay`. */
export const appealBond = (pay: bigint): bigint => 7n * pay;

/** What a juror of the appeal is paid: the fifteen share the bond. */
export const appealJurorPay = (pay: bigint): bigint => appealBond(pay) / jurySize(true);

/** What each side has to have on deposit: the dearest first jury. */
export const dealDeposit = (amount: bigint, minJurorPay: bigint): bigint =>
  jurySize(false) * jurorPay(amount, minJurorPay);

/** The first turn in which the jury of a case that was complete in turn `start`
 *  can be drawn. */
export const drawTurn = (start: bigint): bigint =>
  (start / DRAW_PERIOD_TURNS + 2n) * DRAW_PERIOD_TURNS;
