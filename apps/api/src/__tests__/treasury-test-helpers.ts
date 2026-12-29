// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A room with real money for the tests: the WS-M container wired like the boot,
// over the in-memory ledger.  `act` takes a member's action the whole way, as
// their browser and the ingest worker would: the server drafts the message, the
// ledger takes the action, and its event comes back.

import { randomUUID } from 'node:crypto';
import type { LawPack } from '@licio/governance';
import {
  type GovernanceMode,
  type JurorEventKind,
  LEDGER_SIDES,
  type LedgerSide,
  type LedgerUnsignedAction,
  type LedgerVoteChoice,
  ledgerActionFor,
  ledgerTreasuryAccount,
  type ProductionProposalCreate,
  type RoomActionType,
} from '@licio/shared';
import { expect } from 'vitest';
import { createInMemoryGovernanceStores, type GovernanceStores } from '../governance/stores.js';
import { hashFinancialWalletAddress } from '../identity/siwe.js';
import { ledgerBinding } from '../knomosis/pin.js';
import type { RoomActionDraft } from '../knomosis/ports.js';
import type { FinancialWalletStore, GovernanceProposalRecord } from '../knomosis/stores.js';
import { createCharterVersion } from '../treasury/charter.js';
import { answerPractice, startEntry } from '../treasury/jury-duty.js';
import type { JuryDutyStore, PracticeCaseRecord } from '../treasury/jury-duty-stores.js';
import { adoptLawPack, registerLawPack } from '../treasury/law-packs.js';
import { syncPracticeCases } from '../treasury/practice-cases.js';
import { type ProposalStanding, proposalStanding } from '../treasury/proposal-standing.js';
import { createProductionProposal } from '../treasury/proposals.js';
import { loadRegistrar, type Registrar } from '../treasury/registrar.js';
import {
  buildRoomLedgerPort,
  buildRoomTreasuryPort,
  createInMemoryTreasuryServices,
  setTreasuryServices,
  type TreasuryServices,
} from '../treasury/services.js';
import {
  DEAL_FILE_VERSIONS,
  type DealFileStore,
  type JurorStore,
  type RoomVoterStore,
  type TreasuryRecord,
} from '../treasury/stores.js';
import { createTreasury } from '../treasury/treasury.js';
import { type MembershipFactsPort, registerVoter, syncVoters } from '../treasury/voters.js';
import {
  freshKnomosisServices,
  type KnomosisFixture,
  LOCAL_DEPLOYMENT,
  USDC,
} from './knomosis-test-helpers.js';

export const ROOM = '77777777-7777-4777-8777-777777777777';

/** Somebody with one linked wallet. */
export interface Person {
  readonly userId: string;
  readonly address: string;
  readonly walletAccountId: string;
}
export const person = (n: number): Person => ({
  userId: `${n}`.repeat(8).concat('-0000-4000-8000-000000000000'),
  address: `0x${`${n}${n}`.repeat(20)}`,
  walletAccountId: `${n}`.repeat(8).concat('-1111-4111-8111-111111111111'),
});
export const STEWARD = person(1);
export const PROPOSER = person(2);
export const VOTER = person(3);
export const PAYEE = person(4);
export const STRANGER = person(5);

const SECTION =
  'This section is written in plain language. It explains the rule simply. Everyone can read it.';
export const SECTIONS = {
  purpose: SECTION,
  decision_making: SECTION,
  fund_management: SECTION,
  member_rights: SECTION,
  dispute_resolution: SECTION,
  amendment_process: SECTION,
  safety_override_acknowledgment: SECTION,
  appeals_path: SECTION,
};

export const DAY = 86_400_000;

/** A pack that may govern real money: grants up to 5000, 10000 a day. */
export const lawPackDocument = (overrides: Partial<LawPack> = {}): Record<string, unknown> => ({
  lawPackId: 'placeholder',
  version: '1.0.0',
  allowedProposalTypes: ['capped_grant', 'charter_update', 'law_pack_upgrade', 'steward_rotation'],
  permittedCapabilities: ['treasury.grant'],
  treasury: {
    caps: [
      { category: 'grant', perActionMax: '5000', perWindowMax: '10000', windowSeconds: 86_400 },
    ],
    minIntervalSeconds: 0,
    timelockSeconds: 0,
    materialThreshold: '1000000',
    requireCoiFor: ['grant'],
    investment: null,
  },
  election: {
    weightModel: 'one_civic_account_one_vote',
    perAccountCap: 1,
    minQuorum: 1,
    minTurnout: 0,
    termSeconds: 31_536_000,
  },
  humanSummary: 'Grants with a conflict-of-interest review.',
  weightModel: 'one_civic_account_one_vote',
  ...rulesFor(['capped_grant', 'charter_update', 'law_pack_upgrade', 'steward_rotation']),
  eligibility: {
    minMembershipDays: 0,
    minContributions: 0,
    requireVerifiedIdentity: false,
    newWalletCoolingOffDays: 7,
  },
  coiRequirements: {
    disclosureTriggers: ['financial relationship'],
    independentReviewFor: ['capped_grant'],
  },
  appealRules: { whoCanAppeal: ['any_member'], timelineSeconds: 604_800, process: 'Floor.' },
  forkExitRules: { conditions: 'Vote.', process: 'Fork.', fundHandling: 'Return.' },
  emergencyConstraints: { freezeTriggers: ['divergence'], escalation: 'Security.' },
  actionBudgetRules: {
    costs: { proposal_submission: 5 },
    refill: { periodSeconds: 86_400, units: 5, max: 50 },
  },
  testFixtureCorpusRef: 'corpus-1',
  ...overrides,
});

