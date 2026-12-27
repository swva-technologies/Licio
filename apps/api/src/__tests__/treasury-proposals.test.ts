// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The proposals of a room with real money, on Licio's side: what one must pass
// before the room discusses it, and the challenges after its vote.

import { ledgerTreasuryAccount, type ProductionProposalCreate } from '@licio/shared';
import { describe, expect, it } from 'vitest';
import type { GatewayRead } from '../knomosis/gateway.js';
import { proposalBudget } from '../treasury/budgets.js';
import { setGovernanceFreeze } from '../treasury/profile.js';
import { isConflicted, productionProposalView } from '../treasury/proposal-standing.js';
import {
  createProductionProposal,
  deterministicProposalId,
  fileChallenge,
  resolveChallenge,
} from '../treasury/proposals.js';
import {
  accountOf,
  act,
  DAY,
  draft,
  endDiscussion,
  freshRoomServices,
  grantDraft,
  linkWallet,
  NO_SPEND,
  openedRoom,
  PAYEE,
  type Person,
  PROPOSER,
  passedProposal,
  propose,
  publishPack,
  ROOM,
  type RoomFixture,
  STEWARD,
  STRANGER,
  standingOf,
  VOTER,
} from './treasury-test-helpers.js';

const create = (
  room: RoomFixture,
  overrides: Partial<ProductionProposalCreate> = {},
  who: Person = PROPOSER,
) =>
  createProductionProposal(room.treasury, {
    roomId: ROOM,
    userId: who.userId,
    create: grantDraft(overrides),
  });

const freeze = (room: RoomFixture) =>
  setGovernanceFreeze(room.treasury, {
    roomId: ROOM,
    action: 'freeze',
    scope: 'room',
    source: 'steward',
    reason: 'Under review.',
    actorUserId: STEWARD.userId,
    isPlatformStaff: false,
  });

