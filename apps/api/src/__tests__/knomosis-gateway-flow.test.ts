// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.3.1-3.4 end-to-end over REAL crypto + the in-memory ledger: preflight
// (pipeline steps + fail-closed reasons + single-use token), submission (token
// binding, idempotency, one live action per ledger nonce, §23.5 state machine),
// lost verdicts, event ingestion driving an action to its settlement, the
// FAIL-CLOSED gap halt and rebuild, three-source reconciliation, and the
// treasury-expansion gate.

import type { KnomosisSignedActionType } from '@licio/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashFinancialWalletAddress } from '../identity/siwe.js';
import { purgeFinancialWalletData } from '../knomosis/data-rights.js';
import { type IngestDeps, ingestGatewayEvents } from '../knomosis/ingest.js';
import type { CompliancePort, RoomActionDraft } from '../knomosis/ports.js';
import {
  type PreflightDeps,
  type PreflightRequestInput,
  type RoomGovernancePort,
  runPreflight,
} from '../knomosis/preflight.js';
import { canExpandTreasury, reconcileDeployment } from '../knomosis/reconciliation.js';
import { runKnomosisTick } from '../knomosis/scheduler.js';
import type { KnomosisActionRecordEntity } from '../knomosis/stores.js';
import {
  reopenTakenBack,
  resubmitPendingActions,
  type SubmissionDeps,
  type SubmitActionInput,
  type SubmitActionOutcome,
  submitAction,
} from '../knomosis/submission.js';
import { seedUserWithSession } from './event-test-helpers.js';
import type { KnomosisFixture } from './knomosis-test-helpers.js';
import {
  actionRecord,
  depositMessage,
  freshKnomosisServices,
  LOCAL_DEPLOYMENT,
  NO_LIMITS,
  passPayout,
  resetKnomosisFixture,
  signedLedgerAction,
  TEST_TREASURY_ACCOUNT,
  testAccount,
  testAccount2,
  USDC,
} from './knomosis-test-helpers.js';

const ROOM = '33333333-3333-4333-8333-333333333333';
const DEPLOYMENT = LOCAL_DEPLOYMENT.deployment_id;
const CHAIN = LOCAL_DEPLOYMENT.chain_id;

const clearCompliance: CompliancePort = {
  screenAddress: async () => 'clear',
  fraudRisk: async () => 'normal',
  jurisdiction: async () => 'allowed',
  walletRisk: async () => ({ state: 'normal', explanation: 'cleared', nextStep: null }),
};

function room(
  mode: 'testnet' | 'frozen' = 'testnet',
  roles: { member?: boolean; steward?: boolean } = {},
): RoomGovernancePort {
  return {
    roomGovernance: async () => ({ mode, name: 'Test Room' }),
    isMember: async () => roles.member ?? true,
    isSteward: async () => roles.steward ?? false,
    contentVisibleToUser: async () => true,
  };
}

const bountyCap = (perActionMax: () => string) => ({
  treasuryBounds: async () => ({
    caps: [
      {
        category: 'bounty' as const,
        perActionMax: perActionMax(),
        perWindowMax: '100000000',
        windowSeconds: 3600,
      },
    ],
    minIntervalSeconds: 0,
    timelockSeconds: 0,
    materialThreshold: '100000000',
    requireCoiFor: [],
    investment: null,
  }),
});

interface Harness {
  fixture: KnomosisFixture;
  userId: string;
  walletAccountId: string;
  deps: PreflightDeps & SubmissionDeps;
  ingestDeps: IngestDeps;
  notified: string[];
  alerts: string[];
}

interface SetupOptions {
  risk?: 'pending' | 'normal' | 'high';
  rooms?: RoomGovernancePort;
  compliance?: Partial<CompliancePort>;
}

/** A member with a linked wallet, in a room with a treasury on the ledger. */
async function setup(options: SetupOptions = {}): Promise<Harness> {
  const fixture = await freshKnomosisServices();
  const { userId } = await seedUserWithSession(fixture.identity);
  const s = fixture.knomosis;
  s.rooms = options.rooms ?? room();
  if (options.compliance) s.compliance = { ...s.compliance, ...options.compliance };
  const walletAccountId = s.uuid();
  await s.wallets.insert({
    walletAccountId,
    userId,
    addressHashHex: hashFinancialWalletAddress(s.masterSecret, testAccount.address.toLowerCase()),
    addressTruncated: '0x1234…5678',
    chainId: CHAIN,
    walletType: 'eoa',
    unlinkState: 'active',
    riskState: options.risk ?? 'normal',
    label: null,
    linkedAt: new Date().toISOString(),
    lastUsedAt: null,
    unlinkRequestedAt: null,
    unlinkFinalizeAfter: null,
    unlinkedAt: null,
  });
  const alerts: string[] = [];
  s.alert = (event) => alerts.push(event);
  const notified: string[] = [];
  const deps = Object.assign(Object.create(s) as typeof s, {
    rooms: {
      roomGovernance: (id: string) => (s.rooms as RoomGovernancePort).roomGovernance(id),
      isMember: (id: string, u: string) => (s.rooms as RoomGovernancePort).isMember(id, u),
      isSteward: (id: string, u: string) => (s.rooms as RoomGovernancePort).isSteward(id, u),
      contentVisibleToUser: async () => true,
    },
    regionForUser: (id: string) => s.regionResolver.regionForUser(id),
  });
  const ingestDeps = Object.assign(Object.create(s) as typeof s, {
    notifyActor: async (_user: string, _id: string, state: string) => {
      notified.push(state);
    },
  });
  return { fixture, userId, walletAccountId, deps, ingestDeps, notified, alerts };
}

type Signed = PreflightRequestInput & { actionType: KnomosisSignedActionType };

/** A signed deposit; `overrides` are signed too. */
async function deposit(h: Harness, overrides: Record<string, string> = {}): Promise<Signed> {
  const message = await depositMessage(h.fixture.gateway, overrides);
  return {
    userId: h.userId,
    actionType: 'treasury_deposit',
    roomId: ROOM,
    deploymentId: DEPLOYMENT,
    walletAccountId: h.walletAccountId,
    typedDataMessage: message,
    signature: await signedLedgerAction('treasury_deposit', message),
  };
}