export function rulesFor(types: readonly string[]) {
  const all = <T>(rule: T) => Object.fromEntries(types.map((type) => [type, rule]));
  return {
    quorumRules: all({ basis: 'eligible_voters' as const, minFraction: 0.2 }),
    thresholdRules: all({ minAffirmativeFraction: 0.5 }),
    timelockRules: all({ seconds: 3_600 }),
  };
}

/** The scenarios that prove a pack, as adoption with real money asks. */
export function corpusFor(document: Record<string, unknown>): Record<string, unknown> {
  const types = document['allowedProposalTypes'] as string[];
  const { caps } = document['treasury'] as { caps: { category: string }[] };
  return {
    fixtures: [
      ...types.map((proposalType) => ({
        kind: 'proposal_tally',
        label: `${proposalType} passes`,
        proposalType,
        voters: 10,
        approve: 10,
        reject: 0,
        abstain: 0,
        deadlinePassed: true,
        expect: 'passed',
      })),
      ...caps.map(({ category }) => ({
        kind: 'treasury_action',
        label: `${category} within its caps`,
        action: {
          category,
          amount: '1',
          asset: 'USDC',
          coiDeclared: true,
          proposedAt: '2026-07-01T00:00:00.000Z',
          targetAllocation: null,
        },
        history: [],
        now: '2026-07-02T00:00:00.000Z',
        expect: 'accepted',
      })),
      {
        kind: 'eligibility',
        label: 'a new wallet waits',
        facts: {
          membershipDays: 60,
          contributionCount: 10,
          verifiedIdentity: true,
          walletAgeDays: 0,
        },
        expect: 'wallet_cooling_off',
      },
    ],
  };
}

export interface RoomFixture extends KnomosisFixture {
  treasury: TreasuryServices;
  governanceStores: GovernanceStores;
  mode: { value: GovernanceMode };
  members: Set<string>;
  stewards: Set<string>;
  /** Moves the ledger's turns and the clock together. */
  pass: (ms: number) => Promise<void>;
  /** Signs for an address, where the ledger looks at signatures. */
  sign: (address: string, action: LedgerUnsignedAction) => Promise<Uint8Array>;
}

/** A ledger that is not in memory, in place of ours. */
export interface LiveRoom extends Pick<RoomFixture, 'gateway' | 'sign'> {
  registrar: Registrar;
  /** Returns how much time passed, which can be more than was asked for. */
  pass: (ms: number) => Promise<number>;
}

/** The container over an in-memory ledger; nothing is in the room yet. */
export async function freshRoomServices(
  options: { mode?: GovernanceMode; membership?: MembershipFactsPort; live?: LiveRoom } = {},
): Promise<RoomFixture> {
  let clock = Date.now();
  const now = (): number => {
    clock += 1;
    return clock;
  };
  const mode: { value: GovernanceMode } = { value: options.mode ?? 'testnet' };
  const members = new Set([STEWARD, PROPOSER, VOTER].map((p) => p.userId));
  const stewards = new Set([STEWARD.userId]);
  const fixture = await freshKnomosisServices({ now });
  const { knomosis } = fixture;
  const { live } = options;
  if (live !== undefined) {
    fixture.gateway = live.gateway;
    knomosis.gateway = () => live.gateway;
  }
  knomosis.rooms = {
    roomGovernance: async () => ({ mode: mode.value, name: 'Governed Room' }),
    isMember: async (_room, userId) => members.has(userId),
    isSteward: async (_room, userId) => stewards.has(userId),
    contentVisibleToUser: async () => true,
  };
  knomosis.roomMode = {
    currentMode: async () => mode.value,
    setMode: async (_room, next) => {
      mode.value = next;
      return true;
    },
    setModeIf: async (_room, expected, next) => {
      if (mode.value !== expected) return false;
      mode.value = next;
      return true;
    },
  };
  const governanceStores = createInMemoryGovernanceStores();
  const treasury = createInMemoryTreasuryServices({
    knomosis,
    governanceStores,
    membership: options.membership ?? {
      memberFacts: async () => ({
        membershipDays: 60,
        contributionCount: 10,
        verifiedIdentity: true,
      }),
    },
    registrar: live?.registrar ?? loadRegistrar({ NODE_ENV: 'test' }, knomosis.gateway),
  });
  treasury.governanceEligibility = async () => null;
  knomosis.roomTreasuries = buildRoomTreasuryPort(treasury);
  knomosis.roomLedger = buildRoomLedgerPort(treasury);
  setTreasuryServices(treasury);
  return Object.assign(fixture, {
    treasury,
    governanceStores,
    mode,
    members,
    stewards,
    sign: live?.sign ?? (async () => new Uint8Array(65)),
    pass: async (ms: number) => {
      if (live !== undefined) {
        clock += await live.pass(ms);
        return;
      }
      clock += ms;
      fixture.gateway.rooms.skip(BigInt(Math.ceil(ms / 360_000)));
    },
  });
}

