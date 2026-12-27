// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A room on the ledger (GL.7): the messages its members may sign, what the
// ledger's log changes in Licio, and the list of voters Licio's registrar keeps.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type LawPack, LEDGER_TURN_SECONDS } from '@licio/governance';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LedgerRoomAction } from '../knomosis/room-events.js';
import { payableAt } from '../treasury/payout-limits.js';
import { setGovernanceFreeze } from '../treasury/profile.js';
import { createProductionProposal } from '../treasury/proposals.js';
import { loadRegistrar } from '../treasury/registrar.js';
import { createTreasury } from '../treasury/treasury.js';
import { registerVoter, syncVoters, voterRegistration, withdrawVoter } from '../treasury/voters.js';
import { actionRecord, LOCAL_DEPLOYMENT, NO_LIMITS } from './knomosis-test-helpers.js';
import {
  accountOf,
  act,
  DAY,
  deliver,
  draft,
  endDiscussion,
  freshRoomServices,
  grantDraft,
  lawPackDocument,
  linkWallet,
  NO_SPEND,
  type OpenedRoom,
  openedRoom,
  PAYEE,
  type Person,
  PROPOSER,
  passedProposal,
  propose,
  publishPack,
  ROOM,
  type RoomFixture,
  readyRoom,
  registerVoters,
  rulesFor,
  SECTIONS,
  STEWARD,
  STRANGER,
  standingOf,
  VOTER,
} from './treasury-test-helpers.js';

const EXIT = `0x${'ee'.repeat(20)}`;
const freeze = (room: RoomFixture) =>
  setGovernanceFreeze(room.treasury, {
    action: 'freeze',
    roomId: ROOM,
    scope: 'room',
    source: 'steward',
    reason: 'Under review.',
    actorUserId: STEWARD.userId,
    isPlatformStaff: false,
  });

/** An action somebody takes on the ledger without Licio. */
async function onLedger(room: RoomFixture, who: Person, action: LedgerRoomAction): Promise<void> {
  const signer = await accountOf(room, who);
  const read = await room.gateway.getAccount(signer);
  if (read.kind !== 'ok') throw new Error('the test ledger is away');
  const verdict = await room.gateway.submitAction({
    signedAction: {
      action,
      signer: BigInt(signer),
      nonce: BigInt(read.value.nextNonce),
      limits: NO_LIMITS,
      signature: new Uint8Array(65),
    },
    idempotencyKey: crypto.randomUUID(),
  });
  if (verdict.kind !== 'accepted') throw new Error(JSON.stringify(verdict));
}

describe('opening the room on the ledger', () => {
  const open = (room: RoomFixture, who = STEWARD, exitAddress: string | undefined = EXIT) =>
    draft(room, who, 'room_open', exitAddress === undefined ? {} : { exitAddress });

  it('writes the room’s charter, voting rules, registrar and steward', async () => {
    expect(await open(await freshRoomServices())).toMatchObject({
      ok: false,
      code: 'POLICY_CONFLICT',
    });
    const room = await readyRoom();
    const drafted = await open(room);
    expect(drafted).toMatchObject({
      ok: true,
      message: {
        actor: STEWARD.address,
        steward: await accountOf(room, STEWARD),
        registrar: await room.treasury.registrar.account(),
        exitAddress: EXIT,
        charterHash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
        payoutQuorumBps: '2000',
        payoutThresholdBps: '5000',
        payoutMinApprovals: '1',
      },
    });
    expect(await open(room)).toEqual(drafted);
  });

  it('is the steward’s to do, with an address for the money', async () => {
    const room = await readyRoom();
    expect(await open(room, PROPOSER)).toMatchObject({ code: 'ROLE_INSUFFICIENT' });
    expect(await draft(room, STEWARD, 'room_open')).toMatchObject({ code: 'PAYLOAD_MISMATCH' });
    room.gateway.offline = true;
    expect(await open(room)).toMatchObject({ code: 'GATEWAY_UNAVAILABLE' });
    room.gateway.offline = false;
    await freeze(room);
    expect(await open(room)).toMatchObject({ code: 'GOVERNANCE_FROZEN' });
  });

  it('finds a room it already opened, and passes one that somebody else holds', async () => {
    const room = await readyRoom();
    const first = await open(room);
    if (!first.ok) throw new Error(first.message);
    const number = first.message['ledgerRoom'] ?? '';
    room.gateway.openRoom(number, await accountOf(room, STRANGER));
    const second = await open(room);
    if (!second.ok) throw new Error(second.message);
    expect(second.message['ledgerRoom']).not.toBe(number);
    await act(room, STEWARD, 'room_open', { exitAddress: EXIT });
    expect(await open(room)).toMatchObject({
      code: 'POLICY_CONFLICT',
      message: expect.stringContaining(second.message['ledgerRoom'] ?? ''),
    });
  });

  it('attaches only the room Licio would have opened, and only once', async () => {
    const room = await readyRoom();
    const { ledgerRoom = '' } = await act(room, STEWARD, 'room_open', { exitAddress: EXIT });
    const attach = (number: string, who = STEWARD, asset = 'USDC') =>
      createTreasury(room.treasury, {
        roomId: ROOM,
        deploymentId: LOCAL_DEPLOYMENT.deployment_id,
        ledgerRoom: number,
        acceptedAssets: [asset],
        depositLimits: {
          perUserPerPeriod: '1',
          perRoomPerPeriod: '1',
          perDepositMax: '1',
          periodSeconds: 1,
        },
        actorUserId: who.userId,
      });
    room.gateway.openRoom('9', await accountOf(room, STEWARD));
    expect(await attach('8')).toMatchObject({ code: 'ledger_room_unknown' });
    expect(await attach(ledgerRoom, VOTER)).toMatchObject({ code: 'not_ledger_steward' });
    expect(await attach('9')).toMatchObject({ code: 'ledger_room_mismatch' });
    room.gateway.offline = true;
    expect(await attach(ledgerRoom)).toMatchObject({ code: 'gateway_unavailable' });
    room.gateway.offline = false;
    // One asset nobody knows the precision of, and one this ledger does not carry.
    expect(await attach(ledgerRoom, STEWARD, 'SHIB')).toMatchObject({ code: 'asset_unsupported' });
    expect(await attach(ledgerRoom, STEWARD, 'WETH')).toMatchObject({ code: 'asset_unsupported' });
    expect(await attach(ledgerRoom)).toMatchObject({ ok: true });
    expect(await attach(ledgerRoom)).toMatchObject({ code: 'treasury_exists' });
    expect(await open(room)).toMatchObject({ code: 'POLICY_CONFLICT' });
  });
});

