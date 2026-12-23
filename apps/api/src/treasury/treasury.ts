// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M.2.1a/b — the REAL-asset room treasury.  One treasury per room: the
// account the Knomosis ledger keeps for the matching ledger room.  No key can
// sign for it and it is nobody else's account, so there is no address to
// provision and none to commingle; what is checked is that the ledger room
// exists, that whoever attaches it is its steward THERE, and that it is the room
// Licio would have opened: its registrar, its charter and its voting rules.  Accepted assets
// are validated against the interim asset registry, and the dashboard view
// serves ONLY last-reconciled balances.

import { ledgerTreasuryAccount, type RoomTreasuryWire } from '@licio/shared';
import { hashFinancialWalletAddress } from '../identity/siwe.js';
import type { KnomosisGateway } from '../knomosis/gateway.js';
import { pinnedDeployment } from '../knomosis/pin.js';
import { KNOMOSIS_ASSET_DECIMALS } from '../knomosis/preflight.js';
import { canonicalText } from '../knomosis/room-events.js';
import type { FinancialWalletStore } from '../knomosis/stores.js';
import { appendChainedAudit } from './audit-chain.js';
import { type LedgerCharterDeps, ledgerCharterOf } from './ledger-charter.js';
import { ensureProfile, type TreasuryGovernanceError, tgErr } from './profile.js';
import type { Registrar } from './registrar.js';
import type { TreasuryRecord } from './stores.js';

export interface TreasuryServiceDeps extends LedgerCharterDeps {
  registrar: Registrar;
  wallets: FinancialWalletStore;
  gateway: () => KnomosisGateway | null;
  masterSecret: string;
}

export interface CreateTreasuryInput {
  roomId: string;
  deploymentId: string;
  /** The room's number on the ledger. */
  ledgerRoom: string;
  acceptedAssets: string[];
  depositLimits: TreasuryRecord['depositLimits'];
  actorUserId: string;
}

/**
 * Is it a room of this steward's, and governed as Licio says?  Without the first
 * a steward here could attach a ledger room someone else runs, and deposits meant
 * for this room would be that room's to spend; without the second its members
 * would vote under rules other than the ones they are shown.
 */
async function ledgerRoomObjection(
  deps: TreasuryServiceDeps,
  input: CreateTreasuryInput,
): Promise<TreasuryGovernanceError | null> {
  const unavailable = tgErr(503, 'gateway_unavailable', 'The Knomosis ledger is not available.');
  const gateway = deps.gateway();
  if (gateway === null) return unavailable;
  const room = await gateway.getRoom(input.ledgerRoom);
  if (room.kind === 'unavailable') return unavailable;
  if (room.kind === 'missing') {
    return tgErr(409, 'ledger_room_unknown', 'The ledger has no such room.');
  }
  const steward = await gateway.getAccount(room.value.steward);
  if (steward.kind === 'unavailable') return unavailable;
  const address = steward.kind === 'ok' ? steward.value.signerAddress : null;
  const hash =
    address === null ? null : hashFinancialWalletAddress(deps.masterSecret, address.toLowerCase());
  const wallets = await deps.wallets.listByUser(input.actorUserId, false);
  if (!wallets.some((w) => w.unlinkState === 'active' && w.addressHashHex === hash)) {
    return tgErr(
      403,
      'not_ledger_steward',
      'Only the wallet that is this ledger room’s steward can attach it.',
    );
  }
  const registrar = await deps.registrar.account();
  if (registrar === null) return unavailable;
  const { charter } = room.value;
  const own = await ledgerCharterOf(deps, input.roomId, charter.exitAddress);
  if (
    room.value.registrar === registrar &&
    own !== null &&
    canonicalText(charter) === canonicalText(own)
  ) {
    return null;
  }
  return tgErr(
    409,
    'ledger_room_mismatch',
    'That ledger room does not have this room’s charter, voting rules and registrar.',
  );
}

/**
 * Provision the room treasury (WS-M.2.1a).  Uniqueness rides the store's
 * unique indexes.
 */