/** The ledger account a person's wallet signs for. */
export async function accountOf(room: RoomFixture, who: Person): Promise<string> {
  const read = await room.gateway.getAccountByAddress(who.address);
  if (read.kind !== 'ok') throw new Error('the test ledger is away');
  return read.value.actorId;
}

/** Link a person's wallet, long enough ago to vote with unless told otherwise. */
export async function linkWallet(
  deps: { wallets: FinancialWalletStore; masterSecret: string; now: () => number },
  who: Person,
  ageDays = 30,
): Promise<void> {
  await deps.wallets.insert({
    walletAccountId: who.walletAccountId,
    userId: who.userId,
    addressHashHex: hashFinancialWalletAddress(deps.masterSecret, who.address),
    addressTruncated: `${who.address.slice(0, 6)}…${who.address.slice(-4)}`,
    chainId: LOCAL_DEPLOYMENT.chain_id,
    walletType: 'eoa',
    unlinkState: 'active',
    riskState: 'normal',
    label: null,
    linkedAt: new Date(deps.now() - ageDays * DAY).toISOString(),
    lastUsedAt: null,
    unlinkRequestedAt: null,
    unlinkFinalizeAfter: null,
    unlinkedAt: null,
  });
}

export function draft(
  room: RoomFixture,
  who: Person,
  actionType: RoomActionType,
  of: {
    proposalId?: string;
    choice?: LedgerVoteChoice | LedgerSide;
    payeeShare?: string;
    exitAddress?: string;
  } = {},
): Promise<RoomActionDraft> {
  return room.knomosis.roomLedger.draft({
    actionType,
    roomId: ROOM,
    userId: who.userId,
    deploymentId: LOCAL_DEPLOYMENT.deployment_id,
    actor: who.address,
    proposalId: of.proposalId ?? null,
    choice: of.choice ?? null,
    payeeShare: of.payeeShare ?? null,
    exitAddress: of.exitAddress ?? null,
  });
}

/** Give Licio every event the ledger has logged since `since`. */
export async function deliver(room: RoomFixture, since: string | null = null): Promise<void> {
  const page = await room.gateway.getEvents(since, 1_000);
  if (page.kind !== 'events') throw new Error(`no events: ${page.kind}`);
  for (const event of page.events) {
    await room.knomosis.roomLedger.onEvent(LOCAL_DEPLOYMENT.deployment_id, event);
  }
}

/** Have the ledger take an action, and give Licio its answer.  Throws when refused. */
export async function take(
  room: RoomFixture,
  actionType: RoomActionType,
  message: Record<string, string>,
): Promise<void> {
  const treasury = await room.treasury.treasuries.getByRoom(ROOM);
  const account = ledgerTreasuryAccount(treasury?.ledgerRoom ?? message['ledgerRoom'] ?? '');
  const binding = ledgerBinding(LOCAL_DEPLOYMENT, account);
  const unsigned = ledgerActionFor(actionType, message, binding);
  const signature = await room.sign(message['actor'] ?? '', unsigned);
  const verdict = await room.gateway.submitAction({
    signedAction: { ...unsigned, signature },
    idempotencyKey: crypto.randomUUID(),
  });
  if (verdict.kind !== 'accepted') {
    throw new Error(`${actionType} by ${message['actor']}: ${JSON.stringify(verdict)}`);
  }
  await deliver(room);
}

/** Draft an action and have the ledger take it. */
export async function act(...args: Parameters<typeof draft>): Promise<Record<string, string>> {
  const [room, , actionType] = args;
  const drafted = await draft(...args);
  if (!drafted.ok) throw new Error(`${actionType}: ${drafted.code} ${drafted.message}`);
  await take(room, actionType, drafted.message);
  return drafted.message;
}

/** Publish a pack with its proof; the room does not follow it yet. */
export async function publishPack(
  room: RoomFixture,
  document: Record<string, unknown> = lawPackDocument(),
): Promise<string> {
  const registered = await registerLawPack(room.treasury, {
    roomId: ROOM,
    actorUserId: STEWARD.userId,
    document,
    fixtures: corpusFor(document),
  });
  if (!registered.ok) throw new Error(JSON.stringify(registered));
  return registered.record.lawPackId;
}

/** Open the room on the ledger as its steward does, and attach it. */
export async function openTreasury(room: RoomFixture): Promise<TreasuryRecord> {
  const { ledgerRoom } = await act(room, STEWARD, 'room_open', {
    exitAddress: `0x${'ee'.repeat(20)}`,
  });
  const created = await createTreasury(room.treasury, {
    roomId: ROOM,
    deploymentId: LOCAL_DEPLOYMENT.deployment_id,
    ledgerRoom: ledgerRoom ?? '',
    acceptedAssets: ['USDC'],
    depositLimits: {
      perUserPerPeriod: '1000000',
      perRoomPerPeriod: '10000000',
      perDepositMax: '500000',
      periodSeconds: 86_400,
    },
    actorUserId: STEWARD.userId,
  });
  if (!created.ok) throw new Error(JSON.stringify(created));
  return created.treasury;
}