describe('what a member may sign about a proposal', () => {
  it('needs a member, a verified one, a ledger that is there and a room on it', async () => {
    const room = await openedRoom();
    const { proposalId } = await propose(room);
    const vote = (who: Person) =>
      draft(room, who, 'proposal_vote', { proposalId, choice: 'approve' });
    expect(await vote(STRANGER)).toMatchObject({ code: 'ROLE_INSUFFICIENT' });
    room.treasury.governanceEligibility = async () => ({
      code: 'kyc_required',
      message: 'Verify your identity.',
    });
    expect(await vote(VOTER)).toMatchObject({ message: 'Verify your identity.' });
    room.treasury.governanceEligibility = async () => null;
    room.mode.value = 'simulated';
    expect(await vote(VOTER)).toMatchObject({ code: 'GOVERNANCE_MODE_INVALID' });
    room.mode.value = 'testnet';
    expect(
      await room.knomosis.roomLedger.draft({
        actionType: 'proposal_vote',
        roomId: ROOM,
        userId: VOTER.userId,
        deploymentId: 'nowhere',
        actor: VOTER.address,
        proposalId,
        choice: 'approve',
        payeeShare: null,
        exitAddress: null,
      }),
    ).toMatchObject({ code: 'DEPLOYMENT_UNKNOWN' });
    room.gateway.createOnLookup = false;
    expect(
      await draft(room, { ...VOTER, address: `0x${'99'.repeat(20)}` }, 'proposal_vote', {
        proposalId,
      }),
    ).toMatchObject({ code: 'LEDGER_ACCOUNT_MISSING' });
  });

  it('follows the proposal from the discussion to the payment', async () => {
    const room = await openedRoom();
    const { proposalId, ledgerNumber } = await propose(room);
    const of = { proposalId };
    const open = () => draft(room, VOTER, 'payout_proposal', of);
    const vote = (who: Person, choice?: 'approve') =>
      draft(room, who, 'proposal_vote', { ...of, ...(choice && { choice }) });
    const enact = () => draft(room, PROPOSER, 'grant_payout', of);

    expect(await open()).toMatchObject({ code: 'POLICY_CONFLICT' });
    await endDiscussion(room);
    expect(await vote(VOTER, 'approve')).toMatchObject({ code: 'POLICY_CONFLICT' });
    expect(await draft(room, VOTER, 'charter_proposal', of)).toMatchObject({
      code: 'PAYLOAD_MISMATCH',
    });
    expect(await open()).toMatchObject({
      ok: true,
      message: {
        proposalId,
        ledgerProposal: ledgerNumber,
        asset: 'USDC',
        amount: '4000',
        recipient: PAYEE.address,
        recipientAccount: await accountOf(room, PAYEE),
      },
    });
    await act(room, VOTER, 'payout_proposal', of);

    expect(await vote(VOTER)).toMatchObject({ code: 'PAYLOAD_MISMATCH' });
    expect(await vote(PROPOSER, 'approve')).toMatchObject({
      message: 'You have a conflict of interest in this proposal.',
    });
    expect(await enact()).toMatchObject({ code: 'POLICY_CONFLICT' });
    for (const who of [STEWARD, VOTER]) {
      await act(room, who, 'proposal_vote', { ...of, choice: 'approve' });
    }
    await room.pass(3 * DAY);
    expect((await standingOf(room, { proposalId })).state).toBe('waiting');
    await room.pass(2 * DAY);
    const before = await room.gateway.getBalances(await accountOf(room, PAYEE));
    await act(room, PROPOSER, 'grant_payout', of);
    const after = await room.gateway.getBalances(await accountOf(room, PAYEE));
    if (before.kind !== 'ok' || after.kind !== 'ok') throw new Error('the test ledger is away');
    expect(BigInt(after.value.balances['2'] ?? 0) - BigInt(before.value.balances['2'] ?? 0)).toBe(
      4_000n,
    );
    expect(await room.treasury.proposals.getById(proposalId)).toMatchObject({
      executionState: 'executed',
      executedAt: expect.any(String),
    });
    expect(await enact()).toMatchObject({ message: 'This proposal has been enacted.' });
  });

  it('is refused for a proposal of another room, or none', async () => {
    const room = await openedRoom();
    const row = await propose(room);
    const elsewhere = { ...row, proposalId: crypto.randomUUID(), roomId: crypto.randomUUID() };
    await room.treasury.proposals.insert(elsewhere);
    for (const proposalId of [elsewhere.proposalId, crypto.randomUUID(), undefined]) {
      expect(
        await draft(room, VOTER, 'proposal_vote', proposalId === undefined ? {} : { proposalId }),
      ).toMatchObject({ code: 'PAYLOAD_MISMATCH' });
    }
  });

  it('stops while the room is frozen, except the steward’s cancel', async () => {
    const room = await openedRoom();
    const { proposalId } = await passedProposal(room);
    await freeze(room);
    expect(await draft(room, VOTER, 'grant_payout', { proposalId })).toMatchObject({
      code: 'GOVERNANCE_FROZEN',
    });
    const cancel = (who: Person) => draft(room, who, 'proposal_cancel', { proposalId });
    expect(await cancel(VOTER)).toMatchObject({ code: 'ROLE_INSUFFICIENT' });
    await act(room, STEWARD, 'proposal_cancel', { proposalId });
    expect(await cancel(STEWARD)).toMatchObject({ message: 'This proposal was cancelled.' });
  });

  it('is only for registered voters, with the wallet they registered', async () => {
    const room = await openedRoom();
    const { proposalId } = await propose(room);
    await endDiscussion(room);
    await act(room, STEWARD, 'payout_proposal', { proposalId });
    await withdrawVoter(room.treasury, { roomId: ROOM, userId: VOTER.userId });
    expect(
      await draft(room, VOTER, 'proposal_vote', { proposalId, choice: 'reject' }),
    ).toMatchObject({ message: 'Register this wallet as a voter of the room first.' });
  });

  it('asks again whether the payout still fits when the vote is opened', async () => {
    const room = await openedRoom();
    const { proposalId } = await propose(room);
    await endDiscussion(room);
    const { treasuryId } = room.record;
    const { treasuries } = room.treasury;
    await treasuries.setReconciliation(treasuryId, 'divergent', {}, new Date().toISOString());
    expect(await draft(room, VOTER, 'payout_proposal', { proposalId })).toMatchObject({
      code: 'POLICY_CONFLICT',
    });
  });
});