export async function createTreasury(
  deps: TreasuryServiceDeps,
  input: CreateTreasuryInput,
): Promise<TreasuryGovernanceError | { ok: true; treasury: TreasuryRecord }> {
  // The deployment must be a pinned ACTIVE one: an arbitrary/retired id
  // would provision a treasury whose deposits can never preflight correctly.
  const deployment = pinnedDeployment(input.deploymentId);
  if (deployment?.status !== 'active') {
    return tgErr(409, 'deployment_unknown', 'Unknown or inactive deployment.');
  }
  for (const asset of input.acceptedAssets) {
    if (KNOMOSIS_ASSET_DECIMALS[asset] === undefined) {
      return tgErr(400, 'asset_unsupported', `Asset "${asset}" has no validated precision.`);
    }
    if (deployment.resources[asset] === undefined) {
      return tgErr(400, 'asset_unsupported', `The ledger does not carry the asset "${asset}".`);
    }
  }
  const refused = await ledgerRoomObjection(deps, input);
  if (refused !== null) return refused;
  const record: TreasuryRecord = {
    treasuryId: deps.uuid(),
    roomId: input.roomId,
    deploymentId: input.deploymentId,
    ledgerRoom: input.ledgerRoom,
    acceptedAssets: [...input.acceptedAssets],
    balanceSnapshot: null,
    balancesReconciledAt: null,
    depositLimits: { ...input.depositLimits },
    freezeState: 'active',
    freezeReason: null,
    freezeCascade: false,
    pauseFlags: { deposits: false, proposals: false, executions: false },
    reconciliationState: 'pending',
    createdAt: new Date(deps.now()).toISOString(),
  };
  const inserted = await deps.treasuries.insert(record);
  if (inserted === null) {
    return tgErr(
      409,
      'treasury_exists',
      'This room already has a treasury, or the ledger room is already attached.',
    );
  }
  await ensureProfile(deps, input.roomId);
  // COLUMN-scoped pointer: a whole-record upsert from the stale read could
  // clobber a freeze recorded after the route's writability check (W9).
  await deps.profiles.setTreasuryPointer(
    input.roomId,
    inserted.treasuryId,
    new Date(deps.now()).toISOString(),
  );
  await appendChainedAudit(deps, {
    roomId: input.roomId,
    actionType: 'treasury_created',
    actorUserId: input.actorUserId,
    details: {
      treasury_id: inserted.treasuryId,
      deployment_id: inserted.deploymentId,
      accepted_assets: inserted.acceptedAssets,
    },
    treasuryId: inserted.treasuryId,
  });
  return { ok: true, treasury: inserted };
}

/** The dashboard projection (WS-M.2.2c): last-RECONCILED balances only. */
export async function treasuryDashboard(
  deps: TreasuryServiceDeps,
  roomId: string,
): Promise<RoomTreasuryWire | null> {
  const treasury = await deps.treasuries.getByRoom(roomId);
  if (treasury === null) return null;
  return {
    treasury_id: treasury.treasuryId,
    room_id: treasury.roomId,
    deployment_id: treasury.deploymentId,
    treasury_account: ledgerTreasuryAccount(treasury.ledgerRoom),
    accepted_assets: treasury.acceptedAssets,
    balances: Object.entries(treasury.balanceSnapshot ?? {}).map(([asset, amount]) => ({
      asset,
      amount,
    })),
    balances_reconciled_at: treasury.balancesReconciledAt,
    deposit_limits: {
      per_user_per_period: treasury.depositLimits.perUserPerPeriod,
      per_room_per_period: treasury.depositLimits.perRoomPerPeriod,
      per_deposit_max: treasury.depositLimits.perDepositMax,
      period_seconds: treasury.depositLimits.periodSeconds,
    },
    freeze_state: treasury.freezeState,
    freeze_reason: treasury.freezeReason,
    pause_flags: treasury.pauseFlags,
    reconciliation_state: treasury.reconciliationState,
    created_at: treasury.createdAt,
  };
}