/** A treasury row for ledger room 7, for tests that need no vote. */
export async function attachedTreasury(
  deps: Pick<TreasuryServices, 'treasuries'>,
  overrides: Partial<TreasuryRecord> = {},
): Promise<TreasuryRecord> {
  const record = await deps.treasuries.insert({
    treasuryId: crypto.randomUUID(),
    roomId: ROOM,
    deploymentId: LOCAL_DEPLOYMENT.deployment_id,
    ledgerRoom: '7',
    acceptedAssets: ['USDC'],
    balanceSnapshot: null,
    balancesReconciledAt: null,
    depositLimits: {
      perUserPerPeriod: '1000',
      perRoomPerPeriod: '5000',
      perDepositMax: '100',
      periodSeconds: 86_400,
    },
    freezeState: 'active',
    freezeReason: null,
    freezeCascade: false,
    pauseFlags: { deposits: false, proposals: false, executions: false },
    reconciliationState: 'synced',
    createdAt: new Date().toISOString(),
    ...overrides,
  });
  if (record === null) throw new Error('the room has a treasury already');
  return record;
}

/** Put these people on the room's list of voters. */
export async function registerVoters(room: RoomFixture, ...people: Person[]): Promise<void> {
  for (const { userId, walletAccountId, address } of people) {
    const asked = await registerVoter(room.treasury, {
      roomId: ROOM,
      userId,
      walletAccountId,
      actor: address,
    });
    if (!asked.ok) throw new Error(JSON.stringify(asked));
  }
  await syncVoters(room.treasury, (error) => {
    throw error;
  });
  await room.pass(360_000);
}

type RoomOptions = Parameters<typeof freshRoomServices>[0] & { pack?: Partial<LawPack> };

/** A room with a charter, a pack and its people's wallets, not on the ledger yet. */
export async function readyRoom(options: RoomOptions = {}): Promise<RoomFixture> {
  const room = await freshRoomServices(options);
  for (const who of [STEWARD, PROPOSER, VOTER]) await linkWallet(room.treasury, who);
  const charter = await createCharterVersion(room.treasury, {
    roomId: ROOM,
    sections: SECTIONS,
    actorUserId: STEWARD.userId,
  });
  if ('code' in charter) throw new Error(JSON.stringify(charter));
  const adopted = await adoptLawPack(room.treasury, {
    roomId: ROOM,
    lawPackId: await publishPack(room, lawPackDocument(options.pack)),
    actorUserId: STEWARD.userId,
  });
  if ('code' in adopted) throw new Error(JSON.stringify(adopted));
  return room;
}

export type OpenedRoom = RoomFixture & { record: TreasuryRecord };

/** The same room open on the ledger with money in it, and the steward, the
 *  proposer and another member as its voters. */
export async function openedRoom(options: RoomOptions = {}): Promise<OpenedRoom> {
  const room = await readyRoom(options);
  const record = await openTreasury(room);
  await registerVoters(room, STEWARD, PROPOSER, VOTER);
  room.gateway.setBalance(ledgerTreasuryAccount(record.ledgerRoom), USDC, '100000');
  return Object.assign(room, { record });
}

/** What a pack says so that its room can pay ten such grants. */
export function packForGrantsOf(grant: bigint): Partial<LawPack> {
  const cap = `${grant * 10n}`;
  return {
    treasury: {
      caps: [{ category: 'grant', perActionMax: cap, perWindowMax: cap, windowSeconds: 86_400 }],
      minIntervalSeconds: 0,
      timelockSeconds: 0,
      materialThreshold: '100000000000',
      requireCoiFor: ['grant'],
      investment: null,
    },
  };
}

/** An open room that can pay ten such grants, each large enough to be held. */
export async function roomForGrantsOf(grant: bigint): Promise<OpenedRoom> {
  const room = await openedRoom({ pack: packForGrantsOf(grant) });
  room.gateway.setBalance(ledgerTreasuryAccount(room.record.ledgerRoom), USDC, `${grant * 10n}`);
  return room;
}

export const grantDraft = (
  overrides: Partial<ProductionProposalCreate> = {},
): ProductionProposalCreate => ({
  proposal_type: 'capped_grant',
  title: 'Fund the translation sprint',
  plain_language_summary: 'Pay a contributor to translate the charter.',
  category: 'grant',
  requested_amount: '4000',
  asset: 'USDC',
  recipient_ref: PAYEE.address,
  conflict_disclosures: 'None: no relationship with the recipient.',
  risk_assessment: 'Low: capped, and paid once.',
  requested_action: { kind: 'grant' },
  expected_deliverable: 'A published translation.',
  idempotency_key: crypto.randomUUID(),
  ...overrides,
});

/** The fields of a proposal that spends nothing. */
export const NO_SPEND = {
  category: null,
  requested_amount: null,
  asset: null,
  recipient_ref: null,
  conflict_disclosures: null,
} as const;

/** Propose as the ordinary member, whose own disclosure would cost them their
 *  ballot, so tests that need votes have the others cast them. */
export async function propose(
  room: RoomFixture,
  overrides: Partial<ProductionProposalCreate> = {},
  who: Person = PROPOSER,
): Promise<GovernanceProposalRecord> {
  const made = await createProductionProposal(room.treasury, {
    roomId: ROOM,
    userId: who.userId,
    create: grantDraft(overrides),
  });
  if (!made.ok) throw new Error(JSON.stringify(made));
  return made.proposal;
}