describe('proposing (WS-M.4.1)', () => {
  it('publishes with the pack and the effect the ledger will be asked for', async () => {
    const room = await openedRoom();
    const proposal = await propose(room);
    const payee = await room.gateway.getAccountByAddress(PAYEE.address);
    expect(proposal).toMatchObject({
      votingState: 'deliberation',
      ledgerEffect: {
        kind: 'payout',
        resource: '2',
        recipient: payee.kind === 'ok' ? payee.value.actorId : '',
        amount: '4000',
      },
    });
    const profile = await room.treasury.profiles.get(ROOM);
    expect(proposal.lawPackVersionId).toBe(profile?.lawPackId);
    expect((await standingOf(room, proposal)).state).toBe('deliberating');
    const chain = await room.treasury.governanceAudit.listChainedByRoom(ROOM);
    expect(chain.at(-1)?.actionType).toBe('proposal_published');
  });

  it('is open to members, and some types to the steward alone', async () => {
    const room = await openedRoom();
    expect(await create(room, {}, STRANGER)).toMatchObject({ status: 403, code: 'not_member' });
    expect(
      await create(room, {
        ...NO_SPEND,
        proposal_type: 'law_pack_upgrade',
        requested_action: { kind: 'law_pack_upgrade', law_pack_id: crypto.randomUUID() },
      }),
    ).toMatchObject({ status: 403, code: 'steward_required' });
  });

  it('gives a repeated request the same proposal, even once the room is frozen', async () => {
    const room = await openedRoom();
    const key = crypto.randomUUID();
    const first = await propose(room, { idempotency_key: key });
    await freeze(room);
    expect((await propose(room, { idempotency_key: key })).proposalId).toBe(first.proposalId);
    expect(await create(room)).toMatchObject({ status: 403, code: 'governance_frozen' });
  });

  it('needs a room with real money, a ledger room and a law pack', async () => {
    const room = await freshRoomServices();
    expect(await create(room)).toMatchObject({ code: 'no_treasury' });
    room.mode.value = 'simulated';
    expect(await create(room)).toMatchObject({ code: 'mode_invalid' });
    const opened = await openedRoom();
    const profile = await opened.treasury.profiles.get(ROOM);
    if (profile === null) throw new Error('no profile');
    await opened.treasury.profiles.upsert({ ...profile, lawPackId: null });
    expect(await create(opened)).toMatchObject({ code: 'no_law_pack' });
  });

  it.each<[string, Partial<ProductionProposalCreate>, string]>([
    ['a type the pack does not allow', { proposal_type: 'bounty' }, 'type_not_allowed'],
    ['a payout without an amount', { requested_amount: null }, 'draft_incomplete'],
    ['a payout without a disclosure', { conflict_disclosures: null }, 'coi_required'],
    ['another category than its type spends', { category: 'bounty' }, 'category_mismatch'],
    [
      'spend fields on a charter change',
      { proposal_type: 'charter_update', category: null },
      'draft_invalid',
    ],
    [
      'a target governance may not touch',
      { requested_action: { kind: 'unban_user' } },
      'prohibited_target',
    ],
    ['an action nobody knows', { requested_action: {} }, 'unclassifiable_action'],
    [
      'a charter that is not whole',
      {
        ...NO_SPEND,
        proposal_type: 'charter_update',
        requested_action: { kind: 'charter_update', sections: { purpose: 'too short' } },
      },
      'charter_sections_invalid',
    ],
    ['an amount above the cap', { requested_amount: '5001' }, 'per_action_cap_exceeded'],
    ['an asset the ledger does not carry', { asset: 'DOGE' }, 'asset_unsupported'],
  ])('refuses %s', async (_what, overrides, code) => {
    const room = await openedRoom();
    expect(await create(room, overrides)).toMatchObject({ ok: false, code });
  });

  it('takes a new law pack only when it could govern the room', async () => {
    const room = await openedRoom();
    const upgrade = (id: string) =>
      create(
        room,
        {
          ...NO_SPEND,
          proposal_type: 'law_pack_upgrade',
          requested_action: { kind: 'law_pack_upgrade', law_pack_id: id },
        },
        STEWARD,
      );
    expect(await upgrade(crypto.randomUUID())).toMatchObject({ code: 'law_pack_target_invalid' });
    const profile = await room.treasury.profiles.get(ROOM);
    const current = await room.treasury.lawPacks.get(profile?.lawPackId ?? '');
    if (current === null) throw new Error('no pack');
    const unproven = { ...current, lawPackId: crypto.randomUUID(), fixtures: null };
    await room.treasury.lawPacks.insert(unproven);
    expect(await upgrade(unproven.lawPackId)).toMatchObject({ ok: false, status: 409 });
  });

  it('names a wallet of the proposer’s own as the new steward', async () => {
    const room = await openedRoom();
    const rotate = (steward: string) =>
      create(
        room,
        {
          ...NO_SPEND,
          proposal_type: 'steward_rotation',
          requested_action: { kind: 'steward_rotation', steward },
        },
        STEWARD,
      );
    expect(await rotate(VOTER.address)).toMatchObject({ code: 'wallet_not_active' });
    expect(await rotate(STEWARD.address)).toMatchObject({
      ok: true,
      proposal: { ledgerEffect: { kind: 'officers' } },
    });
  });

  it('pays only an address the ledger has an account for', async () => {
    const room = await openedRoom();
    room.gateway.createOnLookup = false;
    expect(await create(room)).toMatchObject({ code: 'ledger_account_missing' });
  });

  it('waits for the ledger when it is away', async () => {
    const room = await openedRoom();
    room.gateway.offline = true;
    expect(await create(room)).toMatchObject({ status: 503, code: 'gateway_unavailable' });
  });

  it('screens the recipient', async () => {
    const room = await openedRoom();
    const answer = { value: 'blocked' as 'blocked' | 'unavailable' };
    room.treasury.compliance = {
      ...room.treasury.compliance,
      screenAddress: async () => answer.value,
    };
    expect(await create(room)).toMatchObject({ status: 422, code: 'sanctions_blocked' });
    // The local ledger holds no real funds, so there an unanswered screen passes.
    answer.value = 'unavailable';
    expect(await create(room)).toMatchObject({ ok: true });
  });

  it('charges the action budget for what it accepts, and for nothing else', async () => {
    const room = await openedRoom({
      pack: {
        actionBudgetRules: {
          costs: { proposal_submission: 5 },
          refill: { periodSeconds: 86_400, units: 5, max: 10 },
        },
      },
    });
    const budget = () =>
      proposalBudget(room.treasury, {
        roomId: ROOM,
        userId: PROPOSER.userId,
        rules: {
          costs: { proposal_submission: 5 },
          refill: { periodSeconds: 86_400, units: 5, max: 10 },
        },
      });
    expect(await create(room, { requested_amount: '5001' })).toMatchObject({ ok: false });
    expect(await budget()).toEqual({ cost: 5, available_units: 10 });
    const winner = await propose(room);
    // Two requests with one key can both pass the lookup; the loser is given the
    // winner's proposal and pays nothing.
    const { proposals } = room.treasury;
    const { getById, insert } = proposals;
    let looked = false;
    proposals.getById = async (id) => {
      if (looked) return getById.call(proposals, winner.proposalId);
      looked = true;
      void id;
      return null;
    };
    proposals.insert = async () => {
      throw Object.assign(new Error('duplicate key'), { cause: { code: '23505' } });
    };
    expect(await create(room)).toMatchObject({ ok: true, proposal: winner });
    Object.assign(proposals, { getById, insert });
    // Nor does anybody pay for one whose audit entry is lost.
    const { governanceAudit } = room.knomosis;
    const append = governanceAudit.appendChained;
    governanceAudit.appendChained = async () => {
      throw new Error('lost');
    };
    await expect(create(room)).rejects.toThrow('lost');
    governanceAudit.appendChained = append;
    expect(await budget()).toEqual({ cost: 5, available_units: 5 });
    expect(await create(room)).toMatchObject({ ok: true });
    expect(await create(room)).toMatchObject({ code: 'insufficient_budget' });
    expect(await budget()).toEqual({ cost: 5, available_units: 0 });
  });

  it('has an identifier that follows from who asked for it', () => {
    const id = deterministicProposalId(ROOM, PROPOSER.userId, 'key');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(deterministicProposalId(ROOM, PROPOSER.userId, 'key')).toBe(id);
    expect(deterministicProposalId(ROOM, VOTER.userId, 'key')).not.toBe(id);
  });
});