const roomSays = (h: Harness, draft: RoomActionDraft): void => {
  h.fixture.knomosis.roomLedger = { draft: async () => draft, onEvent: async () => {} };
};

/** The signed end of a deal, which names no amount of its own. */
async function dealClosing(h: Harness): Promise<Signed> {
  const { treasuryId: _t, amount: _a, asset, ...common } = await depositMessage(h.fixture.gateway);
  const message = {
    ...common,
    asset: asset ?? '',
    proposalId: '55555555-5555-4555-8555-555555555555',
    ledgerProposal: '0',
    pool: '1',
    recipient: testAccount2.address,
    recipientAccount: '4',
    appellant: '4',
    appellantAddress: testAccount2.address,
    toPayer: '0',
    toPayee: '5000',
    toAppellant: '0',
  };
  roomSays(h, { ok: true, message });
  return {
    ...(await deposit(h)),
    actionType: 'deal_close',
    typedDataMessage: message,
    signature: await signedLedgerAction('deal_close', message),
  };
}

/** A signed contribution to a bounty. */
async function bounty(h: Harness, amount: string): Promise<Signed> {
  const { treasuryId: _, ...common } = await depositMessage(h.fixture.gateway, { amount });
  const message = { ...common, bountyId: '55555555-5555-4555-8555-555555555555' };
  return {
    ...(await deposit(h)),
    actionType: 'bounty_contribution',
    typedDataMessage: message,
    signature: await signedLedgerAction('bounty_contribution', message),
  };
}

/** A signed payout of ledger proposal 0 to the second test account, while the
 *  room says that this is what its member may sign. */
async function payout(h: Harness): Promise<Signed> {
  const { treasuryId: _, ...common } = await depositMessage(h.fixture.gateway, { amount: '5000' });
  const paid = await h.fixture.gateway.getAccountByAddress(testAccount2.address);
  if (paid.kind !== 'ok') throw new Error('no recipient account');
  const message = {
    ...common,
    proposalId: '55555555-5555-4555-8555-555555555555',
    ledgerProposal: '0',
    recipient: testAccount2.address,
    recipientAccount: paid.value.actorId,
  };
  roomSays(h, { ok: true, message });
  return {
    ...(await deposit(h)),
    actionType: 'grant_payout',
    typedDataMessage: message,
    signature: await signedLedgerAction('grant_payout', message),
  };
}

async function preflighted(h: Harness, request: Signed): Promise<SubmitActionInput> {
  const pre = await runPreflight(h.deps, request);
  if (pre.result !== 'pass') throw new Error(`preflight failed: ${JSON.stringify(pre)}`);
  return {
    ...request,
    preflightToken: pre.preflight_token,
    idempotencyKey: crypto.randomUUID(),
  };
}

async function submitted(h: Harness, request: Signed): Promise<KnomosisActionRecordEntity> {
  const outcome = await submitAction(h.deps, await preflighted(h, request));
  if (!outcome.ok) throw new Error(`submit failed: ${JSON.stringify(outcome)}`);
  return stored(h, outcome.actionRecordId);
}

async function stored(h: Harness, id: string): Promise<KnomosisActionRecordEntity> {
  const record = await h.fixture.knomosis.actions.getById(id);
  if (record === null) throw new Error('no such record');
  return record;
}

const ingest = (h: Harness, limit?: number) =>
  ingestGatewayEvents(h.ingestDeps, DEPLOYMENT, CHAIN, limit);

const refusal = (outcome: SubmitActionOutcome): string | null => (outcome.ok ? null : outcome.code);

afterEach(() => resetKnomosisFixture());