/** Let the discussion end. */
export const endDiscussion = (room: RoomFixture): Promise<void> =>
  room.pass(room.knomosis.config().wsmDeliberationSeconds * 1_000);

export async function standingOf(
  room: RoomFixture,
  { proposalId }: Pick<GovernanceProposalRecord, 'proposalId'>,
): Promise<ProposalStanding> {
  const row = await room.treasury.proposals.getById(proposalId);
  if (row === null) throw new Error('no such proposal');
  return proposalStanding(room.treasury, row);
}

const OPENING: Partial<Record<string, RoomActionType>> = {
  charter_update: 'charter_proposal',
  law_pack_upgrade: 'charter_proposal',
  steward_rotation: 'officers_proposal',
};

/** Propose, discuss, open the vote and carry it to where it can be enacted. */
export async function passedProposal(
  room: RoomFixture,
  overrides: Partial<ProductionProposalCreate> = {},
  who: Person = PROPOSER,
): Promise<GovernanceProposalRecord> {
  const proposal = await propose(room, overrides, who);
  const of = { proposalId: proposal.proposalId };
  await endDiscussion(room);
  const paying = proposal.ledgerEffect?.['kind'] === 'deal' ? 'deal_proposal' : 'payout_proposal';
  await act(room, STEWARD, OPENING[proposal.proposalType] ?? paying, of);
  for (const voter of [STEWARD, VOTER]) {
    await act(room, voter, 'proposal_vote', { ...of, choice: 'approve' });
  }
  const vote = (await standingOf(room, proposal)).vote;
  if (vote === null) throw new Error('no vote');
  await room.pass(Date.parse(vote.enactable_from) - room.knomosis.now());
  return proposal;
}

/** What both voter stores promise.  Two members, each with a wallet or none. */
export async function voterStoreContract(
  store: RoomVoterStore,
  of: { room: string; users: [string, string]; wallets: [string | null, string | null] },
): Promise<void> {
  const at = new Date().toISOString();
  const ask = (member: 0 | 1, actorId: string) =>
    store.request({
      voterId: randomUUID(),
      roomId: of.room,
      userId: of.users[member],
      walletAccountId: of.wallets[member],
      actorId,
      // The store sets both: a request is wanted, and the ledger has the last word.
      wanted: false,
      member: true,
      updatedAt: at,
    });
  const mine = () => store.getByUser(of.room, of.users[0]);
  const listed = async () => (await store.listAll()).filter((row) => row.roomId === of.room);

  const first = await ask(0, '18446744073709551615');
  expect(first).toMatchObject({ wanted: true, member: false, actorId: '18446744073709551615' });
  // Asking again is the same row; another wallet, or another member's account, is refused.
  expect((await ask(0, '18446744073709551615'))?.voterId).toBe(first?.voterId);
  expect(await ask(0, '2')).toBeNull();
  expect(await ask(1, '18446744073709551615')).toBeNull();
  expect(await store.getByUser(of.room, of.users[1])).toBeNull();

  await store.setMember(of.room, '18446744073709551615', true, at);
  await store.withdraw(of.room, of.users[0], at);
  expect(await mine()).toMatchObject({ wanted: false, member: true });
  // Still on the ledger's list, so the row stays and nobody else gets the account.
  await store.deleteSettled(first?.voterId ?? '');
  expect(await listed()).toHaveLength(1);
  expect(await ask(1, '18446744073709551615')).toBeNull();

  await store.setMember(of.room, '18446744073709551615', false, at);
  // Now the account is free.
  expect(await ask(1, '18446744073709551615')).toMatchObject({ userId: of.users[1] });
  // A row that is wanted stays; an erased member's goes once the ledger dropped it.
  await store.deleteSettled(first?.voterId ?? '');
  expect(await listed()).toHaveLength(1);
  expect(await store.withdrawUser(of.users[1])).toBe(1);
  expect(await listed()).toMatchObject([{ userId: null, walletAccountId: null, wanted: false }]);
  await store.deleteSettled(first?.voterId ?? '');
  expect(await listed()).toHaveLength(0);
}