describe('what a room may pay out', () => {
  it('counts the payouts being voted on against the cap and the balance', async () => {
    const room = await openedRoom();
    const [first, second, third] = [
      await propose(room),
      await propose(room),
      await propose(room, { requested_amount: '3000' }),
    ];
    await endDiscussion(room);
    // Until a vote is opened a proposal promises nothing.
    for (const { proposalId } of [first, second]) {
      await act(room, STEWARD, 'payout_proposal', { proposalId });
    }
    expect(
      await draft(room, STEWARD, 'payout_proposal', { proposalId: third.proposalId }),
    ).toMatchObject({ ok: false, code: 'CAP_EXCEEDED' });
    // The window is a day of payments: what is promised now is not in the next.
    const small = { requested_amount: '2000' };
    expect(await create(room, small)).toMatchObject({ ok: true });
    room.gateway.setBalance(ledgerTreasuryAccount(room.record.ledgerRoom), '2', '9000');
    expect(await create(room, small)).toMatchObject({ code: 'insufficient_funds' });
  });

  it('counts what was paid inside the window', async () => {
    const room = await openedRoom();
    const paid = await passedProposal(room, { requested_amount: '5000' });
    await act(room, VOTER, 'grant_payout', { proposalId: paid.proposalId });
    const row = await room.treasury.proposals.getById(paid.proposalId);
    expect(row?.executedAt).not.toBeNull();
    // Paid days before the next one could be, so outside its window.
    expect(await create(room, { requested_amount: '5000' })).toMatchObject({ ok: true });
  });

  it('refuses while the books do not match the ledger', async () => {
    const room = await openedRoom();
    await room.treasury.treasuries.setReconciliation(
      room.record.treasuryId,
      'divergent',
      {},
      new Date().toISOString(),
    );
    expect(await create(room)).toMatchObject({ code: 'treasury_divergent' });
  });

  it('refuses while the vote on another payout cannot be read', async () => {
    const room = await openedRoom();
    await propose(room);
    room.gateway.getProposal = async (): Promise<GatewayRead<never>> => ({
      kind: 'unavailable',
      detail: 'down',
    });
    expect(await create(room)).toMatchObject({ code: 'gateway_unavailable' });
  });
});