describe('WS-L.3.1 preflight pipeline', () => {
  it('passes a valid deposit and mints a single-use token bound to the hash', async () => {
    const h = await setup();
    const result = await runPreflight(h.deps, await deposit(h));
    expect(result).toMatchObject({
      result: 'pass',
      preflight_token: expect.stringMatching(/.+/),
      typed_data_hash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
      // The human summary and machine payload are paired by hash (§23.5).
      summary_payload_hash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
      human_summary:
        'Contribute to the room treasury of 1 USDC in room "Test Room" (account 100, nonce 0)',
      high_value_step_up_required: false,
    });
  });

  it('flags a high-value amount as requiring a fresh step-up, driven by the threshold (WS-L.2.6e)', async () => {
    const h = await setup();
    const config = h.fixture.knomosis.config();
    const flagged = async (highValueThresholdMinorUnits: string) => {
      const deps = { ...h.deps, ...h.fixture.knomosis, rooms: h.deps.rooms };
      const result = await runPreflight(
        {
          ...deps,
          regionForUser: h.deps.regionForUser,
          config: () => ({ ...config, highValueThresholdMinorUnits }),
        },
        await deposit(h),
      );
      return result.result === 'pass' && result.high_value_step_up_required;
    };
    expect(await flagged('100000000')).toBe(false);
    expect(await flagged('1')).toBe(true);
  });

  // Each row is one gate, tried by a request that passes all the others.
  it.each<[string, SetupOptions, Partial<PreflightRequestInput>, string]>([
    ['an unregistered action type', {}, { actionType: 'pay_to_rank' }, 'ACTION_TYPE_UNKNOWN'],
    ['a frozen room', { rooms: room('frozen') }, {}, 'GOVERNANCE_FROZEN'],
    ['a non-member', { rooms: room('testnet', { member: false }) }, {}, 'ROLE_INSUFFICIENT'],
    ['a wallet never screened', { risk: 'pending' }, {}, 'RISK_BLOCKED'],
    [
      'a sanctioned counterparty',
      { compliance: { screenAddress: async () => 'blocked' } },
      {},
      'SANCTIONS_BLOCKED',
    ],
    ['a fraud signal', { compliance: { fraudRisk: async () => 'blocked' } }, {}, 'FRAUD_RISK'],
    [
      'a blocked region',
      { compliance: { jurisdiction: async () => 'blocked' } },
      {},
      'JURISDICTION_BLOCKED',
    ],
    ['another deployment', {}, { deploymentId: crypto.randomUUID() }, 'DEPLOYMENT_UNKNOWN'],
    ['someone else’s wallet', {}, { userId: crypto.randomUUID() }, 'WALLET_NOT_ACTIVE'],
  ])('refuses %s', async (_name, options, change, code) => {
    const h = await setup(options);
    const result = await runPreflight(h.deps, { ...(await deposit(h)), ...change });
    expect(result).toMatchObject({ result: 'fail', reason_code: code });
  });

  // Signed as they stand: what is refused is what the message says.
  it.each([
    ['a spent nonce', { nonce: '7' }, 'NONCE_REUSED', 'role_permission'],
    ['another account’s number', { signer: '999' }, 'SIGNATURE_INVALID', 'role_permission'],
    ['another room', { roomId: crypto.randomUUID() }, 'DOMAIN_MISMATCH', 'signature'],
    ['another treasury', { treasuryId: crypto.randomUUID() }, 'DOMAIN_MISMATCH', 'signature'],
    ['another wallet’s address', { actor: testAccount2.address }, 'SIGNATURE_INVALID', 'signature'],
  ])('refuses a message that names %s', async (_name, change, code, step) => {
    const h = await setup();
    const result = await runPreflight(h.deps, await deposit(h, change));
    expect(result).toMatchObject({ result: 'fail', reason_code: code, failed_step: step });
  });

  it('refuses a message edited after it was signed', async () => {
    const h = await setup();
    const request = await deposit(h);
    request.typedDataMessage = { ...request.typedDataMessage, amount: '2000000' };
    const result = await runPreflight(h.deps, request);
    expect(result).toMatchObject({ result: 'fail', reason_code: 'SIGNATURE_INVALID' });
  });

  it.each(['not-a-number', '-1', '1.5'])(
    'refuses the amount %s without throwing',
    async (amount) => {
      const h = await setup();
      const request = await deposit(h);
      request.typedDataMessage = { ...request.typedDataMessage, amount };
      const result = await runPreflight(h.deps, request);
      expect(result).toMatchObject({ result: 'fail', reason_code: 'DOMAIN_MISMATCH' });
    },
  );

  it('refuses a wallet the ledger does not know, and everything while it is away', async () => {
    const h = await setup();
    const request = await deposit(h);
    h.fixture.gateway.offline = true;
    expect(await runPreflight(h.deps, request)).toMatchObject({
      reason_code: 'GATEWAY_UNAVAILABLE',
    });
    const other = await setup();
    other.fixture.gateway.createOnLookup = false;
    expect(await runPreflight(other.deps, request)).toMatchObject({
      reason_code: 'WALLET_NOT_ACTIVE', // the first user's wallet
    });
    expect(
      await runPreflight(other.deps, {
        ...request,
        userId: other.userId,
        walletAccountId: other.walletAccountId,
      }),
    ).toMatchObject({ reason_code: 'LEDGER_ACCOUNT_MISSING' });
  });

  it('takes a room’s action only while the room would write the same one', async () => {
    const h = await setup();
    const request = await payout(h);
    expect(await runPreflight(h.deps, request)).toMatchObject({ result: 'pass' });
    roomSays(h, {
      ok: true,
      message: { ...(request.typedDataMessage as Record<string, string>), amount: '4999' },
    });
    expect(await runPreflight(h.deps, request)).toMatchObject({
      reason_code: 'PAYLOAD_MISMATCH',
      failed_step: 'role_permission',
    });
    roomSays(h, { ok: false, code: 'POLICY_CONFLICT', message: 'Too late.' });
    expect(await runPreflight(h.deps, request)).toMatchObject({
      reason_code: 'POLICY_CONFLICT',
      human_message: 'Too late.',
    });
  });

  it('holds a bounty to the law pack’s cap', async () => {
    const h = await setup();
    const request = await bounty(h, '5000');
    expect(await runPreflight(h.deps, request)).toMatchObject({
      reason_code: 'CAP_EXCEEDED', // no law pack, no spending
    });
    h.fixture.knomosis.lawPacks = bountyCap(() => '4999');
    expect(await runPreflight(h.deps, request)).toMatchObject({
      reason_code: 'CAP_EXCEEDED',
      failed_step: 'caps',
    });
    h.fixture.knomosis.lawPacks = bountyCap(() => '5000');
    expect(await runPreflight(h.deps, request)).toMatchObject({ result: 'pass' });
  });

  it('does NOT clear a pending wallet from an absence-of-signal read-through; a genuinely cleared wallet passes (G3, thread-Y)', async () => {
    // The engine reports `normal`, but from the ABSENCE of pins and cases, which
    // is equally true of a wallet that was NEVER screened.
    const h = await setup({ risk: 'pending', compliance: clearCompliance });
    const request = await deposit(h);
    expect(await runPreflight(h.deps, request)).toMatchObject({ reason_code: 'RISK_BLOCKED' });
    const { wallets } = h.fixture.knomosis;
    expect((await wallets.getById(h.walletAccountId))?.riskState).toBe('pending');
    // What a link-time `clear` screening records lifts it.
    await wallets.updateRiskState(h.walletAccountId, 'normal', 'pending');
    expect(await runPreflight(h.deps, request)).toMatchObject({ result: 'pass' });
  });

  it('RE-ASSESSES a NON-pending wallet risk for a fund transfer — a since-HIGH wallet blocks (M6)', async () => {
    const h = await setup({
      compliance: {
        ...clearCompliance,
        walletRisk: async () => ({ state: 'high', explanation: 'new signal', nextStep: null }),
      },
    });
    expect(await runPreflight(h.deps, await deposit(h))).toMatchObject({
      reason_code: 'RISK_BLOCKED',
    });
    // Persisted for the submit gate + the wallet UI.
    expect((await h.fixture.knomosis.wallets.getById(h.walletAccountId))?.riskState).toBe('high');
  });
});

