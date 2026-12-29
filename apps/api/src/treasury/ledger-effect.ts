// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a proposal does on the ledger if it passes (GL.7): a payout, a payout that
// is held until the work is delivered, a new charter or new officers.  Worked out from Licio's own record when the proposal
// is made and again when its vote is opened, so that nobody is asked to vote on
// an effect the text no longer describes.

import { createHash } from 'node:crypto';
import {
  type LawPack,
  LEDGER_TURN_SECONDS,
  lawPackSchema,
  PAYOUT_CATEGORY,
} from '@licio/governance';
import {
  charterSectionsSchema,
  heldGrantSchema,
  hexAddressSchema,
  ledgerTreasuryAccount,
} from '@licio/shared';
import type { GatewayAccount, KnomosisGateway } from '../knomosis/gateway.js';
import type { GatewayDealTerms } from '../knomosis/gateway-schemas.js';
import { pinnedDeployment } from '../knomosis/pin.js';
import { canonicalText, type LedgerEffect } from '../knomosis/room-events.js';
import type { GovernanceProposalRecord } from '../knomosis/stores.js';
import { charterContentHash } from './charter.js';
import { type LedgerCharterDeps, ledgerCharterOf } from './ledger-charter.js';
import { ledgerAway, payableAt } from './payout-limits.js';
import { type TreasuryGovernanceError, tgErr } from './profile.js';
import type { Registrar } from './registrar.js';
import type { TreasuryRecord } from './stores.js';

export interface LedgerEffectDeps extends LedgerCharterDeps {
  registrar: Registrar;
  gateway: () => KnomosisGateway | null;
  now: () => number;
}

/** The ledger account a wallet signs for, or why there is none. */
export async function ledgerAccountOf(
  gateway: KnomosisGateway | null,
  address: string,
): Promise<TreasuryGovernanceError | { ok: true; account: GatewayAccount }> {
  const read = await gateway?.getAccountByAddress(address);
  if (read === undefined || read.kind === 'unavailable') return ledgerAway();
  // An account can have replaced its key: the address then still finds it, but
  // no longer signs for it.
  if (
    read.kind === 'missing' ||
    read.value.signerAddress?.toLowerCase() !== address.toLowerCase()
  ) {
    return tgErr(409, 'ledger_account_missing', `${address} has no account on the ledger yet.`);
  }
  return { ok: true, account: read.value };
}

type EffectSource = Pick<
  GovernanceProposalRecord,
  | 'roomId'
  | 'proposalType'
  | 'title'
  | 'plainLanguageSummary'
  | 'expectedDeliverable'
  | 'requestedAmount'
  | 'asset'
  | 'recipientRef'
  | 'requestedAction'
  | 'ledgerEffect'
  | 'deliberationEndsAt'
>;

/** Whether a payout proposal asks for its money to be held first. */
export const isHeld = (proposal: Pick<EffectSource, 'requestedAction'>): boolean =>
  proposal.requestedAction['held'] !== undefined;

/** What both sides agreed has to be true when the work is done. */
export const checksOf = (proposal: Pick<GovernanceProposalRecord, 'requestedAction'>): string[] =>
  heldGrantSchema.safeParse(proposal.requestedAction['held']).data?.checks ?? [];

export async function ledgerEffectOf(
  deps: LedgerEffectDeps,
  treasury: TreasuryRecord,
  proposal: EffectSource,
): Promise<TreasuryGovernanceError | { ok: true; effect: LedgerEffect }> {
  const gateway = deps.gateway();
  const action = proposal.requestedAction;
  if (PAYOUT_CATEGORY[proposal.proposalType] !== undefined) {
    const { asset, requestedAmount, recipientRef } = proposal;
    const resource = pinnedDeployment(treasury.deploymentId)?.resources[asset ?? ''];
    if (resource === undefined || requestedAmount === null || recipientRef === null) {
      return tgErr(400, 'asset_unsupported', 'The ledger does not carry this asset.');
    }
    const payee = await ledgerAccountOf(gateway, recipientRef);
    if (!payee.ok) return payee;
    const recipient = payee.account.actorId;
    if (isHeld(proposal)) {
      return heldEffect(deps, treasury, proposal, {
        resource,
        payee: recipient,
        amount: BigInt(requestedAmount),
      });
    }
    return {
      ok: true,
      effect: { kind: 'payout', resource, recipient, amount: BigInt(requestedAmount) },
    };
  }
  if (proposal.proposalType === 'steward_rotation') {
    const winner = hexAddressSchema.safeParse(action['steward']);
    if (!winner.success) {
      return tgErr(400, 'steward_invalid', 'Name the wallet that will be the room’s steward.');
    }
    const steward = await ledgerAccountOf(gateway, winner.data);
    if (!steward.ok) return steward;
    const registrar = await deps.registrar.account();
    if (registrar === null) return ledgerAway();
    return {
      ok: true,
      effect: { kind: 'officers', registrar, steward: steward.account.actorId },
    };
  }
  const room = await gateway?.getRoom(treasury.ledgerRoom);
  if (room?.kind !== 'ok') return ledgerAway();
  const change = await charterChange(deps, proposal);
  const charter =
    change &&
    (await ledgerCharterOf(deps, proposal.roomId, room.value.charter.exitAddress, change));
  if (charter === null) {
    return tgErr(409, 'charter_incomplete', 'The room has no charter and law pack to change.');
  }
  // Under such a rule nothing could pass, a vote to change it back included.
  const voters = BigInt(room.value.members);
  if (voters < charter.charterRule.minApprovals || voters < charter.payoutRule.minApprovals) {
    return tgErr(
      409,
      'approvals_out_of_reach',
      'The law pack asks for more approvals than the room has voters.',
    );
  }
  return { ok: true, effect: { kind: 'charter', charter } };
}