describe('the advisory pass over a new proposal (§24.5)', () => {
  type Advised = Parameters<NonNullable<RoomFixture['treasury']['governanceAdvisor']>>[0];
  const advised = async (overrides: Partial<ProductionProposalCreate>) => {
    const room = await openedRoom();
    const seen: Advised[] = [];
    room.treasury.governanceAdvisor = async (input) => {
      seen.push(input);
    };
    const proposal = await propose(room, overrides);
    return { proposal, seen };
  };

  it('is given the fields its checks ask about', async () => {
    const { proposal, seen } = await advised({
      requested_action: { kind: 'grant', citations: ['a', 2] },
    });
    expect(seen).toMatchObject([
      {
        proposalRef: proposal.proposalId,
        proposerRef: PROPOSER.userId,
        recipientRef: PAYEE.address,
        fields: { budget: '4000', recipient: PAYEE.address, citations: 'a, 2' },
      },
    ]);
  });

  it('is told when the proposer pays themselves', async () => {
    const { seen } = await advised({ recipient_ref: PROPOSER.address });
    expect(seen[0]?.recipientRef).toBe(PROPOSER.userId);
  });

  it('never unpublishes a proposal by failing', async () => {
    const room = await openedRoom();
    const alerts: string[] = [];
    room.treasury.alert = (event) => alerts.push(event);
    room.treasury.governanceAdvisor = async () => {
      throw new Error('model unavailable');
    };
    await propose(room);
    expect(alerts).toEqual(['governance.advisory.failed']);
  });
});

describe('a proposal as its reader sees it', () => {
  it('shows the ledger’s counts and dates', async () => {
    const room = await openedRoom();
    const proposal = await propose(room);
    const of = { proposalId: proposal.proposalId };
    await endDiscussion(room);
    await act(room, STEWARD, 'payout_proposal', of);
    await act(room, VOTER, 'proposal_vote', { ...of, choice: 'approve' });
    const view = await productionProposalView(room.treasury, proposal, VOTER.userId);
    expect(view).toMatchObject({
      state: 'voting',
      category: 'grant',
      opened_elsewhere: false,
      viewer_conflicted: false,
      vote: { approve: '1', reject: '0', electorate: '3', quorum_bps: '2000', passing: true },
    });
    const [ends, from, until] = [
      view.vote?.voting_ends_at,
      view.vote?.enactable_from,
      view.vote?.enactable_until,
    ].map((at) => Date.parse(at ?? ''));
    expect((ends ?? 0) - room.knomosis.now()).toBeGreaterThan(2 * DAY);
    expect(from).toBeGreaterThan(ends ?? 0);
    expect(until).toBeGreaterThan(from ?? 0);
  });

  it('knows who has a stake in it', async () => {
    const room = await openedRoom();
    const row = await propose(room);
    const conflicted = (who: Person, proposal = row) =>
      isConflicted(room.treasury, proposal, who.userId);
    await linkWallet(room.treasury, PAYEE);
    expect(await conflicted(PROPOSER)).toBe(true);
    expect(await conflicted(PAYEE)).toBe(true);
    expect(await conflicted(VOTER)).toBe(false);
    expect(await conflicted(PROPOSER, { ...row, conflictDisclosures: null })).toBe(false);
    expect((await productionProposalView(room.treasury, row, null)).viewer_conflicted).toBe(false);
  });

  it('says so when the ledger is away or its number went to another', async () => {
    const room = await openedRoom();
    const row = await propose(room);
    room.gateway.offline = true;
    expect(await standingOf(room, row)).toEqual({ state: 'unavailable', vote: null });
    room.gateway.offline = false;
    await endDiscussion(room);
    expect((await standingOf(room, row)).state).toBe('ready');
    room.gateway.rooms.apply(
      await accountOf(room, VOTER),
      {
        kind: 'proposePayout',
        room: BigInt(room.record.ledgerRoom),
        proposal: BigInt(row.ledgerNumber ?? ''),
        resource: 2n,
        recipient: 5n,
        amount: 1n,
      },
      () => true,
    );
    expect((await standingOf(room, row)).state).toBe('unavailable');
  });
});