describe('WS-L.3.2 submission + state machine', () => {
  it('forwards the ledger’s own action, and maps the wallet to its account', async () => {
    const h = await setup();
    const record = await submitted(h, await deposit(h));
    expect(record).toMatchObject({
      submissionState: 'accepted',
      signedAction: {
        ledger: {
          kind: 'transfer',
          message: {
            resource: USDC,
            sender: '100',
            recipient: TEST_TREASURY_ACCOUNT,
            amount: '1000000',
            signer: '100',
            nonce: '0',
            maxCharge: '2',
            lastTurn: '11',
          },
        },
      },
    });
    const { actorMappings } = h.fixture.knomosis;
    expect((await actorMappings.get(h.walletAccountId, DEPLOYMENT))?.actorId).toBe('100');
    const held = await h.fixture.gateway.getBalances(TEST_TREASURY_ACCOUNT);
    expect(held).toMatchObject({ value: { balances: { [USDC]: '1000000' } } });
  });

  it('forwards nothing whose account it could not record', async () => {
    const h = await setup();
    const signed = await deposit(h);
    const { actorMappings, actions } = h.fixture.knomosis;
    actorMappings.put = async () => {
      throw new Error('store away');
    };
    await expect(submitted(h, signed)).rejects.toThrow('store away');
    // Left `reserving`: the scheduler forwards `submitted` actions only.
    expect(await actions.listSubmittedRetryable(DEPLOYMENT, 10)).toEqual([]);
    expect(await actions.listByActor(h.userId, 10)).toMatchObject([
      { submissionState: 'reserving' },
    ]);
  });

  // What was true at preflight is asked again, and no row is left behind.
  it.each([
    [
      'the wallet went inactive',
      'WALLET_NOT_ACTIVE',
      async (h: Harness) => {
        const { wallets } = h.fixture.knomosis;
        const wallet = await wallets.getById(h.walletAccountId);
        if (wallet) await wallets.update({ ...wallet, unlinkState: 'pending_unlink' });
      },
    ],
    [
      'the room froze',
      'GOVERNANCE_FROZEN',
      async (h: Harness) => {
        h.fixture.knomosis.rooms = room('frozen');
      },
    ],
    [
      'the member left',
      'ROLE_INSUFFICIENT',
      async (h: Harness) => {
        h.fixture.knomosis.rooms = room('testnet', { member: false });
      },
    ],
    [
      'the region was blocked',
      'JURISDICTION_BLOCKED',
      async (h: Harness) => {
        h.fixture.knomosis.compliance = { ...clearCompliance, jurisdiction: async () => 'blocked' };
      },
    ],
    [
      'the wallet’s risk rose',
      'RISK_BLOCKED',
      async (h: Harness) => {
        h.fixture.knomosis.compliance = {
          ...clearCompliance,
          walletRisk: async () => ({ state: 'high', explanation: 'x', nextStep: null }),
        };
      },
    ],
    [
      'the ledger is unconfigured',
      'GATEWAY_UNAVAILABLE',
      async (h: Harness) => {
        h.fixture.knomosis.gateway = () => null;
      },
    ],
  ] as const)('refuses when, since preflight, %s', async (_name, code, change) => {
    const h = await setup({ compliance: clearCompliance });
    const input = await preflighted(h, await deposit(h));
    await change(h);
    expect(refusal(await submitAction(h.deps, input))).toBe(code);
    const { actions } = h.fixture.knomosis;
    expect(await actions.getByIdempotencyKey(h.userId, input.idempotencyKey)).toBeNull();
  });

  it('keeps the limits a member signed when the ledger would propose others by now', async () => {
    const h = await setup();
    const request = await payout(h);
    const message = request.typedDataMessage as Record<string, string>;
    roomSays(h, { ok: true, message: { ...message, maxCharge: '1', lastTurn: '99' } });
    const input = await preflighted(h, request);
    roomSays(h, { ok: true, message: { ...message, maxCharge: '2', lastTurn: '100' } });
    expect(await submitAction(h.deps, input)).toMatchObject({ ok: true });
  });

  it('re-checks the law-pack cap at SUBMIT — a cap lowered during the token TTL blocks (H7)', async () => {
    const h = await setup();
    let cap = '1000000';
    h.fixture.knomosis.lawPacks = bountyCap(() => cap);
    const input = await preflighted(h, await bounty(h, '5000'));
    cap = '100';
    expect(refusal(await submitAction(h.deps, input))).toBe('CAP_EXCEEDED');
  });

  it('asks the room again at SUBMIT: a vote can close during the token TTL', async () => {
    const h = await setup();
    const input = await preflighted(h, await payout(h));
    roomSays(h, { ok: false, code: 'POLICY_CONFLICT', message: 'Too late.' });
    expect(refusal(await submitAction(h.deps, input))).toBe('POLICY_CONFLICT');
  });

  it('lets a side of a deal act that is no member, also when the room is frozen', async () => {
    const h = await setup({ rooms: room('frozen', { member: false }) });
    expect(await runPreflight(h.deps, await deposit(h))).toMatchObject({ result: 'fail' });
    const sent = vi.spyOn(h.fixture.gateway, 'submitAction');
    // It is up to the ledger, which has no such deal here.
    await submitted(h, await dealClosing(h));
    expect(await sent.mock.results[0]?.value).toMatchObject({ kind: 'declined' });
  });

  it('asks once more, with the action on record, before a payout’s vote is opened', async () => {
    const h = await setup();
    const { typedDataMessage: message } = await payout(h);
    const input = await preflighted(h, {
      ...(await payout(h)),
      actionType: 'payout_proposal',
      signature: await signedLedgerAction('payout_proposal', message),
    });
    const { actions } = h.fixture.knomosis;
    const mine = () => actions.getByIdempotencyKey(h.userId, input.idempotencyKey);
    h.fixture.knomosis.roomLedger = {
      draft: async () =>
        (await mine()) === null
          ? { ok: true, message }
          : { ok: false, code: 'CAP_EXCEEDED', message: 'Another one was opened just now.' },
      onEvent: async () => {},
    };
    expect(refusal(await submitAction(h.deps, input))).toBe('CAP_EXCEEDED');
    expect(await mine()).toMatchObject({ submissionState: 'failed' });
  });

  it('a token serves one submission, for exactly what was preflighted', async () => {
    const h = await setup();
    const input = await preflighted(h, await deposit(h));
    const substituted = {
      ...input,
      idempotencyKey: crypto.randomUUID(),
      typedDataMessage: { ...input.typedDataMessage, amount: '99999999' },
    };
    expect(refusal(await submitAction(h.deps, substituted))).toBe('PAYLOAD_MISMATCH');
    // The refused attempt spent it.
    expect(refusal(await submitAction(h.deps, input))).toBe('PREFLIGHT_EXPIRED');
  });

  it('refuses signature bytes swapped after preflight', async () => {
    const h = await setup();
    const input = await preflighted(h, await deposit(h));
    const swapped = { ...input, signature: `0x${'11'.repeat(64)}1b` };
    expect(refusal(await submitAction(h.deps, swapped))).toBe('SIGNATURE_INVALID');
  });

  it('a duplicate idempotency key returns the original record (no re-submit)', async () => {
    const h = await setup();
    const input = await preflighted(h, await deposit(h));
    const first = await submitAction(h.deps, input);
    const again = await submitAction(h.deps, { ...input, preflightToken: 'anything' });
    expect(first).toMatchObject({ ok: true, replayed: false });
    expect(again).toMatchObject({ ok: true, replayed: true });
    if (first.ok && again.ok) expect(again.actionRecordId).toBe(first.actionRecordId);
  });

  it('CONCURRENT same-key submits stay idempotent — one action, one replay (R8-6, R10-1)', async () => {
    const h = await setup();
    const input = await preflighted(h, await deposit(h));
    const [a, b] = await Promise.all([submitAction(h.deps, input), submitAction(h.deps, input)]);
    if (!a.ok || !b.ok) throw new Error('both must succeed');
    expect(a.actionRecordId).toBe(b.actionRecordId);
    expect(a.replayed).not.toBe(b.replayed);
    expect(await h.fixture.knomosis.actions.listByRoom(ROOM, 100)).toHaveLength(1);
  });

  it('lets one live action hold an account’s nonce, and a dead one release it', async () => {
    const h = await setup();
    const [first, second] = [
      await preflighted(h, await deposit(h)),
      await preflighted(h, await deposit(h, { amount: '2' })),
    ];
    h.fixture.gateway.offline = true;
    const held = await submitAction(h.deps, first);
    expect(held).toMatchObject({ ok: true, submissionState: 'submitted' });
    expect(refusal(await submitAction(h.deps, second))).toBe('NONCE_REUSED');
    if (!held.ok) return;
    const { actions } = h.fixture.knomosis;
    await actions.update({ ...(await stored(h, held.actionRecordId)), submissionState: 'failed' });
    h.fixture.gateway.offline = false;
    const third = await preflighted(h, await deposit(h, { amount: '3' }));
    expect(await submitAction(h.deps, third)).toMatchObject({
      ok: true,
      submissionState: 'accepted',
    });
  });

  it('a `reserving` idempotency-key replay returns a RETRYABLE error, never an attachable dead reservation', async () => {
    const h = await setup();
    const input = await preflighted(h, await deposit(h));
    // A prior submit crashed between the reservation and its promotion: that row
    // was never forwarded and never will be.
    const { actions } = h.fixture.knomosis;
    const dead = actionRecord(input.typedDataMessage, {
      actorUserId: h.userId,
      idempotencyKey: input.idempotencyKey,
      submissionState: 'reserving',
    });
    await actions.insert(dead);
    expect(await submitAction(h.deps, input)).toMatchObject({ ok: false, status: 503 });
    // Left untouched for the stale-reservation sweep.
    expect((await stored(h, dead.actionRecordId)).submissionState).toBe('reserving');
  });

  it('marks an action the ledger declines `failed`, with the ledger’s reason', async () => {
    const h = await setup();
    const input = await preflighted(h, await deposit(h));
    h.fixture.gateway.declineNext('nonce mismatch');
    const outcome = await submitAction(h.deps, input);
    expect(outcome).toMatchObject({ ok: true, submissionState: 'failed' });
    if (outcome.ok) {
      expect((await stored(h, outcome.actionRecordId)).failureReason).toContain('nonce mismatch');
      expect(outcome.humanMessage).toMatch(/nothing was changed\. It would take it now/);
    }
  });

  it('tells the member in the ledger’s words why it declined', async () => {
    const h = await setup();
    const { gateway } = h.fixture;
    const text = 'The amount must be more than 0.';
    const declined = async (asked: Awaited<ReturnType<typeof gateway.checkAction>>) => {
      const input = await preflighted(h, await deposit(h));
      gateway.checkAction = async () => asked;
      gateway.declineNext('NotAdmissible');
      const outcome = await submitAction(h.deps, input);
      return outcome.ok ? outcome.humanMessage : null;
    };
    const condition = { name: 'paysSomething', text, holds: false, values: [], change: [] };
    expect(await declined({ kind: 'ok', value: { runs: false, conditions: [condition] } })).toBe(
      `The ledger declined this action, and nothing was changed. ${text}`,
    );
    expect(await declined({ kind: 'unavailable', detail: 'gone' })).toBe(
      'The ledger declined this action, and nothing was changed.',
    );
  });
});

