// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A room's list of voters on the ledger (GL.7).
//
// The list is public for good, so nobody is on it who did not ask.  A member
// asks with one wallet; the sweep then has Licio's registrar write the role, and
// take it back when the member leaves, unlinks the wallet or no longer meets the
// platform's bar for governance or the law pack's rules.  `wanted` is the member's wish and `member` the ledger's
// word, so a sweep that stops half-way goes on where it was.

import { checkVoterEligibility } from '@licio/governance';
import type { VoterRegistration } from '@licio/shared';
import type { ForumServices } from '../forum/services.js';
import type { GovernanceEligibilityDenial } from '../governance/eligibility.js';
import type { IdentityServices } from '../identity/services.js';
import { hashFinancialWalletAddress } from '../identity/siwe.js';
import type { KnomosisGateway } from '../knomosis/gateway.js';
import type { RoomGovernancePort } from '../knomosis/preflight.js';
import type { KnomosisServices } from '../knomosis/services.js';
import type { FinancialWalletRecord, FinancialWalletStore } from '../knomosis/stores.js';
import { activeLawPack, type LawPackDeps } from './law-packs.js';
import { type TreasuryGovernanceError, tgErr } from './profile.js';
import type { Registrar } from './registrar.js';
import type { RoomVoterRecord, RoomVoterStore } from './stores.js';

/** What the law pack's rules ask about a member.  Null facts are unknown. */
export interface MemberFacts {
  membershipDays: number | null;
  contributionCount: number;
  verifiedIdentity: boolean;
}

export interface MembershipFactsPort {
  /** Null when the member has no subscription to the room. */
  memberFacts(roomId: string, userId: string): Promise<MemberFacts | null>;
}

export function buildMembershipFactsPort(
  forum: ForumServices,
  identity: IdentityServices,
  knomosis: KnomosisServices,
): MembershipFactsPort {
  return {
    memberFacts: async (roomId, userId) => {
      const subscription = await forum.rooms.getSubscription(roomId, userId);
      if (subscription?.status !== 'active') return null;
      // Membership starts when it was granted.  Rows from before that field
      // existed fall back to the request.
      const since = Date.parse(subscription.joinedAt ?? subscription.requestedAt);
      return {
        membershipDays: Number.isFinite(since) ? daysSince(knomosis.now(), since) : null,
        contributionCount: await knomosis.governanceAudit.countQualifyingByRoomActor(
          roomId,
          userId,
        ),
        verifiedIdentity: (await identity.store.getAuth(userId))?.emailVerified === true,
      };
    },
  };
}

const daysSince = (now: number, then: number): number =>
  Math.max(0, Math.floor((now - then) / 86_400_000));

export interface VoterDeps extends LawPackDeps {
  voters: RoomVoterStore;
  wallets: FinancialWalletStore;
  rooms: RoomGovernancePort;
  membership: MembershipFactsPort;
  registrar: Registrar;
  /** The platform's own bar for taking part in governance; null when met. */
  governanceEligibility: (userId: string) => Promise<GovernanceEligibilityDenial | null>;
  gateway: () => KnomosisGateway | null;
  masterSecret: string;
  alert: (event: string, meta: Record<string, unknown>) => void;
}

/** Why this member may not be a voter of the room, or null. */
async function voterObjection(
  deps: VoterDeps,
  roomId: string,
  userId: string,
  wallet: Pick<FinancialWalletRecord, 'linkedAt'> | null,
): Promise<string | null> {
  const denial = await deps.governanceEligibility(userId);
  return denial?.message ?? (await roomObjection(deps, roomId, userId, wallet));
}

/** Why the room's law pack does not admit this member as a voter, or null. */
async function roomObjection(
  deps: VoterDeps,
  roomId: string,
  userId: string,
  wallet: Pick<FinancialWalletRecord, 'linkedAt'> | null,
): Promise<string | null> {
  if (!(await deps.rooms.isMember(roomId, userId))) return 'Only members of the room vote.';
  const active = await activeLawPack(deps, roomId);
  if (active === null) return 'The room has no law pack.';
  const facts = await deps.membership.memberFacts(roomId, userId);
  const decision = checkVoterEligibility(
    {
      membershipDays: facts?.membershipDays ?? null,
      contributionCount: facts?.contributionCount ?? null,
      verifiedIdentity: facts?.verifiedIdentity ?? false,
      walletAgeDays: wallet === null ? null : daysSince(deps.now(), Date.parse(wallet.linkedAt)),
    },
    active.pack,
  );
  return decision.eligible ? null : decision.reason;
}

const activeWallet = async (deps: VoterDeps, id: string | null, userId: string) => {
  const wallet = id === null ? null : await deps.wallets.getById(id);
  return wallet?.userId === userId && wallet.unlinkState === 'active' ? wallet : null;
};

function stateOf(row: RoomVoterRecord | null): VoterRegistration['state'] {
  if (row?.wanted) return row.member ? 'registered' : 'registering';
  return row?.member ? 'leaving' : 'none';
}

