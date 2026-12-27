// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The SSOT that maps a fund movement onto the compliance facts every gate needs
// (WS-N.1.1c / WS-N.2.2c).  Pure, shared, and deliberately here rather than in
// either bounded context.
//
// One transfer crosses the compliance seam from two sides, the payment intent
// and the signed action, and each gate needs the same facts: the §22.2 policy
// cell, the field that names the target, the subject of a review.  They are
// derived here and nowhere else, so the two sides cannot disagree.

import type { CryptoFeatureCell } from '../schemas/jurisdiction.js';
import type { KnomosisEnvironment } from '../schemas/knomosis-api.js';
import type { PaymentTargetType } from '../schemas/treasury-governance-api.js';
import type { KnomosisSignedActionType } from './typed-data.js';

/**
 * The signed-message field naming a deposit's TARGET.  Two same-shape deposits
 * (same room, asset, amount) must still bind distinct intents, and a claimed
 * intent must name the target the signature commits to.
 */
export const TARGET_ID_FIELD_FOR_ACTION: Readonly<Record<PaymentTargetType, string>> = {
  treasury_deposit: 'treasuryId',
  bounty_contribution: 'bountyId',
};

/** Environments whose actions move REAL funds (everything else is play money). */
export const REAL_FUNDS_ENVIRONMENTS: ReadonlySet<KnomosisEnvironment> = new Set([
  'capped_production',
  'mature_production',
]);

/** Money entering a room treasury: the actions a payment intent settles through. */
const isPayIn = (actionType: KnomosisSignedActionType): boolean =>
  Object.hasOwn(TARGET_ID_FIELD_FOR_ACTION, actionType);

/** The steps by which a room pays out: the members' decision to, and the payment.
 *  A grant that is held first leaves the treasury when it is set aside, and
 *  reaches the payee when its deal closes. */
const PAY_OUT_DECISIONS: ReadonlySet<KnomosisSignedActionType> = new Set([
  'payout_proposal',
  'deal_proposal',
]);
const PAY_OUTS: ReadonlySet<KnomosisSignedActionType> = new Set([
  'grant_payout',
  'deal_opening',
  'deal_close',
]);
/** The steps of a held grant that move a person's own money: the payee's deposit
 *  comes with its offer, a loser's bond with the appeal, and a ballot is paid. */
const DEAL_PAYMENTS: ReadonlySet<KnomosisSignedActionType> = new Set([
  'deal_offer',
  'deal_appeal',
  'deal_ballot',
]);
const isRoomPayout = (actionType: KnomosisSignedActionType): boolean =>
  PAY_OUT_DECISIONS.has(actionType) || PAY_OUTS.has(actionType);

/** Whether an action moves money between a room, the sides of a held grant and its
 *  jurors, or decides that it will: its parties are screened (WS-L.3.1b), and at the vote as well as the
 *  payment, because a passed payout is no longer Licio's to stop. */
export const isFundTransfer = (actionType: KnomosisSignedActionType): boolean =>
  isPayIn(actionType) || isRoomPayout(actionType) || DEAL_PAYMENTS.has(actionType);

/**
 * The §22.2 policy cell an action exercises ON a given deployment.
 *
 * Environment-aware, and that is the whole point: a region may enable
 * `testnet_transactions` while leaving both real-funds cells disabled — the
 * ordinary posture for a jurisdiction that has not approved production. Asking
 * a static `production_payments` for a testnet deposit reports that region
 * `blocked` and rejects an action its own cell permits.
 *
 * Non-real-funds environments (`local`, `testnet`) move no money whatever the
 * action is, so every value-bearing action there is a testnet transaction.
 * `governance` is the exception in both directions: a binding signature is a
 * governance act on any deployment, and its cell must answer for that — a
 * region can enable payments and prohibit governance.
 */
export function featureCellForAction(
  actionType: KnomosisSignedActionType,
  environment: KnomosisEnvironment,
): CryptoFeatureCell {
  if (!isPayIn(actionType) && !PAY_OUTS.has(actionType) && !DEAL_PAYMENTS.has(actionType)) {
    return 'governance';
  }
  if (!REAL_FUNDS_ENVIRONMENTS.has(environment)) return 'testnet_transactions';
  return isPayIn(actionType) ? 'production_payments' : 'treasury_operations';
}

/**
 * EVERY address a fund transfer touches, for sanctions screening — the payer
 * who authorizes it, the payee who receives it and who gets a bond back,
 * deduplicated.
 *
 * Both legs used to screen `recipient ?? actor`, which quietly means: a deposit
 * (no recipient) screens its actor at every action, while a payout screens only
 * its recipient and NEVER its actor.  A member's wallet is therefore
 * address-screened exactly once, at link — so a link-time screening outage, or
 * a sanctions match whose case could not be recorded, leaves an unscreened
 * wallet authorizing real payouts for good.  Sanctions apply to both
 * counterparties, so both are screened, and the asymmetry is gone.
 *
 * Returned lowercase and deduped: a self-transfer screens one address once.
 */
export function screeningTargetsFor(message: Record<string, unknown>): string[] {
  // A closing that gives nothing back to who appealed does not pay them.
  const refunded = message['toAppellant'] === '0' ? null : message['appellantAddress'];
  const parties = [message['actor'], message['recipient'], refunded];
  const seen = new Set<string>();
  for (const party of parties) {
    if (typeof party === 'string' && party.length > 0) seen.add(party.toLowerCase());
  }
  return [...seen];
}

/** Who a compliance review is ABOUT — not necessarily who triggered it. */
export interface ReviewSubject {
  kind: 'user' | 'room';
  ref: string;
}

/**
 * The review subject for an amount-bearing movement.
 *
 *   • money paid IN: the payer.
 *   • money paid OUT of a room treasury: the ROOM, not whoever enacted it.  The
 *     members decide it, and one payout must have one review, from the
 *     opening of its vote to its enactment, whoever takes either step.
 *   • governance moves nothing, so it never reaches the high-value branch.
 *
 * Derived from the ACTION, not the cell: the cell collapses to
 * `testnet_transactions` off production, and a testnet payout is still the
 * room's review.
 */
export function reviewSubjectForAction(
  actionType: KnomosisSignedActionType,
  actor: { userId: string; roomId: string },
): ReviewSubject {
  return isRoomPayout(actionType)
    ? { kind: 'room', ref: actor.roomId }
    : { kind: 'user', ref: actor.userId };
}