describe('WS-L.3.2a a verdict that never came back', () => {
  const resubmit = (h: Harness) => resubmitPendingActions(h.fixture.knomosis, DEPLOYMENT);

  /** Submit a deposit whose answer is lost; `applied` says whether it landed. */
  async function lost(h: Harness, applied: boolean): Promise<KnomosisActionRecordEntity> {
    const { gateway } = h.fixture;
    const submit = gateway.submitAction.bind(gateway);
    gateway.submitAction = async (args) => {
      if (applied) await submit({ ...args, idempotencyKey: crypto.randomUUID() });
      return { kind: 'unavailable', detail: 'the answer was lost' };
    };
    const record = await submitted(h, await deposit(h));
    gateway.submitAction = submit;
    expect(record.submissionState).toBe('submitted');
    return record;
  }

  it('sends an action that never arrived again', async () => {
    const h = await setup();
    const record = await lost(h, false);
    await resubmit(h);
    expect((await stored(h, record.actionRecordId)).submissionState).toBe('accepted');
  });

  it('waits for the final event of an action that was applied', async () => {
    const h = await setup();
    h.fixture.gateway.finalSeq = 0n;
    const record = await lost(h, true);
    await resubmit(h);
    await ingest(h);
    expect((await stored(h, record.actionRecordId)).submissionState).toBe('submitted');
    h.fixture.gateway.finalSeq = null;
    await ingest(h);
    expect((await stored(h, record.actionRecordId)).submissionState).toBe('finalized');
  });

  it('gives up an action whose nonce was spent on another', async () => {
    const h = await setup();
    const record = await lost(h, false);
    await spendElsewhere(h);
    await resubmit(h);
    expect((await stored(h, record.actionRecordId)).submissionState).toBe('submitted');
    await ingest(h);
    expect((await stored(h, record.actionRecordId)).submissionState).toBe('failed');
  });

  it('gives up an action the ledger now refuses, and waits out another gateway', async () => {
    const h = await setup();
    const { gateway } = h.fixture;
    const record = await lost(h, false);
    const submit = gateway.submitAction.bind(gateway);
    gateway.submitAction = async () => ({ kind: 'mismatch', detail: 'another contract' });
    await resubmit(h);
    expect((await stored(h, record.actionRecordId)).submissionState).toBe('submitted');
    gateway.submitAction = submit;
    gateway.declineNext('InsufficientBudget');
    await resubmit(h);
    expect(await stored(h, record.actionRecordId)).toMatchObject({
      submissionState: 'failed',
      failureReason: 'gateway declined: InsufficientBudget',
    });
  });

  it('gives every waiting action its turn, past those that get no answer', async () => {
    const h = await setup();
    const { gateway, knomosis } = h.fixture;
    const pausedRoom = crypto.randomUUID();
    const waiting: string[] = [];
    for (const [nonce, roomId] of [pausedRoom, ROOM, ROOM].entries()) {
      const record = actionRecord(await depositMessage(gateway, { nonce: `${nonce}` }), {
        roomId,
        updatedAt: new Date(nonce).toISOString(),
      });
      await knomosis.actions.insert(record);
      waiting.push(record.actionRecordId);
    }
    const sent: string[] = [];
    gateway.submitAction = async ({ idempotencyKey }) => {
      sent.push(idempotencyKey);
      return { kind: 'nonce_spent' };
    };
    const submissionPaused = async (roomId: string) => roomId === pausedRoom;
    for (const _ of waiting) {
      await resubmitPendingActions({ ...knomosis, submissionPaused }, DEPLOYMENT, 1);
    }
    expect(sent).toEqual(waiting.slice(1));
  });

  it.each([
    ['its last turn passes', {}, 11n],
    ['it costs more than was signed', { maxCharge: '0' }, 0n],
  ])('asks for a new signature when %s', async (_, limits, turns) => {
    const h = await setup();
    const request = await preflighted(h, await deposit(h, limits));
    h.fixture.gateway.rooms.skip(turns);
    expect(await submitAction(h.deps, request)).toMatchObject({
      submissionState: 'failed',
      reasonCode: 'EXPIRED',
    });
    // The nonce is free for the action signed again.
    expect((await submitted(h, await deposit(h))).submissionState).toBe('accepted');
  });

  it('fails a new action when the gateway is another one, or its nonce is gone', async () => {
    const h = await setup();
    const { gateway } = h.fixture;
    const submit = gateway.submitAction.bind(gateway);
    for (const result of [
      { kind: 'mismatch', detail: 'another contract' },
      { kind: 'nonce_spent' },
    ] as const) {
      gateway.submitAction = async () => result;
      expect((await submitted(h, await deposit(h))).submissionState).toBe('failed');
    }
    gateway.submitAction = submit;
  });
});