/** Where a member stands on the room's list. */
export async function voterRegistration(
  deps: VoterDeps,
  roomId: string,
  userId: string,
): Promise<VoterRegistration> {
  const row = await deps.voters.getByUser(roomId, userId);
  const wallet = await activeWallet(deps, row?.walletAccountId ?? null, userId);
  return {
    state: stateOf(row),
    ineligible_reason: await voterObjection(deps, roomId, userId, wallet),
  };
}

/** Ask to be a voter with one wallet.  The sweep writes the role. */
export async function registerVoter(
  deps: VoterDeps,
  input: { roomId: string; userId: string; walletAccountId: string; actor: string },
): Promise<TreasuryGovernanceError | { ok: true }> {
  const { roomId, userId } = input;
  if ((await deps.treasuries.getByRoom(roomId)) === null) {
    return tgErr(409, 'no_treasury', 'The room is not open on the ledger yet.');
  }
  const wallet = await activeWallet(deps, input.walletAccountId, userId);
  const address = hashFinancialWalletAddress(deps.masterSecret, input.actor.toLowerCase());
  if (wallet === null || wallet.addressHashHex !== address) {
    return tgErr(403, 'wallet_not_active', 'The selected wallet is not active.');
  }
  const objection = await voterObjection(deps, roomId, userId, wallet);
  if (objection !== null) return tgErr(403, 'voter_ineligible', objection);
  const account = await deps.gateway()?.getAccountByAddress(input.actor);
  if (account === undefined || account.kind === 'unavailable') {
    return tgErr(503, 'gateway_unavailable', 'The Knomosis ledger is not available.');
  }
  // An account can have replaced its key: this wallet could then not vote.
  if (
    account.kind === 'missing' ||
    account.value.signerAddress?.toLowerCase() !== input.actor.toLowerCase()
  ) {
    return tgErr(409, 'ledger_account_missing', 'This wallet has no account on the ledger yet.');
  }
  const { actorId } = account.value;
  const current = await deps.voters.getByUser(roomId, userId);
  const switching = current !== null && current.actorId !== actorId;
  const row = switching
    ? null
    : await deps.voters.request({
        voterId: deps.uuid(),
        roomId,
        userId,
        walletAccountId: wallet.walletAccountId,
        actorId,
        wanted: true,
        member: false,
        updatedAt: new Date(deps.now()).toISOString(),
      });
  return row === null
    ? tgErr(409, 'voter_exists', 'One member votes with one wallet; leave with the other first.')
    : { ok: true };
}

/** Ask to be taken off the list. */
export async function withdrawVoter(
  deps: VoterDeps,
  input: { roomId: string; userId: string },
): Promise<void> {
  await deps.voters.withdraw(input.roomId, input.userId, new Date(deps.now()).toISOString());
}

/** Have the registrar write every role that is not what it should be, the
 *  removals first.  One row's failure does not hold up the others. */
export async function syncVoters(deps: VoterDeps, onError: (error: unknown) => void) {
  const rows = await deps.voters.listAll();
  const due: { row: RoomVoterRecord; member: boolean }[] = [];
  for (const row of rows) {
    try {
      const member = await admitted(deps, row);
      if (member !== row.member) due.push({ row, member });
      else if (!row.wanted) await deps.voters.deleteSettled(row.voterId);
    } catch (error) {
      onError(error);
    }
  }
  due.sort((a, b) => Number(a.member) - Number(b.member));
  for (const { row, member } of due) {
    try {
      await writeRole(deps, row, member);
    } catch (error) {
      onError(error);
    }
  }
}

async function admitted(deps: VoterDeps, row: RoomVoterRecord): Promise<boolean> {
  if (!row.wanted || row.userId === null) return false;
  const denial = await deps.governanceEligibility(row.userId);
  // Not knowing is no reason to write: a role that is taken away and given back
  // has lost its vote on everything that was open.
  if (denial?.code === 'eligibility_unavailable') throw new Error(denial.message);
  if (denial !== null) return false;
  const wallet = await activeWallet(deps, row.walletAccountId, row.userId);
  return wallet !== null && (await roomObjection(deps, row.roomId, row.userId, wallet)) === null;
}

async function writeRole(deps: VoterDeps, row: RoomVoterRecord, member: boolean): Promise<void> {
  const treasury = await deps.treasuries.getByRoom(row.roomId);
  if (treasury === null) return;
  const result = await deps.registrar.setRole({
    room: treasury.ledgerRoom,
    actor: row.actorId,
    member,
  });
  if (result === 'accepted') {
    const now = new Date(deps.now()).toISOString();
    await deps.voters.setMember(row.roomId, row.actorId, member, now);
  } else if (result === 'declined') {
    // The ledger already has it that way and its event is on the way, the
    // registrar is out of budget, or the members have replaced it.
    deps.alert('wsm.voter_role.declined', { room_id: row.roomId, member });
  }
}
