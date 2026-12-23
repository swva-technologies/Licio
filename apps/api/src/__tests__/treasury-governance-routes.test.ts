// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M route surface over the in-process Hono app with real sessions: the
// governance profile, charters, law-pack registration/adoption, attestations,
// freeze/pause, the EXTENDED readiness + full mode-transition machine, the
// real-asset treasury + payment intents, and the accounting export.

import { ledgerTreasuryAccount } from '@licio/shared';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createInMemoryAiGovernanceServices,
  setAiGovernanceServices,
} from '../ai-governance/services.js';
import { buildSessionCookie, createSession } from '../identity/sessions.js';
import { storeKnomosisConfigValue } from '../knomosis/config.js';
import { createV1Routes } from '../routes/v1.js';
import { resetTreasuryServicesForTests } from '../treasury/services.js';
import { syncVoters } from '../treasury/voters.js';
import { seedUserWithSession } from './event-test-helpers.js';
import { LOCAL_DEPLOYMENT, resetKnomosisFixture } from './knomosis-test-helpers.js';
import {
  attachedTreasury,
  endDiscussion,
  freshRoomServices,
  linkWallet,
  openedRoom,
  type Person,
  person,
  propose,
  ROOM,
  type RoomFixture,
  readyRoom,
  SECTIONS,
  take,
} from './treasury-test-helpers.js';