describe('the moment a payout could first be paid', () => {
  it('is never after the ledger would pay it, however late in a turn the vote opens', () => {
    const turn = LEDGER_TURN_SECONDS * 1000;
    const rule = {
      quorumBps: 0n,
      thresholdBps: 0n,
      minApprovals: 1n,
      window: 1n,
      delay: 1n,
      grace: 1n,
    };
    for (const late of [0, 1, turn / 2, turn - 1]) {
      const opened = 5 * turn + late;
      // One turn of voting and one of waiting, after the turn it opens in.
      const paid = 7 * turn;
      expect(payableAt(rule, opened)).toBeLessThanOrEqual(paid);
      expect(payableAt(rule, opened)).toBeGreaterThanOrEqual(paid - turn);
    }
  });
});

describe('the spending caps', () => {
  it('count to when the ledger would pay, whatever Licio’s own timing says by then', async () => {
    const treasury = lawPackDocument()['treasury'] as LawPack['treasury'];
    const caps = treasury.caps.map((cap) => ({ ...cap, windowSeconds: (30 * DAY) / 1000 }));
    const room = await openedRoom({ pack: { treasury: { ...treasury, caps } } });
    for (let n = 0; n < 2; n += 1) {
      const { proposalId } = await passedProposal(room);
      await act(room, VOTER, 'grant_payout', { proposalId });
    }
    const create = () =>
      createProductionProposal(room.treasury, {
        roomId: ROOM,
        userId: PROPOSER.userId,
        create: grantDraft(),
      });
    expect(await create()).toMatchObject({ code: 'per_window_cap_exceeded' });
    const config = room.treasury.wsmProposalConfig();
    room.treasury.wsmProposalConfig = () => ({
      ...config,
      wsmVotingSeconds: (60 * DAY) / 1000,
    });
    expect(await create()).toMatchObject({ code: 'per_window_cap_exceeded' });
  });
});