it('is published with its audit entry, or not at all', async () => {
  const room = await openedRoom();
  const { governanceAudit } = room.knomosis;
  governanceAudit.appendChained = async () => {
    throw new Error('lost');
  };
  const before = await room.treasury.proposals.listByRoom(ROOM, 100);
  await expect(propose(room)).rejects.toThrow('lost');
  expect(await room.treasury.proposals.listByRoom(ROOM, 100)).toEqual(before);
});

describe('challenges (WS-M.4.3a)', () => {
  type Kind = Parameters<typeof fileChallenge>[1]['challengeType'];
  const file = (room: RoomFixture, proposalId: string, who = PROPOSER, kind: Kind = 'coi') =>
    fileChallenge(room.treasury, {
      roomId: ROOM,
      proposalId,
      userId: who.userId,
      challengeType: kind,
      description: 'The recipient is the steward’s cousin.',
      evidenceRefs: [],
    });
  const filed = async (...args: Parameters<typeof file>) => {
    const result = await file(...args);
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result.challenge.challengeId;
  };
  const resolve = (
    room: RoomFixture,
    challengeId: string,
    resolution: 'upheld' | 'dismissed' | 'escalated',
    actor: { userId: string; staff?: boolean } = STEWARD,
  ) =>
    resolveChallenge(room.treasury, {
      roomId: ROOM,
      challengeId,
      resolution,
      resolutionNote: 'Looked into.',
      actorUserId: actor.userId,
      isPlatformStaff: actor.staff ?? false,
    });
  const stateOf = async (room: RoomFixture, id: string) =>
    (await room.treasury.proposals.getById(id))?.challengeState;

  it('are taken between the vote and the enactment, from members, one each', async () => {
    const room = await openedRoom();
    const early = await propose(room);
    expect(await file(room, early.proposalId)).toMatchObject({ code: 'challenge_window_closed' });
    const { proposalId } = await passedProposal(room);
    expect(await file(room, crypto.randomUUID())).toMatchObject({ status: 404 });
    expect(await file(room, proposalId, STRANGER)).toMatchObject({ code: 'not_member' });
    await filed(room, proposalId);
    expect(await file(room, proposalId)).toMatchObject({ code: 'challenge_already_open' });
    expect(await file(room, proposalId, VOTER)).toMatchObject({ ok: true });
    room.gateway.offline = true;
    expect(await file(room, proposalId, STEWARD)).toMatchObject({ status: 503 });
    await freeze(room);
    expect(await file(room, proposalId, STEWARD)).toMatchObject({ code: 'governance_frozen' });
  });

  it('hold the enactment back until every one is dismissed', async () => {
    const room = await openedRoom();
    const { proposalId } = await passedProposal(room);
    const [first, second] = [await filed(room, proposalId), await filed(room, proposalId, VOTER)];
    const enact = () => draft(room, VOTER, 'grant_payout', { proposalId });
    expect(await enact()).toMatchObject({ ok: false, code: 'POLICY_CONFLICT' });
    await resolve(room, first, 'escalated');
    expect(await stateOf(room, proposalId)).toBe('escalated');
    await resolve(room, second, 'dismissed');
    expect(await stateOf(room, proposalId)).toBe('escalated');
    await resolve(room, first, 'dismissed');
    expect(await stateOf(room, proposalId)).toBe('dismissed');
    expect(await enact()).toMatchObject({ ok: true });
  });

  it('are filed and decided with their record, or not at all', async () => {
    const room = await openedRoom();
    const { proposalId } = await passedProposal(room);
    const { proposals } = room.treasury;
    const setState = proposals.setChallengeState.bind(proposals);
    const failing = async (act: () => Promise<unknown>) => {
      proposals.setChallengeState = async () => {
        throw new Error('lost');
      };
      await expect(act()).rejects.toThrow('lost');
      proposals.setChallengeState = setState;
    };
    const entries = async () =>
      (await room.treasury.governanceAudit.listChainedByRoom(ROOM)).length;
    const before = await entries();
    await failing(() => file(room, proposalId));
    expect(await room.treasury.challenges.listByProposal(proposalId)).toEqual([]);
    const first = await filed(room, proposalId);
    await failing(() => resolve(room, first, 'dismissed'));
    expect((await room.treasury.challenges.getById(first))?.state).toBe('open');
    expect(await entries()).toBe(before + 1);
  });

  it('hold the enactment back even where the proposal does not say so', async () => {
    const room = await openedRoom();
    const { proposalId } = await passedProposal(room);
    await filed(room, proposalId);
    await room.treasury.proposals.setChallengeState(proposalId, 'none');
    expect(await draft(room, VOTER, 'grant_payout', { proposalId })).toMatchObject({
      ok: false,
      code: 'POLICY_CONFLICT',
    });
  });

  it('stay upheld whatever happens to the others', async () => {
    const room = await openedRoom();
    const { proposalId } = await passedProposal(room);
    const [first, second] = [await filed(room, proposalId), await filed(room, proposalId, VOTER)];
    await resolve(room, first, 'upheld');
    await resolve(room, second, 'dismissed');
    expect(await stateOf(room, proposalId)).toBe('upheld');
    expect(await resolve(room, first, 'dismissed')).toMatchObject({ code: 'already_resolved' });
  });

  it('are decided by the steward, or by the platform when they are legal', async () => {
    const room = await openedRoom();
    const { proposalId } = await passedProposal(room);
    const plain = await filed(room, proposalId);
    const legal = await filed(room, proposalId, VOTER, 'legal');
    const staff = { userId: STRANGER.userId, staff: true };
    expect(await resolve(room, plain, 'dismissed', VOTER)).toMatchObject({
      code: 'steward_required',
    });
    expect(await resolve(room, plain, 'escalated', VOTER)).toMatchObject({
      code: 'steward_required',
    });
    expect(await resolve(room, legal, 'dismissed')).toMatchObject({
      code: 'platform_review_required',
    });
    expect(await resolve(room, legal, 'escalated')).toMatchObject({ ok: true });
    expect(await resolve(room, legal, 'escalated', staff)).toMatchObject({
      code: 'invalid_transition',
    });
    expect(await resolve(room, legal, 'dismissed', staff)).toMatchObject({ ok: true });
    expect(await resolve(room, crypto.randomUUID(), 'dismissed')).toMatchObject({ status: 404 });
    const elsewhere = resolveChallenge(room.treasury, {
      roomId: crypto.randomUUID(),
      challengeId: plain,
      resolution: 'dismissed',
      resolutionNote: '',
      actorUserId: STEWARD.userId,
      isPlatformStaff: true,
    });
    expect(await elsewhere).toMatchObject({ status: 404 });
  });

  it('against the steward’s own proposal need somebody else', async () => {
    const room = await openedRoom();
    const packId = await publishPack(room);
    const { proposalId } = await passedProposal(
      room,
      {
        ...NO_SPEND,
        proposal_type: 'law_pack_upgrade',
        requested_action: { kind: 'law_pack_upgrade', law_pack_id: packId },
      },
      STEWARD,
    );
    const challenge = await filed(room, proposalId);
    expect(await resolve(room, challenge, 'dismissed')).toMatchObject({
      code: 'independent_review_required',
    });
  });
});