function app() {
  return new Hono().route('/v1', createV1Routes());
}
async function req(method: string, path: string, cookie: string, body?: unknown) {
  return app().request(
    new Request(`http://localhost/v1${path}`, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );
}

const LAW_PACK = {
  lawPackId: 'placeholder',
  version: '1.0.0',
  allowedProposalTypes: ['capped_grant'],
  permittedCapabilities: ['treasury.grant'],
  treasury: {
    caps: [
      { category: 'grant', perActionMax: '1000', perWindowMax: '5000', windowSeconds: 86_400 },
    ],
    minIntervalSeconds: 0,
    timelockSeconds: 0,
    materialThreshold: '100000',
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
};

/** A room whose members are everybody, and whose stewards are too unless told not. */
async function wsmFixture(options: { steward?: boolean } = {}): Promise<RoomFixture> {
  const fixture = await freshRoomServices({ mode: 'simulated' });
  const rooms = {
    ...fixture.treasury.rooms,
    isMember: async () => true,
    isSteward: async () => options.steward !== false,
  };
  fixture.knomosis.rooms = rooms;
  fixture.treasury.rooms = rooms;
  return fixture;
}

/** A signed-in member of the room, with a linked wallet of their own. */
async function memberOf(room: RoomFixture): Promise<Person & { cookie: string }> {
  const { userId, cookie } = await seedUserWithSession(room.identity);
  const who = { ...person(6), userId };
  room.members.add(userId);
  await linkWallet(room.treasury, who);
  return { ...who, cookie };
}

const LIMITS = {
  perUserPerPeriod: '1000000',
  perRoomPerPeriod: '10000000',
  perDepositMax: '500000',
  periodSeconds: 86_400,
};

const DEPOSIT_LIMITS = {
  per_user_per_period: '1000000',
  per_room_per_period: '10000000',
  per_deposit_max: '500000',
  period_seconds: 86_400,
};

const codeOf = async (res: Response): Promise<string> =>
  ((await res.json()) as { error: { code: string } }).error.code;

afterEach(() => {
  resetTreasuryServicesForTests();
  resetKnomosisFixture();
});

describe('WS-M charters + law-packs + profile', () => {
  it('publishes a charter, registers + adopts a law-pack, and serves the profile', async () => {
    const fixture = await wsmFixture();
    const { cookie } = await seedUserWithSession(fixture.identity, { steward: true });

    const charter = await req('POST', `/rooms/${ROOM}/governance/charter`, cookie, {
      sections: SECTIONS,
    });
    expect(charter.status).toBe(201);
    const charterBody = (await charter.json()) as { content_hash: string };
    expect(charterBody.content_hash).toMatch(/^0x[0-9a-f]{64}$/);

    const registered = await req('POST', `/rooms/${ROOM}/governance/law-packs/wsm`, cookie, {
      document: LAW_PACK,
      fixtures: null,
    });
    expect(registered.status).toBe(201);
    const packBody = (await registered.json()) as { law_pack_id: string; hash_commitment: string };
    expect(packBody.hash_commitment).toMatch(/^[0-9a-f]{64}$/);

    const adopted = await req(
      'POST',
      `/rooms/${ROOM}/governance/law-packs/${packBody.law_pack_id}/adopt`,
      cookie,
    );
    expect(adopted.status).toBe(200);

    const history = await req('GET', `/rooms/${ROOM}/governance/law-packs/history`, cookie);
    expect(history.status).toBe(200);
    const historyBody = (await history.json()) as { versions: { published: boolean }[] };
    expect(historyBody.versions[0]?.published).toBe(true);

    const profile = await req('GET', `/rooms/${ROOM}/governance/profile`, cookie);
    expect(profile.status).toBe(200);
    const profileBody = (await profile.json()) as {
      profile: { law_pack_id: string | null; freeze_state: string };
    };
    expect(profileBody.profile.law_pack_id).toBe(packBody.law_pack_id);
    expect(profileBody.profile.freeze_state).toBe('active');
  });

  it('validates law-packs without publishing (dry run)', async () => {
    const fixture = await wsmFixture();
    const { cookie } = await seedUserWithSession(fixture.identity);
    const res = await req('POST', `/rooms/${ROOM}/governance/law-packs/validate`, cookie, {
      document: { ...LAW_PACK, disallowedProposalTypes: ['capped_grant'] },
      fixtures: null,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { structural_problems: unknown[] };
    expect(body.structural_problems.length).toBeGreaterThan(0);
  });
});

describe('WS-M readiness + mode transitions (extended)', () => {
  it('serves the per-item checklist with requiredFor semantics', async () => {
    const fixture = await wsmFixture();
    const { cookie } = await seedUserWithSession(fixture.identity, { steward: true });
    const res = await req('GET', `/rooms/${ROOM}/governance/readiness?target_mode=testnet`, cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      target_mode: string;
      ready: boolean;
      items: { requirement: string; status: string; required_for: string[] }[];
    };
    expect(body.target_mode).toBe('testnet');
    expect(body.ready).toBe(false);
    const audit = body.items.find((i) => i.requirement === 'external_audit_passed');
    expect(audit?.required_for).toEqual(['mature_production']);
  });

  it('supports the rollback edge simulated → ordinary (WS-M.1.1b)', async () => {
    const fixture = await wsmFixture();
    const { cookie } = await seedUserWithSession(fixture.identity, { steward: true });
    const res = await req('POST', `/rooms/${ROOM}/governance/mode`, cookie, {
      target_mode: 'ordinary',
      reason: 'winding governance down',
    });
    expect(res.status).toBe(200);
    expect(fixture.mode.value).toBe('ordinary');
  });

  it('rejects mode skips through the full edge table', async () => {
    const fixture = await wsmFixture();
    const { cookie } = await seedUserWithSession(fixture.identity, { steward: true });
    const res = await req('POST', `/rooms/${ROOM}/governance/mode`, cookie, {
      target_mode: 'mature_production',
      reason: 'skipping ahead',
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('transition_not_permitted');
  });
});

describe('WS-M freeze + attestations', () => {
  it('a steward can freeze but not unfreeze; the profile reflects it', async () => {
    const fixture = await wsmFixture();
    const { cookie } = await seedUserWithSession(fixture.identity, { steward: true });
    const freeze = await req('POST', `/rooms/${ROOM}/governance/freeze`, cookie, {
      action: 'freeze',
      scope: 'room',
      source: 'steward',
      reason: 'Anomalous treasury activity under review.',
    });
    expect(freeze.status).toBe(200);
    expect(((await freeze.json()) as { freeze_state: string }).freeze_state).toBe('frozen');
    const unfreeze = await req('POST', `/rooms/${ROOM}/governance/freeze`, cookie, {
      action: 'unfreeze',
      scope: 'room',
      source: 'steward',
      reason: 'All clear.',
    });
    expect(unfreeze.status).toBe(403);
  });

  it('safety-override attestations are steward-recordable; external audit is platform-only', async () => {
    const fixture = await wsmFixture();
    const { cookie } = await seedUserWithSession(fixture.identity, { steward: true });
    expect(
      (
        await req('POST', `/rooms/${ROOM}/governance/attestations`, cookie, {
          item: 'safety_override_acknowledged',
          note: 'Platform-moderation supremacy acknowledged by the stewards.',
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await req('POST', `/rooms/${ROOM}/governance/attestations`, cookie, {
          item: 'external_audit_passed',
          note: 'Self-certifying our own audit.',
        })
      ).status,
    ).toBe(403);
  });
});

describe('WS-M treasury + payment intents', () => {
  it('opens the room on the ledger, attaches it, and takes idempotent deposits', async () => {
    const room = await readyRoom();
    const steward = await memberOf(room);
    room.stewards.add(steward.userId);
    const drafted = await req('POST', `/rooms/${ROOM}/governance/actions/draft`, steward.cookie, {
      action_type: 'room_open',
      deployment_id: LOCAL_DEPLOYMENT.deployment_id,
      actor: steward.address,
      proposal_id: null,
      choice: null,
      exit_address: `0x${'ee'.repeat(20)}`,
    });
    expect(drafted.status).toBe(200);
    const { message } = (await drafted.json()) as { message: Record<string, string> };
    await take(room, 'room_open', message);

    const created = await req('POST', `/rooms/${ROOM}/treasury`, steward.cookie, {
      deployment_id: LOCAL_DEPLOYMENT.deployment_id,
      ledger_room: message['ledgerRoom'],
      accepted_assets: ['USDC'],
      deposit_limits: DEPOSIT_LIMITS,
    });
    expect(created.status).toBe(201);

    const dashboard = await req('GET', `/rooms/${ROOM}/treasury/dashboard`, steward.cookie);
    expect(dashboard.status).toBe(200);
    expect(await dashboard.json()).toMatchObject({
      treasury: {
        treasury_account: ledgerTreasuryAccount(message['ledgerRoom'] ?? ''),
        reconciliation_state: 'pending',
      },
    });

    const deposit = {
      target_type: 'treasury_deposit',
      target_id: ROOM,
      asset: 'USDC',
      amount: '1000',
      idempotency_key: crypto.randomUUID(),
    };
    const intents = (body: Record<string, unknown>) =>
      req('POST', `/rooms/${ROOM}/treasury/payment-intents`, steward.cookie, body);
    expect((await intents(deposit)).status).toBe(201);
    const replay = await intents(deposit);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ existing: true });
    // Only money paid IN has an intent.
    expect((await intents({ ...deposit, target_type: 'grant_payout' })).status).toBe(400);
  });

  it('puts a member on the list of voters, lets them vote, and lets them leave', async () => {
    const room = await openedRoom();
    const member = await memberOf(room);
    const voter = `/rooms/${ROOM}/governance/voter`;
    const standing = async (res: Response) =>
      ((await res.json()) as { registration: unknown }).registration;
    expect(await standing(await req('GET', voter, member.cookie))).toEqual({
      state: 'none',
      ineligible_reason: null,
    });

    const { proposalId } = await propose(room);
    endDiscussion(room);
    const draft = (action_type: string, choice: string | null = null) =>
      req('POST', `/rooms/${ROOM}/governance/actions/draft`, member.cookie, {
        action_type,
        deployment_id: LOCAL_DEPLOYMENT.deployment_id,
        actor: member.address,
        proposal_id: proposalId,
        choice,
        exit_address: null,
      });
    expect((await draft('payout_proposal')).status).toBe(409); // no voter yet

    const ask = { wallet_account_id: member.walletAccountId, actor: member.address };
    expect((await req('POST', voter, member.cookie, ask)).status).toBe(400); // not told it is public
    const asked = await req('POST', voter, member.cookie, { ...ask, accepts_public_record: true });
    expect(asked.status).toBe(202);
    expect(await standing(asked)).toMatchObject({ state: 'registering' });
    await syncVoters(room.treasury, (error) => {
      throw error;
    });
    expect(await standing(await req('GET', voter, member.cookie))).toMatchObject({
      state: 'registered',
    });

    room.pass(360_000);
    for (const [action, choice] of [
      ['payout_proposal', null],
      ['proposal_vote', 'approve'],
    ] as const) {
      const drafted = await draft(action, choice);
      expect(drafted.status).toBe(200);
      const { message } = (await drafted.json()) as { message: Record<string, string> };
      await take(room, action, message);
    }
    const detail = await req(
      'GET',
      `/rooms/${ROOM}/governance/proposals/${proposalId}`,
      member.cookie,
    );
    expect(await detail.json()).toMatchObject({ proposal: { state: 'voting' } });

    expect(await standing(await req('DELETE', voter, member.cookie))).toMatchObject({
      state: 'leaving',
    });
  });

  it('hides the list of voters from a stranger, and holds a draft to an adult', async () => {
    const room = await openedRoom();
    const stranger = await seedUserWithSession(room.identity);
    const voter = `/rooms/${ROOM}/governance/voter`;
    const ask = {
      wallet_account_id: crypto.randomUUID(),
      actor: person(7).address,
      accepts_public_record: true,
    };
    expect((await req('GET', voter, stranger.cookie)).status).toBe(404);
    expect((await req('POST', voter, stranger.cookie, ask)).status).toBe(404);

    const member = await memberOf(room);
    await room.identity.store.updateUser(member.userId, { ageBand: 'teen_16_17' });
    expect(await codeOf(await req('POST', voter, member.cookie, ask))).toBe('adult_required');
    const drafted = await req('POST', `/rooms/${ROOM}/governance/actions/draft`, member.cookie, {
      action_type: 'proposal_vote',
      deployment_id: LOCAL_DEPLOYMENT.deployment_id,
      actor: member.address,
      proposal_id: crypto.randomUUID(),
      choice: 'approve',
      exit_address: null,
    });
    expect(await codeOf(drafted)).toBe('adult_required');
  });

  it('governed rooms change charters via proposal, never the direct route (W10 review)', async () => {
    const fixture = await wsmFixture();
    fixture.mode.value = 'testnet';
    const { cookie } = await seedUserWithSession(fixture.identity, { steward: true });
    const res = await req('POST', `/rooms/${ROOM}/governance/charter`, cookie, {
      sections: SECTIONS,
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('proposal_required');
  });

  it('serves a real room’s proposals in their own shape, in the tab and one by one', async () => {
    const room = await openedRoom({
      pack: {
        actionBudgetRules: {
          costs: { proposal_submission: 5 },
          refill: { periodSeconds: 86_400, units: 5, max: 10 },
        },
      },
    });
    const { cookie } = await memberOf(room);
    const { proposalId, ...row } = await propose(room);
    // A leftover SIMULATED practice row stays OFF the list.
    await room.treasury.proposals.insert({
      ...row,
      proposalId: crypto.randomUUID(),
      asset: 'SIM-USD',
      simulationMode: true,
      ledgerNumber: null,
      ledgerEffect: null,
    });
    const tab = await req('GET', `/rooms/${ROOM}/governance`, cookie);
    expect(tab.status).toBe(200);
    expect(await tab.json()).toMatchObject({
      active_proposals: [],
      active_production_proposals: [
        { proposal_id: proposalId, asset: 'USDC', state: 'deliberating' },
      ],
    });
    const list = await req('GET', `/rooms/${ROOM}/governance/proposals`, cookie);
    expect(await list.json()).toMatchObject({
      proposals: [{ proposal_id: proposalId }],
      proposal_budget: { cost: 5, available_units: 10 },
    });
    const detail = await req('GET', `/rooms/${ROOM}/governance/proposals/${proposalId}`, cookie);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      proposal: {
        proposal_id: proposalId,
        state: 'deliberating',
        vote: null,
        opened_elsewhere: false,
        viewer_conflicted: false,
        law_pack_version_id: row.lawPackVersionId,
      },
    });
  });

  it('real-asset mode transitions are adult-gated (W12 review)', async () => {
    const fixture = await wsmFixture();
    const { cookie, userId } = await seedUserWithSession(fixture.identity, { steward: true });
    await fixture.identity.store.updateUser(userId, { ageBand: 'teen_16_17' });
    const res = await req('POST', `/rooms/${ROOM}/governance/mode`, cookie, {
      target_mode: 'testnet',
      reason: 'graduating',
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('adult_required');
  });

  it('challenge resolution is verified+adult gated (W14)', async () => {
    const fixture = await wsmFixture();
    fixture.mode.value = 'testnet';
    const { cookie, userId } = await seedUserWithSession(fixture.identity, { steward: true });
    await fixture.identity.store.updateUser(userId, { ageBand: 'teen_16_17' });
    // Resolution clears the LAST execution blocker on a real-asset proposal —
    // a teen steward must not open the door another steward walks through.
    const res = await req(
      'POST',
      `/rooms/${ROOM}/governance/challenges/${crypto.randomUUID()}/resolve`,
      cookie,
      { resolution: 'dismissed', resolution_note: 'Should never reach the service.' },
    );
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('adult_required');
  });

  it('production proposal creation is adult-gated (W9 review)', async () => {
    const fixture = await wsmFixture();
    fixture.mode.value = 'testnet';
    const { cookie, userId } = await seedUserWithSession(fixture.identity, { steward: true });
    await fixture.identity.store.updateUser(userId, { ageBand: 'teen_16_17' });
    const res = await req('POST', `/rooms/${ROOM}/governance/proposals`, cookie, {
      proposal_type: 'capped_grant',
      title: 'Teen spend attempt',
      plain_language_summary: 'Should never reach the service.',
      category: 'grant',
      requested_amount: '100',
      asset: 'USDC',
      recipient_ref: 'coop:alpha',
      conflict_disclosures: 'None.',
      risk_assessment: 'Low.',
      requested_action: { kind: 'grant' },
      expected_deliverable: 'None.',
      idempotency_key: crypto.randomUUID(),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('adult_required');
  });

  it('serves the §24.5 ADVISORIES attached to a proposal, and 404s a cross-room id', async () => {
    // The advisory pipeline produced concrete findings (proposer-is-recipient,
    // scam-associated language) that the production caller discarded: no store,
    // no route, no reader.  Advice nobody can open is not restraint, it is
    // absence — so this is the surface that makes "advisory" mean something.
    const fixture = await openedRoom();
    const { userId, cookie } = await memberOf(fixture);
    fixture.stewards.add(userId);
    const ai = createInMemoryAiGovernanceServices(fixture.events, { now: () => Date.now() });
    setAiGovernanceServices(ai);
    const proposal = await propose(fixture);
    const { proposalId } = proposal;
    await ai.governanceAdvisories.put({
      advisory_id: `gadv-${crypto.randomUUID()}`,
      proposal_ref: proposalId,
      kind: 'scam_pattern',
      detail: 'Scam-associated language detected ("guaranteed returns") — a steward decides.',
      advisory_only: true,
      output_id: `aiout-${crypto.randomUUID()}`,
      generated_at: new Date().toISOString(),
    });
    const res = await req(
      'GET',
      `/rooms/${ROOM}/governance/proposals/${proposalId}/advisories`,
      cookie,
    );
    expect(res.status).toBe(200);
    // …and a NON-steward member of the same room gets a 404, not the findings.
    // `simGate(..., false)` asks whether the caller may READ the room, which in
    // a public production room is every authenticated account — and a COI flag
    // naming the proposer, or a scam-pattern hit on their wording, is decision
    // support for the room's decision-makers, not a disclosure to the
    // proposer's audience.
    const member = await seedUserWithSession(fixture.identity);
    fixture.members.add(member.userId);
    expect(
      (
        await req(
          'GET',
          `/rooms/${ROOM}/governance/proposals/${proposalId}/advisories`,
          member.cookie,
        )
      ).status,
    ).toBe(404);
    const body = (await res.json()) as {
      advisories: { kind: string; advisory_only: boolean }[];
    };
    expect(body.advisories).toHaveLength(1);
    expect(body.advisories[0]?.kind).toBe('scam_pattern');
    // Pinned true by the schema: this endpoint informs a decision, never gates one.
    expect(body.advisories[0]?.advisory_only).toBe(true);

    // A proposal id from another room is a 404, not a 403 — an outsider learns
    // nothing about which proposals exist elsewhere.
    const foreignId = crypto.randomUUID();
    await fixture.treasury.proposals.insert({
      ...proposal,
      proposalId: foreignId,
      roomId: crypto.randomUUID(),
    });
    expect(
      (await req('GET', `/rooms/${ROOM}/governance/proposals/${foreignId}/advisories`, cookie))
        .status,
    ).toBe(404);
  });

  it('a stranger cannot advance someone else’s payment intent (PR #144 review)', async () => {
    const fixture = await wsmFixture({ steward: false });
    const owner = await seedUserWithSession(fixture.identity, { handle: 'intent_owner' });
    const stranger = await seedUserWithSession(fixture.identity, { handle: 'intent_stranger' });
    // Provision via the container directly (the fixture's rooms port treats
    // everyone as a member but NOT a steward here).
    await attachedTreasury(fixture.treasury, { depositLimits: LIMITS });
    const created = await req('POST', `/rooms/${ROOM}/treasury/payment-intents`, owner.cookie, {
      target_type: 'treasury_deposit',
      target_id: ROOM,
      asset: 'USDC',
      amount: '1000',
      idempotency_key: crypto.randomUUID(),
    });
    expect(created.status).toBe(201);
    const intentId = ((await created.json()) as { payment_intent_id: string }).payment_intent_id;

    // The stranger (member, not owner, not steward) cannot drive the lifecycle…
    const foreign = await req(
      'POST',
      `/rooms/${ROOM}/treasury/payment-intents/${intentId}/advance`,
      stranger.cookie,
      { step: 'preflight' },
    );
    expect(foreign.status).toBe(404);
    // …and a room mismatch 404s even for the owner.
    const wrongRoom = await req(
      'POST',
      `/rooms/${crypto.randomUUID()}/treasury/payment-intents/${intentId}/advance`,
      owner.cookie,
      { step: 'preflight' },
    );
    expect(wrongRoom.status).toBe(404);
    // The owner still advances it.
    const owned = await req(
      'POST',
      `/rooms/${ROOM}/treasury/payment-intents/${intentId}/advance`,
      owner.cookie,
      { step: 'preflight' },
    );
    expect(owned.status).toBe(200);
  });

  it('the ATTACH step bypasses the crypto gate; a mint step does not (bookkeeping vs. authorization)', async () => {
    const fixture = await wsmFixture();
    const owner = await seedUserWithSession(fixture.identity, { handle: 'attach_owner' });
    await attachedTreasury(fixture.treasury, { depositLimits: LIMITS });
    const created = await req('POST', `/rooms/${ROOM}/treasury/payment-intents`, owner.cookie, {
      target_type: 'treasury_deposit',
      target_id: ROOM,
      asset: 'USDC',
      amount: '1000',
      idempotency_key: crypto.randomUUID(),
    });
    expect(created.status).toBe(201);
    const intentId = ((await created.json()) as { payment_intent_id: string }).payment_intent_id;
    // Crypto is disabled AFTER the intent exists (an operator pausing between
    // submit and the client's attach call).
    await storeKnomosisConfigValue(fixture.knomosis.configStore, 'cryptoEnabled', false);
    await fixture.knomosis.reloadConfig();
    // A MINT step (preflight) is blocked by the crypto gate…
    const pf = await req(
      'POST',
      `/rooms/${ROOM}/treasury/payment-intents/${intentId}/advance`,
      owner.cookie,
      { step: 'preflight' },
    );
    expect(pf.status).toBe(503);
    expect(((await pf.json()) as { error: { code: string } }).error.code).toBe('crypto_disabled');
    // …but the ATTACH (signed + action_record_id) is BOOKKEEPING for money the
    // WS-L submit already placed on chain, so it bypasses the mint-only gate: it
    // reaches attachIntentSubmission (which 404s an unknown action id here), and
    // is NEVER refused crypto_disabled.
    const attach = await req(
      'POST',
      `/rooms/${ROOM}/treasury/payment-intents/${intentId}/advance`,
      owner.cookie,
      { step: 'signed', action_record_id: crypto.randomUUID() },
    );
    expect(attach.status).not.toBe(503);
  });

  it('staff cannot bootstrap WS-M state for a room the gate refuses (W15)', async () => {
    const fixture = await wsmFixture({ steward: false });
    // The port answers null for p2p and unknown rooms (WS-S §8): freeze,
    // pause, and attestations all CREATE profile/attestation state, so the
    // staff bypass must still resolve the room first.
    Object.assign(fixture.knomosis.rooms ?? {}, {
      roomGovernance: async () => null,
    });
    const staff = await seedUserWithSession(fixture.identity, { admin: true });
    const freeze = await req('POST', `/rooms/${ROOM}/governance/freeze`, staff.cookie, {
      action: 'freeze',
      scope: 'room',
      source: 'platform_security',
      reason: 'not a server room',
    });
    expect(freeze.status).toBe(404);
    const pause = await req('POST', `/rooms/${ROOM}/governance/pause`, staff.cookie, {
      deposits: true,
      reason: 'not a server room',
    });
    expect(pause.status).toBe(404);
    const attest = await req('POST', `/rooms/${ROOM}/governance/attestations`, staff.cookie, {
      item: 'external_audit_passed',
      note: 'not a server room',
    });
    expect(attest.status).toBe(404);
  });

  // STEWARD_ROLES.md: "`ROLE_INTEGRITY` owns the cross-room surface and can
  // `room-governance-freeze` / `treasury-freeze` any room's agent", with
  // treasury scope additionally "Requires counsel co-approval" (WS-A.1.2c).
  describe('cross-room freeze carries the doctrine capability', () => {
    it('refuses a cross-room TREASURY freeze — counsel co-approval is unprovable today', async () => {
      // Fail-closed, and deliberately so: proving a SECOND person consented needs
      // an authenticated approval bound to this room and reason, which does not
      // exist yet (tracked in docs/treasury/README.md).  Accepting a
      // client-named counsel id would have recorded an approval nobody gave.
      const fixture = await wsmFixture({ steward: false });
      const staff = await seedUserWithSession(fixture.identity, { admin: true });
      const res = await req('POST', `/rooms/${ROOM}/governance/freeze`, staff.cookie, {
        action: 'freeze',
        scope: 'treasury',
        source: 'platform_security',
        reason: 'suspected drain',
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'co_approval_required',
      );
    });

    it('ALLOWS a cross-room ROOM freeze, which cascades onto the treasury', async () => {
      // So the emergency capability is never stranded by the refusal above: a
      // room-scope freeze halts the treasury too (`freezeCascade`).
      const fixture = await wsmFixture({ steward: false });
      const staff = await seedUserWithSession(fixture.identity, { admin: true });
      const res = await req('POST', `/rooms/${ROOM}/governance/freeze`, staff.cookie, {
        action: 'freeze',
        scope: 'room',
        source: 'platform_security',
        reason: 'governance paused pending review',
      });
      expect(res.status).toBe(200);
    });

    it('does NOT demand co-approval to CLEAR a treasury hold', async () => {
      // Doctrine attaches co-approval to placing a hold; requiring it to lift one
      // could strand a room whose counsel is unavailable.  Reaching the domain
      // (`no_treasury` on this fixture) proves the gate let the unfreeze through.
      const fixture = await wsmFixture({ steward: false });
      const staff = await seedUserWithSession(fixture.identity, { admin: true });
      const res = await req('POST', `/rooms/${ROOM}/governance/freeze`, staff.cookie, {
        action: 'unfreeze',
        scope: 'treasury',
        source: 'platform_security',
        reason: 'investigation closed',
      });
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('no_treasury');
    });

    // The two grants are DISJOINT in the doctrine — ROLE_SAFETY holds `restrict`
    // and neither freeze; ROLE_INTEGRITY holds both freezes and not `restrict`.
    // Every test above seeds `admin`, which implicitly holds all five roles and
    // therefore cannot tell the two authorities apart.  These do.
    it('lets a ROLE_SAFETY operator (platform staff, no freeze grant) LIFT a hold', async () => {
      // `setGovernanceFreeze`'s contract is "only platform staff may UNFREEZE",
      // and platform staff IS the `restrict` capability.  Keying the precheck on
      // the freeze capability 404'd exactly this operator.
      const fixture = await wsmFixture({ steward: false });
      const safety = await seedUserWithSession(fixture.identity, {
        handle: 'safety_only',
        stewardRoles: ['ROLE_SAFETY'],
      });
      const res = await req('POST', `/rooms/${ROOM}/governance/freeze`, safety.cookie, {
        action: 'unfreeze',
        scope: 'treasury',
        source: 'platform_security',
        reason: 'investigation closed',
      });
      // Reaching the domain (`no_treasury` on this fixture) proves the route
      // gate let it through; a 404 `not_found` would be the regression.
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('no_treasury');
    });

    it('refuses that same operator a cross-room FREEZE — 403, not 404', async () => {
      // They have business on this endpoint (they lift holds), so the existence
      // check must not hide the room from them; PLACING a hold is the narrower
      // ROLE_INTEGRITY capability and is refused on its merits.
      const fixture = await wsmFixture({ steward: false });
      const safety = await seedUserWithSession(fixture.identity, {
        handle: 'safety_only_freeze',
        stewardRoles: ['ROLE_SAFETY'],
      });
      const res = await req('POST', `/rooms/${ROOM}/governance/freeze`, safety.cookie, {
        action: 'freeze',
        scope: 'room',
        source: 'platform_security',
        reason: 'not my capability',
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'insufficient_capability',
      );
    });

    it('lets a ROLE_INTEGRITY operator PLACE a hold under a platform source', async () => {
      // The action is a platform action even though this actor holds no
      // `restrict`, so it must be attributable to `platform_security` — writing
      // it down as `steward` would misattribute it in the audit record.
      const fixture = await wsmFixture({ steward: false });
      const integrity = await seedUserWithSession(fixture.identity, {
        handle: 'integrity_only',
        stewardRoles: ['ROLE_INTEGRITY'],
      });
      const placed = await req('POST', `/rooms/${ROOM}/governance/freeze`, integrity.cookie, {
        action: 'freeze',
        scope: 'room',
        source: 'platform_security',
        reason: 'governance paused pending review',
      });
      expect(placed.status).toBe(200);
    });

    // The `source` lands VERBATIM in the hash-chained audit and is read later as
    // fact, so it has to be one the actor can actually speak for.  The domain's
    // check is one bit — "has platform authority?" — under which any holder
    // could record their own freeze as legal's, or as a machine's.
    it.each([
      ['legal', 'legal counsel'],
      ['trust_safety', 'the trust-and-safety role'],
      ['automated_monitoring', 'automated monitoring'],
    ])('refuses a ROLE_INTEGRITY actor the "%s" source', async (source, expected) => {
      const fixture = await wsmFixture({ steward: false });
      const integrity = await seedUserWithSession(fixture.identity, {
        handle: `integrity_${source}`,
        stewardRoles: ['ROLE_INTEGRITY'],
      });
      const res = await req('POST', `/rooms/${ROOM}/governance/freeze`, integrity.cookie, {
        action: 'freeze',
        scope: 'room',
        source,
        reason: 'attribution check',
      });
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe('source_not_authorized');
      expect(body.error.message).toContain(expected);
    });

    it('ALLOWS the source the actor can speak for', async () => {
      // ROLE_INTEGRITY owns the cross-room freeze surface, so
      // `platform_security` is its own action to attribute.
      const fixture = await wsmFixture({ steward: false });
      const integrity = await seedUserWithSession(fixture.identity, {
        handle: 'integrity_own_source',
        stewardRoles: ['ROLE_INTEGRITY'],
      });
      const res = await req('POST', `/rooms/${ROOM}/governance/freeze`, integrity.cookie, {
        action: 'freeze',
        scope: 'room',
        source: 'platform_security',
        reason: 'governance paused pending review',
      });
      expect(res.status).toBe(200);
    });

    it('tells a platform operator to STEP UP MFA rather than that they lack authority', async () => {
      // A ROLE_SAFETY operator who ALSO stewards this room holds `restrict` —
      // the release authority — but has not verified MFA on this session.  The
      // `ownSteward` branch skips every capability check, so the domain answered
      // `platform_review_required`: "only platform staff can lift a freeze", to
      // someone who IS platform staff, with a code the step-up path cannot act
      // on.  The actionable denial is `mfa_required`.
      const fixture = await wsmFixture({ steward: true });
      const seeded = await seedUserWithSession(fixture.identity, {
        handle: 'safety_steward_nomfa',
        stewardRoles: ['ROLE_SAFETY'],
      });
      // A session for the same account with MFA NOT verified.
      const unverified = await createSession(fixture.identity.sessions, {
        userId: seeded.userId,
        authMethod: 'webauthn',
        credentialRef: `cred-${seeded.userId}`,
        deviceLabel: 'test',
        rememberMe: false,
        mfaVerified: false,
      });
      const cookie = buildSessionCookie(unverified.token, unverified.maxAgeSec).split(
        ';',
      )[0] as string;
      const res = await req('POST', `/rooms/${ROOM}/governance/freeze`, cookie, {
        action: 'unfreeze',
        scope: 'room',
        source: 'platform_security',
        reason: 'review complete',
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('mfa_required');
    });

    it('does NOT let that operator lift it — releasing is `restrict`, a separate grant', async () => {
      // The domain's asymmetry is worth exactly as much as the set of accounts
      // that can release, so holding the cross-room FREEZE capability must not
      // imply it.  An integrity analyst halts any room; a safety/legal operator
      // is still required to let it go.
      const fixture = await wsmFixture({ steward: false });
      const integrity = await seedUserWithSession(fixture.identity, {
        handle: 'integrity_no_release',
        stewardRoles: ['ROLE_INTEGRITY'],
      });
      const res = await req('POST', `/rooms/${ROOM}/governance/freeze`, integrity.cookie, {
        action: 'unfreeze',
        scope: 'room',
        source: 'platform_security',
        reason: 'review complete',
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'platform_review_required',
      );
    });

    it('and a ROLE_SAFETY operator CAN lift what integrity placed', async () => {
      // The pair is the control: neither role can both halt a room and release
      // it, and nobody is stranded.
      const fixture = await wsmFixture({ steward: false });
      const integrity = await seedUserWithSession(fixture.identity, {
        handle: 'integrity_places',
        stewardRoles: ['ROLE_INTEGRITY'],
      });
      const safety = await seedUserWithSession(fixture.identity, {
        handle: 'safety_releases',
        stewardRoles: ['ROLE_SAFETY'],
      });
      const placed = await req('POST', `/rooms/${ROOM}/governance/freeze`, integrity.cookie, {
        action: 'freeze',
        scope: 'room',
        source: 'platform_security',
        reason: 'halted pending review',
      });
      expect(placed.status).toBe(200);
      const lifted = await req('POST', `/rooms/${ROOM}/governance/freeze`, safety.cookie, {
        action: 'unfreeze',
        scope: 'room',
        source: 'platform_security',
        reason: 'review complete',
      });
      expect(lifted.status).toBe(200);
      expect((await lifted.json()) as { freeze_state: string }).toMatchObject({
        freeze_state: 'active',
      });
    });

    it('refuses a cross-room actor claiming the `steward` source', async () => {
      // The source lands VERBATIM in the hash-chained audit record, so it has to
      // match who is acting: a platform enforcement action recorded as `steward`
      // would durably misattribute it to the community.  The other direction is
      // already gated by `actsWithPlatformAuthority` in the domain.
      const fixture = await wsmFixture({ steward: false });
      const integrity = await seedUserWithSession(fixture.identity, {
        handle: 'integrity_mislabel',
        stewardRoles: ['ROLE_INTEGRITY'],
      });
      const res = await req('POST', `/rooms/${ROOM}/governance/freeze`, integrity.cookie, {
        action: 'freeze',
        scope: 'room',
        source: 'steward',
        reason: 'not my label to claim',
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'source_not_authorized',
      );
    });

    it('refuses `steward` attribution on an UNFREEZE, even from the room steward', async () => {
      // Lifting is platform-only whoever asks, so `steward` is never a truthful
      // source for it — not even from an actor who genuinely stewards the room
      // and also holds platform staff, whose release exercises the PLATFORM
      // authority.  The source lands verbatim in the hash-chained audit.
      const fixture = await wsmFixture(); // every user stewards the room here
      const staff = await seedUserWithSession(fixture.identity, {
        handle: 'steward_and_staff',
        admin: true,
      });
      const res = await req('POST', `/rooms/${ROOM}/governance/freeze`, staff.cookie, {
        action: 'unfreeze',
        scope: 'room',
        source: 'steward',
        reason: 'not a community action',
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'source_not_authorized',
      );
    });

    it('404s a plain member rather than leaking that the room exists', async () => {
      const fixture = await wsmFixture({ steward: false });
      const { cookie } = await seedUserWithSession(fixture.identity, { handle: 'plain_one' });
      const res = await req('POST', `/rooms/${ROOM}/governance/freeze`, cookie, {
        action: 'freeze',
        scope: 'room',
        source: 'steward',
        reason: 'not mine to freeze',
      });
      expect(res.status).toBe(404);
    });

    it("leaves the room's OWN steward able to stop its treasury unaided", async () => {
      // ELECTED_ROOM_STEWARD is deliberately outside the platform ROLE_*
      // namespace; the cross-room rule governs acting on rooms you do NOT
      // steward.  Unfreeze still requires platform staff, so a room can stop its
      // own bleeding but never release itself.
      const fixture = await wsmFixture(); // every user is the room's steward here
      const { cookie } = await seedUserWithSession(fixture.identity, { handle: 'room_steward' });
      const res = await req('POST', `/rooms/${ROOM}/governance/freeze`, cookie, {
        action: 'freeze',
        scope: 'treasury',
        source: 'steward',
        reason: 'pausing while we investigate',
      });
      // Reaches the domain with no co-approver — the gate never fired.
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('no_treasury');
    });
  });

  it('platform staff reach the mode machine without room stewardship (PR #144 review)', async () => {
    const fixture = await wsmFixture({ steward: false });
    const staff = await seedUserWithSession(fixture.identity, { admin: true });
    // NOT a 404: the staff account passes the precheck and the edge table
    // answers (an unknown/simulated→simulated edge is a clean 409 here).
    const outcome = await req('POST', `/rooms/${ROOM}/governance/mode`, staff.cookie, {
      target_mode: 'simulated',
      reason: 'platform recovery drill',
    });
    expect(outcome.status).not.toBe(404);
    // A plain member still 404s (no steward oracle).
    const member = await seedUserWithSession(fixture.identity, { handle: 'plain_member' });
    const blocked = await req('POST', `/rooms/${ROOM}/governance/mode`, member.cookie, {
      target_mode: 'simulated',
      reason: 'not mine to move',
    });
    expect(blocked.status).toBe(404);
  });

  it('a frozen room cannot provision a treasury (PR #144 review)', async () => {
    const fixture = await wsmFixture();
    const { cookie } = await seedUserWithSession(fixture.identity, { steward: true });
    const frozen = await req('POST', `/rooms/${ROOM}/governance/freeze`, cookie, {
      action: 'freeze',
      scope: 'room',
      source: 'steward',
      reason: 'incident under review',
    });
    expect(frozen.status).toBe(200);
    const blocked = await req('POST', `/rooms/${ROOM}/treasury`, cookie, {
      deployment_id: LOCAL_DEPLOYMENT.deployment_id,
      ledger_room: '7',
      accepted_assets: ['USDC'],
      deposit_limits: DEPOSIT_LIMITS,
    });
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe(
      'governance_frozen',
    );
  });

  it('the accounting export is steward-gated and versioned', async () => {
    const fixture = await wsmFixture();
    const { cookie } = await seedUserWithSession(fixture.identity, { steward: true });
    await attachedTreasury(fixture.treasury);
    const res = await req(
      'GET',
      `/rooms/${ROOM}/treasury/export?period_start=2026-07-01T00:00:00.000Z&period_end=2026-08-01T00:00:00.000Z`,
      cookie,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { export_schema_version: number; rows: unknown[] };
    expect(body.export_schema_version).toBe(1);
  });

  it('the audit-chain verification endpoint reports a valid chain', async () => {
    const fixture = await wsmFixture();
    const { cookie } = await seedUserWithSession(fixture.identity, { steward: true });
    await req('POST', `/rooms/${ROOM}/governance/charter`, cookie, { sections: SECTIONS });
    const res = await req('GET', `/rooms/${ROOM}/governance/audit-chain`, cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { valid: boolean; chained_entries: number };
    expect(body.valid).toBe(true);
    expect(body.chained_entries).toBeGreaterThan(0);
  });
});