describe('payouts opened at the same moment', () => {
  it('counts one that is on its way to the ledger against the caps', async () => {
    const room = await openedRoom();
    const [first, second, third] = [await propose(room), await propose(room), await propose(room)];
    await endDiscussion(room);
    const open = (of: { proposalId: string }, who = VOTER) =>
      draft(room, who, 'payout_proposal', { proposalId: of.proposalId });
    // Each alone is within the day's 10000; the three together are not.
    expect(await open(third)).toMatchObject({ ok: true });
    const drafted = [await open(first), await open(second, STEWARD)];
    const actions = drafted.map((opening) => {
      if (!opening.ok) throw new Error(opening.message);
      return actionRecord(opening.message, {
        actionType: 'payout_proposal',
        submissionState: 'reserving',
      });
    });
    for (const action of actions) await room.knomosis.actions.insert(action);
    expect(await open(third)).toMatchObject({ code: 'CAP_EXCEEDED' });
    // Its own opening does not count against it.
    expect(await open(first)).toMatchObject({ ok: true });
    // One that never got there no longer counts.
    for (const action of actions) {
      await room.knomosis.actions.update({ ...action, submissionState: 'failed' });
    }
    expect(await open(third)).toMatchObject({ ok: true });
  });
});

describe('the charter and the officers', () => {
  const newSections = { ...SECTIONS, purpose: `${SECTIONS.purpose} We also translate.` };
  const charterChange = {
    ...NO_SPEND,
    proposal_type: 'charter_update' as const,
    requested_action: { kind: 'charter_update', sections: newSections },
  };

  it('puts a voted charter in force once the ledger has it', async () => {
    const room = await openedRoom();
    const { proposalId } = await passedProposal(room, charterChange);
    await act(room, VOTER, 'charter_update', { proposalId });
    const versions = await room.treasury.charters.listByRoom(ROOM);
    const profile = await room.treasury.profiles.get(ROOM);
    const current = versions.find((v) => v.charterVersionId === profile?.charterVersionId);
    expect(current?.sections).toEqual(newSections);
    // Reading the log again changes nothing.
    await deliver(room);
    expect(await room.treasury.charters.listByRoom(ROOM)).toHaveLength(versions.length);
    const chain = await room.treasury.governanceAudit.listChainedByRoom(ROOM);
    expect(chain.filter((e) => e.actionType === 'proposal_executed')).toHaveLength(1);
  });

  it('puts a voted law pack in force', async () => {
    const room = await openedRoom();
    const document = lawPackDocument({ version: '2.0.0' });
    const lawPackId = await publishPack(room, document);
    const { proposalId } = await passedProposal(
      room,
      {
        ...NO_SPEND,
        proposal_type: 'law_pack_upgrade',
        requested_action: { kind: 'law_pack_upgrade', law_pack_id: lawPackId },
      },
      STEWARD,
    );
    await act(room, VOTER, 'charter_update', { proposalId });
    expect((await room.treasury.profiles.get(ROOM))?.lawPackId).toBe(lawPackId);
  });

  it('puts a pack in force with its audit entry, or not at all', async () => {
    const room = await openedRoom();
    const before = (await room.treasury.profiles.get(ROOM))?.lawPackId;
    const lawPackId = await publishPack(room, lawPackDocument({ version: '2.0.0' }));
    const { proposalId } = await passedProposal(
      room,
      {
        ...NO_SPEND,
        proposal_type: 'law_pack_upgrade',
        requested_action: { kind: 'law_pack_upgrade', law_pack_id: lawPackId },
      },
      STEWARD,
    );
    const { governanceAudit } = room.knomosis;
    const append = governanceAudit.appendChained.bind(governanceAudit);
    governanceAudit.appendChained = async () => {
      throw new Error('lost');
    };
    await expect(act(room, VOTER, 'charter_update', { proposalId })).rejects.toThrow('lost');
    expect((await room.treasury.profiles.get(ROOM))?.lawPackId).toBe(before);
    governanceAudit.appendChained = append;
    await deliver(room);
    expect((await room.treasury.profiles.get(ROOM))?.lawPackId).toBe(lawPackId);
    const adopted = (await governanceAudit.listChainedByRoom(ROOM)).filter(
      (entry) => entry.actionDetails['law_pack_id'] === lawPackId,
    );
    expect(adopted.map((entry) => entry.actionType)).toContain('law_pack_adopted');
  });

  it('takes no proposal for a law pack that asks for more approvals than there are voters', async () => {
    const room = await openedRoom();
    const vote = async (minApprovals: number) => {
      const rules = rulesFor(['capped_grant', 'charter_update', 'law_pack_upgrade']);
      const lawPackId = await publishPack(
        room,
        lawPackDocument({
          version: `${minApprovals}.0.0`,
          allowedProposalTypes: Object.keys(rules.quorumRules),
          ...rules,
          thresholdRules: {
            ...rules.thresholdRules,
            capped_grant: { minAffirmativeFraction: 0.5, minApprovals },
          },
        }),
      );
      const change = {
        ...NO_SPEND,
        proposal_type: 'law_pack_upgrade' as const,
        requested_action: { kind: 'law_pack_upgrade', law_pack_id: lawPackId },
      };
      const { proposalId } = await propose(room, change, STEWARD);
      await endDiscussion(room);
      return draft(room, VOTER, 'charter_proposal', { proposalId });
    };
    expect(await vote(2)).toMatchObject({
      ok: true,
      message: { charterMinApprovals: '1', payoutMinApprovals: '2' },
    });
    await expect(vote(4)).rejects.toThrow('approvals_out_of_reach');
  });

  it('publishes a charter with its audit entry, or not at all', async () => {
    const room = await openedRoom();
    const { proposalId } = await passedProposal(room, charterChange);
    const before = [
      await room.treasury.charters.listByRoom(ROOM),
      await room.treasury.profiles.get(ROOM),
    ];
    const { governanceAudit } = room.knomosis;
    const append = governanceAudit.appendChained.bind(governanceAudit);
    governanceAudit.appendChained = async () => {
      throw new Error('lost');
    };
    await expect(act(room, VOTER, 'charter_update', { proposalId })).rejects.toThrow('lost');
    expect([
      await room.treasury.charters.listByRoom(ROOM),
      await room.treasury.profiles.get(ROOM),
    ]).toEqual(before);
    governanceAudit.appendChained = append;
    await deliver(room);
    expect((await room.treasury.charters.latestByRoom(ROOM))?.sections).toEqual(newSections);
  });

  it('puts an older charter back in force as a new version, with its audit entry', async () => {
    const room = await openedRoom();
    const first = await room.treasury.charters.latestByRoom(ROOM);
    const vote = async (change: typeof charterChange) => {
      const { proposalId } = await passedProposal(room, change);
      return () => act(room, VOTER, 'charter_update', { proposalId });
    };
    await (await vote(charterChange))();
    const enact = await vote({
      ...charterChange,
      requested_action: { kind: 'charter_update', sections: first?.sections ?? newSections },
    });
    const { governanceAudit } = room.knomosis;
    const append = governanceAudit.appendChained.bind(governanceAudit);
    governanceAudit.appendChained = async () => {
      throw new Error('lost');
    };
    await expect(enact()).rejects.toThrow('lost');
    expect(await room.treasury.charters.listByRoom(ROOM)).toHaveLength(2);
    governanceAudit.appendChained = append;
    await deliver(room);
    await deliver(room);
    const versions = await room.treasury.charters.listByRoom(ROOM);
    expect(versions.map((v) => v.contentHash === first?.contentHash)).toEqual([true, false, true]);
    const profile = await room.treasury.profiles.get(ROOM);
    expect(profile?.charterVersionId).toBe(versions[0]?.charterVersionId);
    const chain = await governanceAudit.listChainedByRoom(ROOM);
    expect(chain.map((entry) => entry.actionDetails['charter_version_id'])).toContain(
      versions[0]?.charterVersionId,
    );
  });

  it('does not open a vote on a charter the room has moved on from', async () => {
    const room = await openedRoom();
    const [first, late] = [
      await passedProposal(room, {
        ...charterChange,
        requested_action: {
          kind: 'charter_update',
          sections: { ...SECTIONS, appeals_path: `${SECTIONS.purpose} Ask twice.` },
        },
      }),
      await propose(room, {
        ...NO_SPEND,
        proposal_type: 'charter_update',
        requested_action: { kind: 'charter_update', sections: newSections },
      }),
    ];
    await endDiscussion(room);
    expect(await draft(room, VOTER, 'charter_proposal', late)).toMatchObject({ ok: true });
    const other = await publishPack(room, lawPackDocument({ version: '3.0.0' }));
    const profile = await room.treasury.profiles.get(ROOM);
    if (profile === null) throw new Error('no profile');
    await room.treasury.profiles.upsert({ ...profile, lawPackId: other });
    expect(await draft(room, VOTER, 'charter_proposal', late)).toMatchObject({
      message: 'The room has changed since; propose it again.',
    });
    expect(first.ledgerEffect).toMatchObject({ kind: 'charter' });
  });

  it('reports a charter it has no text for, and keeps its own', async () => {
    const room = await openedRoom();
    const alerts: string[] = [];
    room.treasury.alert = (event) => alerts.push(event);
    const before = await room.treasury.profiles.get(ROOM);
    const rule = {
      QuorumBps: 0n,
      ThresholdBps: 0n,
      MinApprovals: 0n,
      Window: 1n,
      Delay: 0n,
      Grace: 1_000n,
    };
    const rules = (name: 'charter' | 'payout') => ({
      [`${name}QuorumBps`]: rule.QuorumBps,
      [`${name}ThresholdBps`]: rule.ThresholdBps,
      [`${name}MinApprovals`]: rule.MinApprovals,
      [`${name}Window`]: rule.Window,
      [`${name}Delay`]: rule.Delay,
      [`${name}Grace`]: rule.Grace,
    });
    const action = {
      room: BigInt(room.record.ledgerRoom),
      proposal: 1n,
      charterHash: new Uint8Array(32).fill(7),
      exitAddress: new Uint8Array(20),
      ...rules('charter'),
      ...rules('payout'),
    } as Omit<Extract<LedgerRoomAction, { kind: 'proposeCharter' }>, 'kind'>;
    await onLedger(room, VOTER, { kind: 'proposeCharter', ...action });
    for (const who of [VOTER, STEWARD]) {
      await onLedger(room, who, {
        kind: 'castVote',
        room: action.room,
        proposal: 1n,
        choice: 'approve',
      });
    }
    await room.pass(6 * DAY);
    await onLedger(room, VOTER, { kind: 'enactCharter', ...action });
    await deliver(room);
    expect(alerts).toEqual(['wsm.ledger_charter.unknown']);
    expect(await room.treasury.profiles.get(ROOM)).toEqual(before);
  });

  it('changes the steward, whom the old one cannot stop', async () => {
    const room = await openedRoom();
    room.stewards.add(VOTER.userId);
    const rotation = {
      ...NO_SPEND,
      proposal_type: 'steward_rotation' as const,
      requested_action: { kind: 'steward_rotation', steward: VOTER.address },
    };
    const { proposalId } = await passedProposal(room, rotation, VOTER);
    expect(await draft(room, STEWARD, 'proposal_cancel', { proposalId })).toMatchObject({
      message: 'The steward cannot cancel a vote on the officers.',
    });
    await act(room, PROPOSER, 'steward_rotation', { proposalId });
    const ledgerRoom = await room.gateway.getRoom(room.record.ledgerRoom);
    expect(ledgerRoom).toMatchObject({ value: { steward: await accountOf(room, VOTER) } });
  });
});