describe('an entry that L1 takes back', () => {
  /** What the scheduler does once the final events have been read. */
  async function reopen(h: Harness): Promise<number> {
    const { events } = h.fixture.knomosis;
    const finalSeq = (await events.latestGatewaySeq(DEPLOYMENT)) ?? '0';
    return reopenTakenBack(h.fixture.knomosis, DEPLOYMENT, finalSeq);
  }

  it('is sent again, and becomes final where it then is', async () => {
    const h = await setup();
    const { gateway, knomosis } = h.fixture;
    gateway.finalSeq = 0n;
    const record = await submitted(h, await deposit(h));
    expect(record).toMatchObject({ submissionState: 'accepted', ledgerSeq: '3' });
    // Nobody can tell yet: its entry is not final.
    await ingest(h);
    expect(await reopen(h)).toBe(0);

    gateway.takeBackLast();
    gateway.append({ type: 'somethingElse', payload: {} });
    gateway.finalSeq = 4n;
    await ingest(h);
    expect(await reopen(h)).toBe(1);
    expect(await stored(h, record.actionRecordId)).toMatchObject({
      submissionState: 'submitted',
      ledgerSeq: null,
    });
    await resubmitPendingActions(knomosis, DEPLOYMENT);
    expect(await stored(h, record.actionRecordId)).toMatchObject({
      submissionState: 'accepted',
      ledgerSeq: '5',
    });
    gateway.finalSeq = null;
    await ingest(h);
    expect(await reopen(h)).toBe(0);
    expect((await stored(h, record.actionRecordId)).submissionState).toBe('finalized');
    expect(h.notified).toEqual(['finalized']);
  });
});

/** The member spends their nonce on a transfer Licio never saw. */
async function spendElsewhere(h: Harness): Promise<void> {
  const { gateway } = h.fixture;
  const message = await depositMessage(gateway);
  await gateway.submitAction({
    signedAction: {
      action: { kind: 'transfer', resource: BigInt(USDC), sender: 100n, recipient: 5n, amount: 9n },
      signer: 100n,
      nonce: BigInt(message['nonce'] ?? ''),
      limits: NO_LIMITS,
      signature: new Uint8Array(65),
    },
    idempotencyKey: crypto.randomUUID(),
  });
}