/** What both stores of case files promise, for a held grant in the database. */
export async function dealFileStoreContract(
  store: DealFileStore,
  of: { proposalId: string; users: [string, string] },
): Promise<void> {
  const { proposalId } = of;
  let clock = Date.now();
  const save = (side: LedgerSide, body: string, author: 0 | 1 = 0) => {
    clock += 1_000;
    return store.save({
      proposalId,
      side,
      authorUserId: of.users[author],
      body,
      fileHash: hashOf(body),
      updatedAt: new Date(clock).toISOString(),
    });
  };
  const hashOf = (body: string) => `0x${body.padEnd(64, '0')}`;
  const list = async () =>
    (await store.list(proposalId)).sort((a, b) => a.side.localeCompare(b.side));

  expect(await save('payee', 'a')).toMatchObject({ body: 'a', filed: false, summary: null });
  // Only a file that is filed is shortened.
  await store.setSummary(proposalId, 'payee', 'short', '5');
  expect(await save('payee', 'b')).toMatchObject({ body: 'b', summary: null });
  // Writing an earlier text again makes it the newest.
  expect(await save('payee', 'a')).toMatchObject({ body: 'a', summary: null });
  expect(await save('payee', 'e')).toMatchObject({ body: 'e' });
  expect(await save('payer', 'c', 1)).toMatchObject({ body: 'c' });
  expect(await list()).toMatchObject([{ body: 'e' }, { body: 'c' }]);
  expect(await store.markFiled(proposalId, 'payee', hashOf('d'))).toBe(false);
  // The offer that was on its way named the text before the newest.
  expect(await store.markFiled(proposalId, 'payee', hashOf('b'))).toBe(true);
  expect(await store.markFiled(proposalId, 'payee', hashOf('b'))).toBe(true);
  expect(await store.markFiled(proposalId, 'payee', hashOf('e'))).toBe(false);
  // The offer fixes the text.
  expect(await save('payee', 'd')).toBeNull();
  expect(await save('payee', 'b')).toBeNull();
  await store.setSummary(proposalId, 'payee', 'short', '5');
  expect(await list()).toMatchObject([
    { side: 'payee', body: 'b', summary: 'short', filed: true },
    { side: 'payer', body: 'c', summary: null, filed: false },
  ]);
  // A side answers the other once, and only with a file that is filed.
  expect(await store.setReply(proposalId, 'payer', 'No.', of.users[1])).toBe(false);
  expect(await store.setReply(proposalId, 'payee', 'Yes.', of.users[1])).toBe(true);
  expect(await store.setReply(proposalId, 'payee', 'Or no.', of.users[0])).toBe(false);
  expect((await list())[0]).toMatchObject({ reply: 'Yes.', offer: '5', picked: null });
  // An appeal can change whose offer was picked.
  await store.setPicked(proposalId, 'payer');
  expect((await list())[0]).toMatchObject({ picked: false });
  await store.setPicked(proposalId, 'payee');
  expect(await list()).toMatchObject([{ picked: true }, { filed: false, picked: null }]);
  // The reply is another person's than the file, and stays when the file goes.
  const byOther = await store.listByAuthor(of.users[1]);
  expect(byOther.map((one) => one.side)).toContain('payee');
  expect(await store.listByAuthor(of.users[0])).toMatchObject([{ side: 'payee' }]);
  expect(await store.eraseAuthor(of.users[0])).toBe(1);
  expect(await store.listByAuthor(of.users[0])).toEqual([]);
  await store.setSummary(proposalId, 'payee', 'short', '5');
  expect((await list())[0]).toMatchObject({
    body: '',
    summary: null,
    reply: 'Yes.',
    authorUserId: null,
    picked: true,
  });

  await store.eraseAuthor(of.users[1]);
  expect((await list())[0]).toMatchObject({ reply: '', replyAuthorUserId: null });

  // The oldest versions go.
  for (let n = 0; n < DEAL_FILE_VERSIONS; n += 1) await save('payer', `f${n}`, 1);
  expect(await store.listByAuthor(of.users[1])).toHaveLength(DEAL_FILE_VERSIONS);
  expect(await store.markFiled(proposalId, 'payer', hashOf('c'))).toBe(false);
  expect(await store.markFiled(proposalId, 'payer', hashOf('f0'))).toBe(true);
}

/** What both stores of jurors promise. */
export async function jurorStoreContract(
  store: JurorStore,
  of: { users: [string, string] },
): Promise<void> {
  const deploymentId = randomUUID();
  const at = new Date().toISOString();
  const ask = (user: 0 | 1, actorId: string) =>
    store.request({
      jurorId: randomUUID(),
      deploymentId,
      userId: of.users[user],
      walletAccountId: null,
      actorId,
      wanted: true,
      place: null,
      toldOf: [],
      updatedAt: at,
    });
  const list = async () =>
    (await store.listAll(deploymentId)).sort((a, b) => a.actorId.localeCompare(b.actorId));

  const first = await ask(0, '7');
  expect(first).toMatchObject({ wanted: true, place: null, toldOf: [] });
  const id = first?.jurorId ?? '';
  // A place is claimed once, and only from what the sweep has read.
  expect(await store.claimPlace(id, null, '3', at)).toBe(true);
  expect(await store.claimPlace(id, null, '4', at)).toBe(false);
  expect(await store.claimPlace(id, '3', '3', at)).toBe(true);
  await store.setToldOf(id, ['one']);
  // Asking again keeps the place; another wallet, or somebody else's, is refused.
  expect(await ask(0, '7')).toMatchObject({ jurorId: id, place: '3', toldOf: ['one'] });
  expect(await ask(0, '8')).toBeNull();
  expect(await ask(1, '7')).toBeNull();
  await store.delete(id);
  expect(await list()).toHaveLength(1);

  // Who leaves can come back with another wallet; the first row stays to be ended.
  await store.withdraw(deploymentId, of.users[0], at);
  expect(await store.listByUser(deploymentId, of.users[0])).toMatchObject([{ wanted: false }]);
  expect(await store.claimPlace(id, '3', '3', at)).toBe(false);
  expect(await ask(0, '8')).toMatchObject({ place: null });
  expect(await store.listByUser(deploymentId, of.users[0])).toMatchObject([
    { actorId: '8', wanted: true },
    { actorId: '7', wanted: false },
  ]);
  expect(await list()).toMatchObject([
    { actorId: '7', wanted: false, place: '3' },
    { actorId: '8', wanted: true },
  ]);
  expect(await store.withdrawUser(of.users[0], at)).toBe(2);
  expect(await list()).toMatchObject([
    { userId: null, wanted: false },
    { userId: null, wanted: false },
  ]);
  // The account is free for its next owner.
  expect(await ask(1, '7')).toMatchObject({ jurorId: id, userId: of.users[1], place: '3' });
  await store.withdraw(deploymentId, of.users[1], at);
  for (const row of await list()) await store.delete(row.jurorId);
  expect(await list()).toEqual([]);
}