describe('what others do on the ledger', () => {
  const payout = async (room: OpenedRoom, proposal: string) => ({
    kind: 'proposePayout' as const,
    room: BigInt(room.record.ledgerRoom),
    proposal: BigInt(proposal),
    resource: 2n,
    recipient: BigInt(await accountOf(room, PAYEE)),
    amount: 77n,
  });

  it('a vote opened without Licio gets a row that says so', async () => {
    const room = await openedRoom();
    await onLedger(room, VOTER, await payout(room, '5'));
    await deliver(room);
    await deliver(room);
    const row = await room.treasury.proposals.getByLedgerNumber(ROOM, '5');
    expect(row).toMatchObject({
      proposerUserId: null,
      proposalType: 'capped_grant',
      requestedAmount: '77',
      asset: 'USDC',
      recipientRef: PAYEE.address,
      preflightState: 'pending',
    });
    expect(await room.treasury.proposals.listByRoom(ROOM, 10)).toHaveLength(1);
    if (row === null) throw new Error('no row');
    expect((await standingOf(room, row)).state).toBe('voting');
  });

  it('a payout made there explains the money that left, before and after it is read', async () => {
    const room = await openedRoom();
    const action = await payout(room, '5');
    await onLedger(room, VOTER, action);
    await deliver(room);
    const proposal = { room: action.room, proposal: action.proposal };
    for (const who of [VOTER, STEWARD]) {
      await onLedger(room, who, { kind: 'castVote', ...proposal, choice: 'approve' });
    }
    await room.pass(6 * DAY);
    const paidOut = (atLeast: string) =>
      room.knomosis.roomTreasuries.paidOut(ROOM, 'USDC', atLeast);
    expect(await paidOut('77')).toBe('0');
    await onLedger(room, STRANGER, { ...action, kind: 'enactPayout' });
    // Its event is not read yet: the ledger is asked only if money is missing.
    expect([await paidOut('0'), await paidOut('77')]).toEqual(['0', '77']);
    const { getProposal } = room.gateway;
    room.gateway.getProposal = async () => ({ kind: 'unavailable', detail: 'down' });
    expect(await paidOut('77')).toBeNull();
    room.gateway.getProposal = getProposal;
    await deliver(room);
    expect(await paidOut('0')).toBe('77');
  });

  it('a number somebody else used is given up', async () => {
    const room = await openedRoom();
    const mine = await propose(room);
    await onLedger(room, VOTER, await payout(room, mine.ledgerNumber ?? ''));
    await deliver(room);
    const moved = await room.treasury.proposals.getById(mine.proposalId);
    expect(moved?.ledgerNumber).not.toBe(mine.ledgerNumber);
    expect(
      await room.treasury.proposals.getByLedgerNumber(ROOM, mine.ledgerNumber ?? ''),
    ).toMatchObject({ requestedAmount: '77' });
    await endDiscussion(room);
    await act(room, VOTER, 'payout_proposal', { proposalId: mine.proposalId });
  });

  it('an enactment is on record with its audit entry, or not at all', async () => {
    const room = await openedRoom();
    const { proposalId } = await passedProposal(room);
    const { governanceAudit } = room.knomosis;
    const append = governanceAudit.appendChained.bind(governanceAudit);
    governanceAudit.appendChained = async () => {
      throw new Error('lost');
    };
    await expect(act(room, STEWARD, 'grant_payout', { proposalId })).rejects.toThrow('lost');
    const executed = async () => {
      const row = await room.treasury.proposals.getById(proposalId);
      const log = await governanceAudit.listChainedByRoom(ROOM);
      return [
        row?.executionState === 'executed',
        log.filter((entry) => entry.actionType === 'proposal_executed').length,
      ];
    };
    expect(await executed()).toEqual([false, 0]);
    governanceAudit.appendChained = append;
    await deliver(room);
    await deliver(room);
    expect(await executed()).toEqual([true, 1]);
  });

  it('is read again when the payee could not be looked up', async () => {
    const room = await openedRoom();
    await onLedger(room, VOTER, await payout(room, '6'));
    const { getAccount } = room.gateway;
    room.gateway.getAccount = async () => ({ kind: 'unavailable', detail: 'down' });
    await expect(deliver(room)).rejects.toThrow('could not be read');
    room.gateway.getAccount = getAccount;
    await deliver(room);
    expect(await room.treasury.proposals.getByLedgerNumber(ROOM, '6')).not.toBeNull();
  });

  it('in a room that is not Licio’s changes nothing', async () => {
    const room = await openedRoom();
    const { onEvent } = room.knomosis.roomLedger;
    const id = LOCAL_DEPLOYMENT.deployment_id;
    await onEvent(id, { type: 'roleSet', payload: { room: '1', actor: '1', member: true } });
    await onEvent(id, {
      type: 'proposalOpened',
      payload: {
        room: '1',
        proposal: '1',
        effect: { kind: 'officers', registrar: '1', steward: '1' },
      },
    });
    await onEvent(id, { type: 'voteCast', payload: {} });
    expect(await room.treasury.proposals.listByRoom(ROOM, 10)).toEqual([]);
  });
});