describe('WS-L.3.3 ingestion', () => {
  it('finalizes an applied action, writes both receipts and tells the member once', async () => {
    const h = await setup();
    const record = await submitted(h, await deposit(h));
    expect(await ingest(h)).toMatchObject({ kind: 'ok', finalized: 1 });
    const after = await stored(h, record.actionRecordId);
    expect(after).toMatchObject({ submissionState: 'finalized', failureReason: null });
    const { events, receipts } = h.fixture.knomosis;
    // The one event kept is the one that spent the nonce.
    expect(await events.listByDeployment(DEPLOYMENT, 10)).toMatchObject([
      { eventId: after.indexedEventRef, eventType: 'nonceAdvanced' },
    ]);
    const open = await receipts.getByAction(record.actionRecordId, 'public');
    expect(open).toMatchObject({ finalState: 'finalized', payload: { amount: '1000000' } });
    const own = await receipts.getByAction(record.actionRecordId, 'private');
    expect(own?.payload).toMatchObject({ signer: '100', nonce: '0' });
    // A second pass takes in nothing.
    expect(await ingest(h)).toMatchObject({ kind: 'ok', finalized: 0 });
    expect(h.notified).toEqual(['finalized']);
  });

  it('takes in nothing that the ledger can still undo', async () => {
    const h = await setup();
    h.fixture.gateway.finalSeq = 2n;
    const record = await submitted(h, await deposit(h));
    expect(await ingest(h)).toMatchObject({ kind: 'ok', finalized: 0, cursor: '2' });
    expect((await stored(h, record.actionRecordId)).submissionState).toBe('accepted');
    expect(h.notified).toEqual([]);
  });

  it('writes on the next pass the receipts that could not be written', async () => {
    const h = await setup();
    const record = await submitted(h, await deposit(h));
    const { receipts } = h.fixture.knomosis;
    const upsert = vi.spyOn(receipts, 'upsert').mockRejectedValueOnce(new Error('store down'));
    await expect(ingest(h)).rejects.toThrow('store down');
    upsert.mockRestore();
    await ingest(h);
    for (const kind of ['public', 'private'] as const) {
      expect(await receipts.getByAction(record.actionRecordId, kind)).toMatchObject({
        finalState: 'finalized',
      });
    }
  });

  it('finalizes an action whose verdict lands while its event is taken in', async () => {
    const h = await setup();
    const record = await submitted(h, await deposit(h));
    const { actions, events } = h.fixture.knomosis;
    await actions.update({ ...record, submissionState: 'submitted' });
    const store = events.ingest.bind(events);
    events.ingest = async (event) => {
      await actions.updateIfState(record.actionRecordId, 'submitted', {
        submissionState: 'accepted',
        ledgerSeq: '3',
        failureReason: null,
        indexedEventRef: null,
        updatedAt: record.updatedAt,
      });
      return store(event);
    };
    expect(await ingest(h)).toMatchObject({ kind: 'ok', finalized: 1 });
    expect((await stored(h, record.actionRecordId)).submissionState).toBe('finalized');
    expect(h.notified).toEqual(['finalized']);
  });

  it('follows a payout out of the treasury', async () => {
    const h = await setup();
    h.fixture.gateway.setBalance(TEST_TREASURY_ACCOUNT, USDC, '6000');
    const { recipientAccount = '' } = (await payout(h)).typedDataMessage;
    passPayout(h.fixture.gateway, '7', {
      resource: USDC,
      recipient: recipientAccount,
      amount: '5000',
    });
    // The vote took longer than a signature lasts, so the enactment is signed now.
    const record = await submitted(h, await payout(h));
    await ingest(h);
    expect((await stored(h, record.actionRecordId)).submissionState).toBe('finalized');
  });

  it('takes a long log in pages, whole entries at a time', async () => {
    const h = await setup();
    const record = await submitted(h, await deposit(h));
    let passes = 0;
    while ((await stored(h, record.actionRecordId)).submissionState !== 'finalized') {
      await ingest(h, 1);
      passes += 1;
      if (passes > 20) throw new Error('never settled');
    }
    expect(passes).toBeGreaterThan(1);
  });

  it('fails an action whose nonce was spent on another', async () => {
    const h = await setup();
    const { actions } = h.fixture.knomosis;
    const record = actionRecord(await depositMessage(h.fixture.gateway));
    await actions.insert(record);
    await spendElsewhere(h);
    await ingest(h);
    expect(await stored(h, record.actionRecordId)).toMatchObject({
      submissionState: 'failed',
      failureReason: 'its nonce was spent on another action',
      indexedEventRef: null,
    });
  });

  it('writes a receipt that a crash lost, without notifying again', async () => {
    const h = await setup();
    const record = await submitted(h, await deposit(h));
    const { receipts, actions } = h.fixture.knomosis;
    // The state landed; the receipts, and the cursor behind them, did not.
    await actions.update({ ...record, submissionState: 'finalized' });
    await ingest(h);
    expect(await receipts.getByAction(record.actionRecordId, 'public')).not.toBeNull();
    expect(h.notified).toEqual([]);
  });

  it('takes an entry in again when a step of it fails (F3)', async () => {
    const h = await setup();
    const record = await submitted(h, await deposit(h));
    const { events } = h.fixture.knomosis;
    const notifyActor = h.ingestDeps.notifyActor;
    h.ingestDeps.notifyActor = async () => {
      throw new Error('crash');
    };
    await expect(ingest(h)).rejects.toThrow('crash');
    const entry = (await h.fixture.gateway.getBalances('100')).kind === 'ok' ? 3n : 0n;
    expect(BigInt((await events.latestGatewaySeq(DEPLOYMENT)) ?? '0')).toBeLessThan(entry);
    h.ingestDeps.notifyActor = notifyActor;
    expect(await ingest(h)).toMatchObject({ kind: 'ok' });
    expect((await stored(h, record.actionRecordId)).submissionState).toBe('finalized');
  });

  it.each([
    ['nonceAdvanced', { actor: '100' }],
    ['balanceChanged', { resource: '2', actor: '100', oldValue: 'x', newValue: '1' }],
  ])('halts, and stores nothing, on a %s that does not read (R9-1)', async (type, payload) => {
    const h = await setup();
    h.fixture.gateway.append({ type, payload });
    expect(await ingest(h)).toMatchObject({ kind: 'halted' });
    expect(h.alerts).toEqual(['knomosis.ingest.unreadable_event']);
    expect(await h.fixture.knomosis.events.latestGatewaySeq(DEPLOYMENT)).toBeNull();
  });

  it('passes over events that are not about its actions', async () => {
    const h = await setup();
    h.fixture.gateway.append({ type: 'somethingNew', payload: { any: 'thing' } });
    await spendElsewhere(h);
    expect(await ingest(h)).toMatchObject({ kind: 'ok', finalized: 0 });
    expect(await h.fixture.knomosis.events.listByDeployment(DEPLOYMENT, 10)).toEqual([]);
  });

  it('is `unavailable` with no gateway, or one that is away', async () => {
    const h = await setup();
    h.fixture.gateway.offline = true;
    expect(await ingest(h)).toEqual({ kind: 'unavailable' });
    h.fixture.knomosis.gateway = () => null;
    expect(await ingest(h)).toEqual({ kind: 'unavailable' });
  });

  it('an action purged with its account leaves nothing to trip over (M3)', async () => {
    const h = await setup();
    await submitted(h, await deposit(h));
    await purgeFinancialWalletData(h.fixture.knomosis, h.userId);
    expect(await ingest(h)).toMatchObject({ kind: 'ok', finalized: 0 });
    await reconcileDeployment(h.fixture.knomosis, DEPLOYMENT);
    expect((await canExpandTreasury(h.fixture.knomosis, DEPLOYMENT)).allowed).toBe(true);
  });
});

