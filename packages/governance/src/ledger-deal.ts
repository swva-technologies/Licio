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
/** Turns that a jury has to decide. */
export const JURY_TURNS = 7n * DEAL_DAY_TURNS;
/** Turns between a ruling and its becoming final, in which it can be appealed. */
export const APPEAL_TURNS = DEAL_DAY_TURNS;
/** Turns between joining a pool and the first case. */
export const STANDING_TURNS = 28n * DEAL_DAY_TURNS;
/** Turns until the place of a juror who left can be given to another. */
export const PLACE_FREE_TURNS = JURY_TURNS + DEAL_DAY_TURNS;

/** Three jurors, and seven on appeal. */
export const jurySize = (onAppeal: boolean): bigint => (onAppeal ? 7n : 3n);

/** What one juror is paid when this much is in dispute: a thirtieth of it. */
export function jurorPay(gap: bigint, minJurorPay: bigint): bigint {
  const share = gap / 30n;
  return share > minJurorPay ? share : minJurorPay;
}

/** What each side has to have on deposit: the dearest first jury. */
export const dealDeposit = (amount: bigint, minJurorPay: bigint): bigint =>
  jurySize(false) * jurorPay(amount, minJurorPay);

/** The first turn in which the jury of a case that was complete in turn `start`
 *  can be drawn. */
export const drawTurn = (start: bigint): bigint =>
  (start / DRAW_PERIOD_TURNS + 2n) * DRAW_PERIOD_TURNS;