describe('the list of voters', () => {
  const register = (room: RoomFixture, who: Person, actor = who.address) =>
    registerVoter(room.treasury, {
      roomId: ROOM,
      userId: who.userId,
      walletAccountId: who.walletAccountId,
      actor,
    });
  const state = async (room: RoomFixture, who: Person) =>
    (await voterRegistration(room.treasury, ROOM, who.userId)).state;
  const sync = async (room: RoomFixture) => {
    const errors: unknown[] = [];
    await syncVoters(room.treasury, (error) => errors.push(error));
    await deliver(room);
    return errors;
  };
  const voters = async (room: OpenedRoom) => {
    const read = await room.gateway.getRoom(room.record.ledgerRoom);
    return read.kind === 'ok' ? read.value.members : null;
  };

  it('takes a member in and lets them go', async () => {
    const room = await openedRoom();
    room.members.add(STRANGER.userId);
    await linkWallet(room.treasury, STRANGER);
    expect(await state(room, STRANGER)).toBe('none');
    expect(await register(room, STRANGER)).toEqual({ ok: true });
    expect(await state(room, STRANGER)).toBe('registering');
    expect(await sync(room)).toEqual([]);
    expect(await state(room, STRANGER)).toBe('registered');
    expect(await voters(room)).toBe(4n);

    await withdrawVoter(room.treasury, { roomId: ROOM, userId: STRANGER.userId });
    expect(await state(room, STRANGER)).toBe('leaving');
    await sync(room);
    expect(await state(room, STRANGER)).toBe('none');
    expect(await voters(room)).toBe(3n);
    await sync(room);
    expect(await room.treasury.voters.listAll()).toHaveLength(3);
  });

  it('is for eligible members, one wallet each', async () => {
    const room = await openedRoom();
    await linkWallet(room.treasury, STRANGER, 1);
    expect(await register(room, STRANGER)).toMatchObject({ code: 'voter_ineligible' });
    room.members.add(STRANGER.userId);
    expect(await register(room, STRANGER)).toMatchObject({ code: 'voter_ineligible' });
    expect(await register(room, STRANGER, VOTER.address)).toMatchObject({
      code: 'wallet_not_active',
    });
    const second: Person = {
      userId: VOTER.userId,
      address: `0x${'77'.repeat(20)}`,
      walletAccountId: crypto.randomUUID(),
    };
    await linkWallet(room.treasury, second);
    expect(await register(room, second)).toMatchObject({ code: 'voter_exists' });
    room.gateway.createOnLookup = false;
    const third = { ...second, address: `0x${'78'.repeat(20)}`, walletAccountId: ROOM };
    await linkWallet(room.treasury, third);
    expect(await register(room, third)).toMatchObject({ code: 'ledger_account_missing' });
    room.gateway.offline = true;
    expect(await register(room, second)).toMatchObject({ status: 503 });
    const unopened = await freshRoomServices();
    expect(await register(unopened, VOTER)).toMatchObject({ code: 'no_treasury' });
  });

  it('drops a member who leaves, and one who unlinks the wallet', async () => {
    const room = await openedRoom();
    room.members.delete(VOTER.userId);
    await sync(room);
    expect(await state(room, VOTER)).toBe('registering');
    expect(await voters(room)).toBe(2n);
    // Coming back is enough: the wish still stands.
    room.members.add(VOTER.userId);
    await sync(room);
    expect(await voters(room)).toBe(3n);
    await room.treasury.voters.withdrawUser(PROPOSER.userId);
    await sync(room);
    expect(await voters(room)).toBe(2n);
  });

  it('drops a voter whose account somebody else signs for', async () => {
    const room = await openedRoom();
    const { getAccount } = room.gateway;
    const { actorId } = (await room.treasury.voters.getByUser(ROOM, VOTER.userId)) ?? {};
    room.gateway.getAccount = async (id) => {
      const read = await getAccount.call(room.gateway, id);
      return read.kind === 'ok' && id === actorId
        ? { ...read, value: { ...read.value, signerAddress: PAYEE.address } }
        : read;
    };
    await sync(room);
    expect(await voters(room)).toBe(2n);
  });

  it('drops a voter below the platform’s own bar, and none while that is unknown', async () => {
    const room = await openedRoom();
    const deny = (code: 'compliance_hold' | 'eligibility_unavailable') => {
      room.treasury.governanceEligibility = async (userId) =>
        userId === VOTER.userId ? { code, message: 'Not now.' } : null;
    };
    deny('eligibility_unavailable');
    expect(await sync(room)).toHaveLength(1);
    expect(await voters(room)).toBe(3n);
    deny('compliance_hold');
    expect(await sync(room)).toEqual([]);
    expect(await voters(room)).toBe(2n);
    expect(await voterRegistration(room.treasury, ROOM, VOTER.userId)).toEqual({
      state: 'registering',
      ineligible_reason: 'Not now.',
    });
    expect(await register(room, VOTER)).toMatchObject({ code: 'voter_ineligible' });
  });

  it('goes on past a row that fails, and tries again', async () => {
    const room = await openedRoom();
    room.members.delete(VOTER.userId);
    room.members.delete(PROPOSER.userId);
    const { registrar } = room.treasury;
    let failed = false;
    room.treasury.registrar = {
      account: () => registrar.account(),
      openPool: (pool) => registrar.openPool(pool),
      setPlace: (place) => registrar.setPlace(place),
      setRole: async (role) => {
        if (failed) return registrar.setRole(role);
        failed = true;
        throw new Error('lost');
      },
    };
    expect(await sync(room)).toHaveLength(1);
    expect(await voters(room)).toBe(2n);
    expect(await sync(room)).toEqual([]);
    expect(await voters(room)).toBe(1n);
  });

  it('says when the ledger declines a role', async () => {
    const room = await openedRoom();
    const alerts: string[] = [];
    room.treasury.alert = (event) => alerts.push(event);
    room.gateway.declineNext('out of budget');
    room.members.delete(VOTER.userId);
    await sync(room);
    expect(alerts).toEqual(['wsm.voter_role.declined']);
    room.gateway.offline = true;
    await syncVoters(room.treasury, () => {});
    room.gateway.offline = false;
    expect(await voters(room)).toBe(3n);
    await sync(room);
    expect(await voters(room)).toBe(2n);
  });

  it('gives a member back their place after another wallet left it', async () => {
    const room = await openedRoom();
    await withdrawVoter(room.treasury, { roomId: ROOM, userId: VOTER.userId });
    await sync(room);
    await registerVoters(room, VOTER);
    expect(await state(room, VOTER)).toBe('registered');
  });
});

