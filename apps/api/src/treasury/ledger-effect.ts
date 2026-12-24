// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a proposal does on the ledger if it passes (GL.7): a payout, a new
// charter or new officers.  Worked out from Licio's own record when the proposal
// is made and again when its vote is opened, so that nobody is asked to vote on
// an effect the text no longer describes.

import { type LawPack, lawPackSchema, PAYOUT_CATEGORY } from '@licio/governance';
import { charterSectionsSchema, hexAddressSchema } from '@licio/shared';
import type { GatewayAccount, KnomosisGateway } from '../knomosis/gateway.js';
import { pinnedDeployment } from '../knomosis/pin.js';
import type { LedgerEffect } from '../knomosis/room-events.js';
import type { GovernanceProposalRecord } from '../knomosis/stores.js';
import { charterContentHash } from './charter.js';
import { type LedgerCharterDeps, ledgerCharterOf } from './ledger-charter.js';
import { ledgerAway } from './payout-limits.js';
import { type TreasuryGovernanceError, tgErr } from './profile.js';
import type { Registrar } from './registrar.js';
import type { TreasuryRecord } from './stores.js';

export interface LedgerEffectDeps extends LedgerCharterDeps {
  registrar: Registrar;
  gateway: () => KnomosisGateway | null;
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
  'roomId' | 'proposalType' | 'requestedAmount' | 'asset' | 'recipientRef' | 'requestedAction'
>;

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