/** The hash of what was agreed, which the deal carries on the ledger. */
export const agreementHash = (
  proposal: Pick<EffectSource, 'title' | 'plainLanguageSummary' | 'expectedDeliverable'>,
  checks: readonly string[],
): string => {
  const { title, plainLanguageSummary: summary, expectedDeliverable: deliverable } = proposal;
  const text = canonicalText({ title, summary, deliverable, checks });
  return `0x${createHash('sha256').update(text, 'utf8').digest('hex')}`;
};

/** The time the payee needs at least, between the money being set aside and the
 *  time for objections ending: to accept the grant, and for the room to look. */
const LEAST_RUNNING_MS = 86_400_000;

async function heldEffect(
  deps: LedgerEffectDeps,
  treasury: TreasuryRecord,
  proposal: EffectSource,
  paid: Pick<GatewayDealTerms, 'resource' | 'payee' | 'amount'>,
): Promise<TreasuryGovernanceError | { ok: true; effect: LedgerEffect }> {
  const held = heldGrantSchema.safeParse(proposal.requestedAction['held']);
  const fixed = pinnedDeployment(treasury.deploymentId)?.jury_pool;
  if (!held.success || fixed === undefined) {
    return tgErr(400, 'held_terms_invalid', 'Say when it is delivered and what is paid by then.');
  }
  const { amount, payee } = paid;
  const fallbackShare = BigInt(held.data.fallback_share);
  if (fallbackShare > amount) {
    return tgErr(400, 'held_terms_invalid', 'The payee cannot get more than the grant.');
  }
  if (paid.resource !== pinnedDeployment(treasury.deploymentId)?.resources[fixed.asset]) {
    return tgErr(409, 'held_asset', `The pool of jurors takes only grants in ${fixed.asset}.`);
  }
  const minJurorPay = BigInt(fixed.min_juror_pay);
  if (3n * minJurorPay > amount) {
    return tgErr(409, 'held_too_small', 'The grant is too small to pay jurors from.');
  }
  const gateway = deps.gateway();
  const [room, pool, limits, keeper] = await Promise.all([
    gateway?.getRoom(treasury.ledgerRoom),
    gateway?.getJuryPool(fixed.number),
    gateway?.getLimits(),
    deps.registrar.account(),
  ]);
  if (room?.kind !== 'ok' || limits?.kind !== 'ok' || !pool || pool.kind === 'unavailable') {
    return ledgerAway();
  }
  if (pool.kind === 'missing' || pool.value.keeper !== keeper) {
    return tgErr(409, 'no_jury_pool', 'There is no pool of jurors on this ledger yet.');
  }
  if (amount > pool.value.largestDeal) {
    return tgErr(409, 'held_too_large', 'The pool of jurors takes no grant of this size.');
  }
  const { steward, charter } = room.value;
  if (steward === payee) {
    return tgErr(409, 'held_with_steward', 'The steward acts for the room, so cannot be paid.');
  }
  // The turn is worked out once: the ledger's own clock may not agree with ours
  // to the turn when the vote is opened.
  const before = proposal.ledgerEffect?.['terms'] as { contestBefore?: string } | undefined;
  const { turn } = limits.value;
  const wait = (Date.parse(held.data.deliver_by) - deps.now()) / 1000 / LEDGER_TURN_SECONDS;
  const contestBefore =
    before?.contestBefore === undefined
      ? BigInt(turn) + BigInt(Math.ceil(wait))
      : BigInt(before.contestBefore);
  const opened = Math.max(deps.now(), Date.parse(proposal.deliberationEndsAt ?? '') || 0);
  if (Date.parse(held.data.deliver_by) < payableAt(charter.payoutRule, opened) + LEAST_RUNNING_MS) {
    return tgErr(409, 'held_too_soon', 'The vote would not be over a day before that date.');
  }
  const terms: GatewayDealTerms = {
    agreement: agreementHash(proposal, held.data.checks),
    ...paid,
    payer: ledgerTreasuryAccount(treasury.ledgerRoom),
    agent: steward,
    pool: fixed.number,
    fallbackShare,
    contestBefore,
    minJurorPay,
  };
  return { ok: true, effect: { kind: 'deal', terms } };
}

/** The new text, or the new pack, of a charter proposal. */
async function charterChange(deps: LedgerCharterDeps, proposal: EffectSource) {
  const { requestedAction: action } = proposal;
  if (proposal.proposalType === 'charter_update') {
    const sections = charterSectionsSchema.safeParse(action['sections']);
    return sections.success ? { contentHash: charterContentHash(sections.data) } : null;
  }
  const record = await deps.lawPacks.get(String(action['law_pack_id']));
  if (record?.roomId !== proposal.roomId || record.published !== true) return null;
  const pack: LawPack = lawPackSchema.parse(record.lawPack);
  return { lawPack: { record, pack } };
}