describe('the registrar’s key', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'licio-registrar-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const load = (text: string, env = 'production') => {
    const file = join(dir, 'key');
    writeFileSync(file, text);
    return loadRegistrar({ NODE_ENV: env, KNOMOSIS_REGISTRAR_KEY_FILE: file }, () => null);
  };

  it('is read from its file', async () => {
    const { gateway } = await freshRoomServices();
    const file = join(dir, 'key');
    writeFileSync(file, `0x${'01'.repeat(32)}\n`);
    const registrar = loadRegistrar(
      { NODE_ENV: 'production', KNOMOSIS_REGISTRAR_KEY_FILE: file },
      () => gateway,
    );
    const account = await registrar.account();
    expect(account).not.toBeNull();
    expect(await registrar.account()).toBe(account);
  });

  it('stops the start when the file is no key, without repeating what it holds', () => {
    const secret = '01'.repeat(32);
    expect(() => load(secret)).toThrow('does not hold');
    try {
      load(secret);
    } catch (error) {
      expect(String(error)).not.toContain(secret);
    }
  });

  it('is absent in production without a file, and no role is written', async () => {
    const registrar = loadRegistrar({ NODE_ENV: 'production' }, () => null);
    expect(await registrar.account()).toBeNull();
    expect(await registrar.setRole({ room: '1', actor: '1', member: true })).toBe('unavailable');
  });

  it('does not take one nonce for two roles', async () => {
    const room = await openedRoom();
    // The gateway's reads can be behind what it has accepted.
    const { getAccountByAddress } = room.gateway;
    const stale = new Map<string, Awaited<ReturnType<typeof getAccountByAddress>>>();
    room.gateway.getAccountByAddress = async (address) => {
      const read = stale.get(address) ?? (await getAccountByAddress.call(room.gateway, address));
      stale.set(address, read);
      return read;
    };
    const roles = await Promise.all(
      ['501', '502', '503'].map((actor) =>
        room.treasury.registrar.setRole({ room: room.record.ledgerRoom, actor, member: true }),
      ),
    );
    expect(roles).toEqual(['accepted', 'accepted', 'accepted']);
  });
});