/** What both stores of the jurors' service promise. */
export async function juryDutyStoreContract(
  {
    duty,
    jurors,
    dealFiles,
  }: { duty: JuryDutyStore; jurors: JurorStore; dealFiles: DealFileStore },
  of: { proposalId: string; another: string; users: [string, string] },
): Promise<void> {
  const { proposalId } = of;
  const [first, second] = of.users;
  let clock = Date.now();
  const next = () => {
    clock += 1_000;
    return new Date(clock).toISOString();
  };
  const caseId = randomUUID();
  const written = randomUUID();
  const record: PracticeCaseRecord = {
    caseId,
    proposalId,
    title: 'A report',
    agreed: 'A report.',
    payerSays: 'No.',
    payeeSays: 'Yes.',
    asset: 'USDC',
    amount: '100',
    payerOffer: '10',
    payeeOffer: '90',
    ruled: 'payee',
    answer: null,
    withheld: false,
    createdAt: next(),
    settledAt: null,
  };
  for (const side of LEDGER_SIDES) {
    const fileHash = `0x${side}`;
    const authorUserId = side === 'payer' ? first : second;
    await dealFiles.save({
      proposalId,
      side,
      authorUserId,
      body: 'What I say.',
      fileHash,
      updatedAt: next(),
    });
    await dealFiles.markFiled(proposalId, side, fileHash);
  }
  expect(await duty.addCase(record)).toBe(true);
  expect(await duty.addCase(record)).toBe(false);
  // One case for a held grant.
  expect(await duty.addCase({ ...record, caseId: randomUUID() })).toBe(false);
  expect(await duty.addCase({ ...record, caseId: written, proposalId: null })).toBe(true);
  const read = async () => (await duty.listCases()).find((one) => one.caseId === caseId);
  expect(await read()).toEqual(record);

  const at = next();
  await duty.ask(first, [caseId], 7, at);
  // Nobody is asked the same case twice on one day; a written one can come up again.
  await duty.ask(first, [caseId, written], 7, next());
  await duty.ask(first, [written], 8, next());
  const open = { userId: first, caseId: written };
  expect(await duty.answer({ ...open, week: null }, 'payee', next())).toBe(false);
  expect(await duty.answer({ ...open, week: 8 }, 'payee', next())).toBe(true);
  // Before somebody joined: of requests that overlap one is taken, and a later one
  // opens the cases again.
  const entry = async () => (await duty.asked(first)).find((one) => one.week === null);
  const askedAt = next();
  const ask = (last: string | null, at: string) => duty.askEntry(first, [written], last, at);
  expect(await Promise.all([ask(null, askedAt), ask(null, askedAt)])).toEqual([true, false]);
  const asked = await entry();
  expect(await duty.answer({ ...open, week: null }, 'payer', next())).toBe(true);
  expect(await ask(null, next())).toBe(false);
  expect(await entry()).toMatchObject({ askedAt, choice: 'payer' });
  const again = next();
  expect(await ask(askedAt, again)).toBe(true);
  expect(await entry()).toEqual({ ...asked, askedAt: again });
  await duty.ask(second, [caseId], 7, at);
  expect(await duty.answer({ userId: second, caseId: written, week: 7 }, 'payer', next())).toBe(
    false,
  );
  expect(await duty.answer({ userId: second, caseId, week: 7 }, 'payer', next())).toBe(true);
  expect(await duty.answer({ userId: first, caseId, week: 7 }, 'payee', next())).toBe(true);
  expect(await duty.answer({ userId: first, caseId, week: 7 }, 'payer', next())).toBe(false);
  expect((await duty.answersTo(caseId)).map((one) => one.choice)).toEqual(['payer', 'payee']);
  expect(await duty.answersTo(written)).toHaveLength(1);
  expect((await duty.asked(first)).map((one) => one.week).sort()).toEqual([7, 7, 8, null]);
  expect(await duty.askedInWeek(7)).toHaveLength(3);
  expect(await duty.settleCase(caseId, 'unclear', at)).toBe(true);
  expect(await duty.settleCase(caseId, 'payee', at)).toBe(false);
  await duty.withholdCase(proposalId);
  expect(await read()).toMatchObject({ withheld: true, payerSays: '', answer: 'unclear' });

  // Reasons can change until the ledger has the vote, and stay with their choice.
  const key = { proposalId, onAppeal: false, userId: first };
  const say = (choice: LedgerSide, reasons: string) =>
    duty.saveOpinion({ ...key, choice, reasons, updatedAt: next() });
  await say('payer', 'One.');
  await say('payer', 'Two.');
  await say('payee', 'The other.');
  await duty.castOpinion({ ...key, choice: 'payer', updatedAt: next() });
  await say('payer', 'Three.');
  const said = await duty.opinionsBy(first);
  expect(said).toHaveLength(2);
  expect(said.filter((one) => one.cast)).toMatchObject([{ choice: 'payer', reasons: 'Two.' }]);
  // A vote that did not come through Licio counts too, without reasons.
  await duty.castOpinion({ ...key, userId: second, choice: 'payee', updatedAt: next() });
  expect((await duty.opinionsOn(proposalId)).filter((one) => one.cast)).toHaveLength(2);

  // The event that ends a place ends it in the same step.
  const deploymentId = randomUUID();
  const request = () =>
    jurors.request({
      jurorId: randomUUID(),
      deploymentId,
      userId: first,
      walletAccountId: null,
      actorId: '7',
      wanted: true,
      place: null,
      toldOf: [],
      updatedAt: at,
    });
  await request();
  const wanted = async () => (await jurors.listAll(deploymentId))[0]?.wanted;
  const event = (seq: number, kind: JurorEventKind, week: number | null = null) => ({
    userId: first,
    seq,
    kind,
    week,
    note: null,
    byUserId: null,
    at: next(),
  });
  expect(await duty.record([event(1, 'passed'), event(2, 'missed', 7)])).toBe(true);
  expect(await wanted()).toBe(true);
  expect(await duty.record([event(3, 'missed', 8), event(2, 'absent')])).toBe(false);
  expect(await duty.eventsOf(first)).toHaveLength(2);
  expect(await wanted()).toBe(true);
  expect(await duty.record([event(3, 'missed', 8), event(4, 'points')])).toBe(true);
  expect(await wanted()).toBe(false);
  // A request that was on its way does not undo it.
  expect(await request()).toBeNull();
  expect(await wanted()).toBe(false);
  expect((await duty.eventsOf(first)).map((one) => one.kind)).toEqual([
    'passed',
    'missed',
    'missed',
    'points',
  ]);
  expect((await duty.eventsOfWeek(8)).filter((one) => one.userId === first)).toHaveLength(1);
  const mine = (all: { userId: string }[]) => all.filter((one) => one.userId === first).length;
  expect(mine(await duty.eventsBetween(at, next()))).toBe(4);
  expect(mine(await duty.eventsBetween(next(), next()))).toBe(0);
  expect(mine(await duty.waiting('review'))).toBe(0);
  expect(await duty.record([event(5, 'review')])).toBe(true);
  expect(mine(await duty.waiting('review'))).toBe(1);
  expect(await duty.record([event(6, 'upheld')])).toBe(true);
  expect(mine(await duty.waiting('review'))).toBe(0);
  expect(await request()).toBeNull();
  expect(await duty.record([event(7, 'cleared')])).toBe(true);
  // A request and the end of a place at once: whichever is first, the place ends.
  await Promise.all([request(), duty.record([event(8, 'bribery')])]);
  expect(await wanted()).toBe(false);
  expect(await duty.record([event(9, 'cleared')])).toBe(true);
  expect(await request()).toMatchObject({ wanted: true });

  // Nothing is made of a file that is erased, however the two meet.
  const { another } = of;
  for (const side of LEDGER_SIDES) {
    const body = 'What I say.';
    const file = { proposalId: another, side, authorUserId: first, body, fileHash: '0x1' };
    await dealFiles.save({ ...file, updatedAt: next() });
    await dealFiles.markFiled(another, side, '0x1');
  }
  const late = { ...record, caseId: randomUUID(), proposalId: another };
  const erase = async () => {
    await dealFiles.eraseAuthor(first);
    await duty.withholdCase(another);
  };
  await Promise.all([erase(), duty.addCase(late)]);
  const made = (await duty.listCases()).find((one) => one.caseId === late.caseId);
  expect(made).toMatchObject({ withheld: true, title: '', payerSays: '' });

  await duty.addDraws(proposalId, []);
  await duty.addDraws(proposalId, [first]);
  await duty.addDraws(proposalId, [first, second]);
  expect(await duty.drawsOf(first)).toEqual([proposalId]);
  await duty.eraseUser(first);
  expect(await duty.drawsOf(first)).toEqual([]);
  expect(await duty.drawsOf(second)).toEqual([proposalId]);
  expect(await duty.asked(first)).toEqual([]);
  expect(await duty.opinionsBy(first)).toEqual([]);
  expect(await duty.eventsOf(first)).toEqual([]);
  expect(await duty.answersTo(caseId)).toHaveLength(1);
}

/** Answer the three practice cases that come before joining, rightly. */
export async function passEntry({ treasury }: RoomFixture, userId: string): Promise<void> {
  await syncPracticeCases(treasury);
  expect(await startEntry(treasury, userId)).toEqual({ ok: true });
  const cases = await treasury.duty.listCases();
  for (const { caseId } of await treasury.duty.asked(userId)) {
    const choice = cases.find((one) => one.caseId === caseId)?.answer as LedgerSide;
    expect(await answerPractice(treasury, { userId, caseId, choice })).toEqual({ ok: true });
  }
}