describe('WS-L.3.4 reconciliation', () => {
  it('matches a finalized action against its event and its receipt', async () => {
    const h = await setup();
    const { knomosis } = h.fixture;
    const record = await submitted(h, await deposit(h));
    expect(await reconcileDeployment(knomosis, DEPLOYMENT)).toMatchObject({ inFlight: 1 });
    await ingest(h);
    expect(await reconcileDeployment(knomosis, DEPLOYMENT)).toEqual({
      matched: 1,
      mismatched: 0,
      inFlight: 0,
    });
    expect((await stored(h, record.actionRecordId)).reconciliationState).toBe('matched');
    expect((await canExpandTreasury(knomosis, DEPLOYMENT)).allowed).toBe(true);
  });

  it('reports a record given up that the ledger applied (R11-6)', async () => {
    const h = await setup();
    const { knomosis } = h.fixture;
    const record = await submitted(h, await deposit(h));
    await knomosis.actions.update({
      ...record,
      submissionState: 'failed',
      reconciliationState: 'matched',
    });
    await ingest(h);
    expect((await stored(h, record.actionRecordId)).submissionState).toBe('failed');
    expect(await reconcileDeployment(knomosis, DEPLOYMENT)).toMatchObject({ mismatched: 1 });
    expect((await canExpandTreasury(knomosis, DEPLOYMENT)).allowed).toBe(false);
  });

  it('reports money missing from a treasury once, and clears it when it is back', async () => {
    const h = await setup();
    const { gateway, knomosis } = h.fixture;
    await submitted(h, await deposit(h));
    await ingest(h);
    // Paid in from elsewhere: more than Licio expects is no divergence.
    gateway.setBalance(TEST_TREASURY_ACCOUNT, USDC, '1000005');
    expect(await reconcileDeployment(knomosis, DEPLOYMENT)).toMatchObject({ mismatched: 0 });
    gateway.setBalance(TEST_TREASURY_ACCOUNT, USDC, '999990');
    expect(await reconcileDeployment(knomosis, DEPLOYMENT)).toMatchObject({ mismatched: 1 });
    expect(await reconcileDeployment(knomosis, DEPLOYMENT)).toMatchObject({ mismatched: 0 });
    expect(await knomosis.reconciliation.listUnresolvedMismatches(DEPLOYMENT)).toMatchObject([
      {
        entityType: 'treasury',
        severity: 'critical',
        details: { deposited: '1000000', paid_out: '0', actual: '999990', missing: '10' },
      },
    ]);
    gateway.setBalance(TEST_TREASURY_ACCOUNT, USDC, '1000000');
    await reconcileDeployment(knomosis, DEPLOYMENT);
    expect((await canExpandTreasury(knomosis, DEPLOYMENT)).allowed).toBe(true);
  });

  it('explains a shortfall by what the ledger paid out, and outlives the depositor', async () => {
    const h = await setup();
    const { gateway, knomosis } = h.fixture;
    await submitted(h, await deposit(h));
    await ingest(h);
    await purgeFinancialWalletData(knomosis, h.userId);
    let paid: string | null = '5000';
    const asked: string[] = [];
    knomosis.roomTreasuries.paidOut = async (_roomId, asset, atLeast) => {
      asked.push(`${asset} ${atLeast}`);
      return paid;
    };
    gateway.setBalance(TEST_TREASURY_ACCOUNT, USDC, '995000');
    expect(await reconcileDeployment(knomosis, DEPLOYMENT)).toMatchObject({ mismatched: 0 });
    // It explains its own amount and no more.
    gateway.setBalance(TEST_TREASURY_ACCOUNT, USDC, '994999');
    // Nothing is judged while the ledger cannot say what it paid.
    paid = null;
    expect(await reconcileDeployment(knomosis, DEPLOYMENT)).toMatchObject({ mismatched: 0 });
    paid = '5000';
    expect(await reconcileDeployment(knomosis, DEPLOYMENT)).toMatchObject({ mismatched: 1 });
    expect(asked).toEqual(['USDC 5000', 'USDC 5001', 'USDC 5001']);
  });

  it('waits for a balance as recent as the events it has taken in', async () => {
    const h = await setup();
    const { gateway, knomosis } = h.fixture;
    await submitted(h, await deposit(h));
    await ingest(h);
    gateway.getBalances = async () => ({ kind: 'ok', value: { balances: {}, seq: '1' } });
    expect(await reconcileDeployment(knomosis, DEPLOYMENT)).toMatchObject({ mismatched: 0 });
  });

  it('the scheduler carries a deposit from its forward to a match', async () => {
    const h = await setup();
    const record = await submitted(h, await deposit(h));
    const errors: unknown[] = [];
    await runKnomosisTick(h.fixture.knomosis, (error) => errors.push(error));
    expect(errors).toEqual([]);
    expect(await stored(h, record.actionRecordId)).toMatchObject({
      submissionState: 'finalized',
      reconciliationState: 'matched',
    });
  });
});
