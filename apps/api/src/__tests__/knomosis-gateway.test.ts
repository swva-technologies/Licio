// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.3 gateway seam: the in-memory ledger's own rules (nonces, balances,
// proposals, idempotent replay, the retained window), and the HTTP client's
// FAIL-CLOSED reading of what the gateway answers.

import {
  encodeLedgerSignedAction,
  type LedgerAction,
  type LedgerSignedAction,
} from '@licio/shared';
import { describe, expect, it } from 'vitest';
import {
  FakeKnomosisGateway,
  type HttpGatewayOptions,
  HttpKnomosisGateway,
} from '../knomosis/gateway.js';
import {
  NO_LIMITS,
  passPayout,
  TEST_TREASURY_ACCOUNT,
  testAccount,
  testAccount2,
  USDC,
} from './knomosis-test-helpers.js';

const signed = (action: LedgerAction, nonce = 0n, signer = 100n): LedgerSignedAction => ({
  action,
  signer,
  nonce,
  limits: NO_LIMITS,
  signature: new Uint8Array(65).fill(7),
});
const transfer = (amount: bigint, over: { sender?: bigint; recipient?: bigint } = {}) =>
  ({
    kind: 'transfer',
    resource: BigInt(USDC),
    sender: 100n,
    recipient: BigInt(TEST_TREASURY_ACCOUNT),
    amount,
    ...over,
  }) as const;
const payout = (amount: bigint, proposal = 0n) =>
  ({
    kind: 'enactPayout',
    room: 7n,
    proposal,
    resource: BigInt(USDC),
    recipient: 101n,
    amount,
  }) as const;

describe('FakeKnomosisGateway (dev + tests)', () => {
  /** A ledger with two funded accounts, 100 and 101. */
  async function ledger(): Promise<FakeKnomosisGateway> {
    const gw = new FakeKnomosisGateway();
    await gw.getAccountByAddress(testAccount.address);
    await gw.getAccountByAddress(testAccount2.address);
    return gw;
  }
  const send = (gw: FakeKnomosisGateway, action: LedgerSignedAction) =>
    gw.submitAction({ signedAction: action, idempotencyKey: crypto.randomUUID() });
  const held = async (gw: FakeKnomosisGateway, actor: string) => {
    const read = await gw.getBalances(actor);
    return read.kind === 'ok' ? read.value.balances[USDC] : undefined;
  };

  it('moves the money, spends the nonce, and logs both in one entry', async () => {
    const gw = await ledger();
    const before = await gw.getEvents(null, 100);
    if (before.kind !== 'events') throw new Error('no log');
    const sent = await send(gw, signed(transfer(10n)));
    expect(await held(gw, TEST_TREASURY_ACCOUNT)).toBe('10');
    expect(await gw.getAccount('100')).toMatchObject({ value: { nextNonce: '1' } });
    const page = await gw.getEvents(before.nextCursor, 100);
    if (page.kind !== 'events') throw new Error('no log');
    expect(new Set(page.events.map((e) => e.seq))).toEqual(new Set([page.nextCursor]));
    expect(sent).toEqual({ kind: 'accepted', seq: page.nextCursor });
    expect(page.events.map((e) => e.type)).toEqual([
      'balanceChanged',
      'balanceChanged',
      'nonceAdvanced',
    ]);
  });

  it.each([
    ['an unknown signer', signed(transfer(1n, { sender: 5n }), 0n, 5n), 'unknown signer'],
    ['a nonce out of turn', signed(transfer(1n), 1n), 'NotAdmissible'],
    ['someone else’s money', signed(transfer(1n, { sender: 101n })), 'not the sender'],
    ['more than is held', signed(transfer(10n ** 18n)), 'insufficient balance'],
    ['a payout in no room', signed(payout(1n)), 'no such room'],
    [
      'a kind it does not model',
      signed({ kind: 'freezeResource', resource: 0n }),
      'unsupported action',
    ],
  ])('declines %s', async (_name, action, reason) => {
    expect(await send(await ledger(), action)).toEqual({ kind: 'declined', reason });
  });

  it('says when the nonce is spent, and gives it back with the entry', async () => {
    const gw = await ledger();
    expect(await send(gw, signed(transfer(10n)))).toMatchObject({ kind: 'accepted' });
    expect(await send(gw, signed(transfer(11n)))).toEqual({ kind: 'nonce_spent' });
    gw.takeBackLast();
    expect(await held(gw, TEST_TREASURY_ACCOUNT)).toBe('0');
    expect(await send(gw, signed(transfer(11n)))).toMatchObject({ kind: 'accepted' });
  });

  it('pays a passed proposal out once, and only what was voted', async () => {
    const gw = await ledger();
    const voted = { resource: USDC, recipient: '101', amount: '4' };
    expect(passPayout(gw, '7', voted)).toBe('0');
    const declined = (reason: string) => ({ kind: 'declined', reason });
    expect(await send(gw, signed(payout(4n)))).toEqual(declined('insufficient balance'));
    await send(gw, signed(transfer(10n)));
    expect(await send(gw, signed(payout(5n), 1n))).toEqual(
      declined('another effect than was voted'),
    );
    expect(await send(gw, signed(payout(4n), 1n))).toMatchObject({ kind: 'accepted' });
    expect(await held(gw, TEST_TREASURY_ACCOUNT)).toBe('6');
    expect(await send(gw, signed(payout(4n), 2n))).toEqual(declined('not enactable'));
  });

  it('answers a replayed key with the first verdict, applying nothing', async () => {
    const gw = await ledger();
    const once = { signedAction: signed(transfer(10n)), idempotencyKey: 'k' };
    const first = await gw.submitAction(once);
    expect(first).toMatchObject({ kind: 'accepted' });
    expect(await gw.submitAction(once)).toEqual(first);
    expect(await held(gw, TEST_TREASURY_ACCOUNT)).toBe('10');
  });

  it('says whether an action would run, and changes nothing by it', async () => {
    const gw = await ledger();
    passPayout(gw, '7', { resource: USDC, recipient: '101', amount: '4' });
    gw.setBalance(TEST_TREASURY_ACCOUNT, USDC, '4');
    const before = await gw.getEvents(null, 100);
    for (const [action, runs] of [
      [transfer(10n), true],
      [payout(4n), true],
      [payout(4n), true],
      [payout(5n), false],
    ] as const) {
      const { signature: _, ...unsigned } = signed(action);
      expect(await gw.checkAction(unsigned)).toMatchObject({ kind: 'ok', value: { runs } });
    }
    expect(await gw.getEvents(null, 100)).toEqual(before);
    expect(await send(gw, signed(payout(4n)))).toMatchObject({ kind: 'accepted' });
    expect((await gw.checkAction(signed(payout(4n), 1n))).kind).toBe('ok');
    gw.offline = true;
    expect(await gw.checkAction(signed(transfer(1n)))).toMatchObject({ kind: 'unavailable' });
  });

  it('declines the next action on request, and only that one', async () => {
    const gw = await ledger();
    gw.declineNext('because');
    expect(await send(gw, signed(transfer(1n)))).toEqual({ kind: 'declined', reason: 'because' });
    expect(await send(gw, signed(transfer(1n)))).toMatchObject({ kind: 'accepted' });
  });

  it('knows a room by its steward, and says what is not there', async () => {
    const gw = new FakeKnomosisGateway();
    gw.createOnLookup = false;
    expect(await gw.getAccountByAddress(testAccount.address)).toEqual({ kind: 'missing' });
    expect(await gw.getAccount('100')).toEqual({ kind: 'missing' });
    expect(await gw.getRoom('7')).toEqual({ kind: 'missing' });
    gw.openRoom('7', '100');
    expect(await gw.getRoom('7')).toMatchObject({
      value: { steward: '100', treasury: TEST_TREASURY_ACCOUNT, members: 0n },
    });
    expect(await gw.getProposal('7', '0')).toEqual({ kind: 'missing' });
  });

  it('shows the final events only, and marks what is not final yet', async () => {
    const gw = await ledger();
    passPayout(gw, '7', { resource: USDC, recipient: '101', amount: '4' });
    expect(await gw.getProposal('7', '0')).toMatchObject({ value: { confirming: false } });
    gw.finalSeq = 0n;
    expect(await gw.getEvents(null, 100)).toMatchObject({ events: [], hasMore: false });
    await send(gw, signed(transfer(10n)));
    await send(gw, signed(payout(4n), 1n));
    expect(await gw.getProposal('7', '0')).toMatchObject({
      value: { outcome: 'enacted', confirming: true },
    });
  });

  it('degrades to unavailable when offline', async () => {
    const gw = await ledger();
    gw.offline = true;
    for (const read of [
      send(gw, signed(transfer(1n))),
      gw.getAccountByAddress(testAccount.address),
      gw.getAccount('100'),
      gw.getBalances('100'),
      gw.getBudget('100'),
      gw.getRoom('7'),
      gw.getProposal('7', '0'),
      gw.getEvents(null, 10),
    ]) {
      expect((await read).kind).toBe('unavailable');
    }
  });
});

describe('HttpKnomosisGateway', () => {
  // The stack names its ledger with the `0x` of the deployment's manifest.
  const INFO = { contractVersion: '0.14.64', deploymentId: '0xAA' };
  type Call = { path: string; init: RequestInit | undefined };

  /** A client of a gateway that answers `/v1/info` with `info` and the rest with `answer`. */
  function client(
    answer: () => Response,
    options: { info?: () => Response } & Partial<HttpGatewayOptions> = {},
  ): { gw: HttpKnomosisGateway; calls: Call[] } {
    const { info = () => Response.json(INFO), ...rest } = options;
    const calls: Call[] = [];
    const gw = new HttpKnomosisGateway({
      baseUrl: 'http://gw/',
      bearerToken: 'secret',
      expected: { contractVersion: '0.14.64', deploymentId: 'aa' },
      fetchImpl: async (input, init) => {
        const url = new URL(String(input));
        calls.push({ path: url.pathname + url.search, init });
        return url.pathname === '/v1/info' ? info() : answer();
      },
      ...rest,
    });
    return { gw, calls };
  }
  const json =
    (body: unknown, status = 200) =>
    () =>
      Response.json(body, { status });
  const submit = (gw: HttpKnomosisGateway) =>
    gw.submitAction({ signedAction: signed(transfer(10n)), idempotencyKey: 'key-1' });

  const ACCEPTED = { accepted: true, verdict: 'Ok', reason: null, seq: '8' };
  const refusal = (verdict: string, reason: string | null = null) => ({
    accepted: false,
    verdict,
    reason,
    seq: null,
  });

  it('posts the canonical bytes, under the caller’s key', async () => {
    const { gw, calls } = client(json(ACCEPTED));
    expect(await submit(gw)).toEqual({ kind: 'accepted', seq: '8' });
    const post = calls.at(-1);
    expect(post?.path).toBe('/v1/actions');
    expect(post?.init?.headers).toMatchObject({
      authorization: 'Bearer secret',
      'idempotency-key': 'key-1',
    });
    const body = JSON.parse(String(post?.init?.body)) as { signedAction: string };
    expect(body).toEqual({ signedAction: expect.any(String), encoding: 'cbe' });
    expect(new Uint8Array(Buffer.from(body.signedAction, 'base64'))).toEqual(
      encodeLedgerSignedAction(signed(transfer(10n))),
    );
  });

  it.each([
    [refusal('NotAdmissible', 'law'), 200, { kind: 'declined', reason: 'law' }],
    [refusal('NotAdmissible'), 200, { kind: 'declined' }],
    [refusal('ParseError'), 200, { kind: 'declined' }],
    [refusal('NotAdmissible', 'NonceSpent'), 200, { kind: 'nonce_spent' }],
    // The action may still apply: asked again, under the same key.
    [refusal('Busy'), 200, { kind: 'unavailable' }],
    [{ ...ACCEPTED, verdict: 'SomethingNew' }, 200, { kind: 'unavailable' }],
    [{ ...ACCEPTED, verdict: 'NotAdmissible' }, 200, { kind: 'unavailable' }],
    [refusal('Ok'), 200, { kind: 'unavailable' }],
    [{ ...ACCEPTED, seq: null }, 200, { kind: 'unavailable' }],
    [{}, 503, { kind: 'unavailable' }],
    // The request itself was refused.
    [{}, 400, { kind: 'declined' }],
    [{}, 422, { kind: 'declined' }],
  ])('reads %o with status %i as %o, never as accepted', async (body, status, result) => {
    expect(await submit(client(json(body, status)).gw)).toMatchObject(result);
  });

  it('reads accounts, balances, budgets, rooms and proposals', async () => {
    const account = { actorId: '4', signerAddress: null, nextNonce: '2', seq: '9' };
    const byAddress = client(json({ ...account, extra: 'ignored' }));
    expect(await byAddress.gw.getAccountByAddress('0xab')).toEqual({ kind: 'ok', value: account });
    expect(byAddress.calls.at(-1)?.path).toBe('/v1/addresses/0xab');
    const balances = client(
      json({ actorId: '4', balances: [{ resource: '2', amount: '5' }], seq: '9' }),
    );
    expect(await balances.gw.getBalances('4')).toEqual({
      kind: 'ok',
      value: { balances: { '2': '5' }, seq: '9' },
    });
    const budget = client(json({ actorId: '4', remaining: '70', seq: '9' }));
    expect(await budget.gw.getBudget('4')).toMatchObject({ value: { remaining: '70' } });
    const limits = client(json({ turn: '80', maxCharge: '115220', lastTurn: '90' }));
    expect(await limits.gw.getLimits()).toEqual({
      kind: 'ok',
      value: { turn: '80', maxCharge: '115220', lastTurn: '90' },
    });
    const condition = { name: 'c', text: 'A sentence.', holds: false, values: [], change: [] };
    const outlook = client(json({ runs: false, turn: '1', charge: '2', conditions: [condition] }));
    expect(await outlook.gw.checkAction(signed(transfer(1n)))).toEqual({
      kind: 'ok',
      value: { runs: false, conditions: [condition] },
    });
    // An answer that contradicts itself is none.
    const contradiction = client(json({ runs: true, conditions: [condition] }));
    expect(await contradiction.gw.checkAction(signed(transfer(1n)))).toMatchObject({
      kind: 'unavailable',
    });
    const unknown = client(json({ title: 'Limits Unavailable' }, 503));
    expect(await unknown.gw.getLimits()).toMatchObject({ kind: 'unavailable' });
    const rule = {
      quorumBps: '0',
      thresholdBps: '5000',
      minApprovals: '1',
      window: '2',
      delay: '1',
      grace: '9',
    };
    const charter = {
      charterHash: `0x${'00'.repeat(32)}`,
      exitAddress: testAccount.address,
      charterRule: rule,
      payoutRule: rule,
    };
    const room = client(
      json({
        room: '7',
        treasury: TEST_TREASURY_ACCOUNT,
        registrar: '3',
        steward: '4',
        members: '2',
        charter,
      }),
    );
    expect(await room.gw.getRoom('7')).toMatchObject({ value: { steward: '4', members: 2n } });
    const proposal = client(
      json({
        room: '7',
        proposal: '0',
        effect: { kind: 'charter', charter },
        rule,
        opened: '5',
        turn: '6',
        electorate: '2',
        approve: '1',
        reject: '0',
        abstain: '0',
        outcome: 'pending',
        confirming: true,
      }),
    );
    expect(await proposal.gw.getProposal('7', '0')).toMatchObject({
      value: { approve: 1n, turn: 6n, effect: { kind: 'charter' }, confirming: true },
    });
    expect(proposal.calls.at(-1)?.path).toBe('/v1/rooms/7/proposals/0');
  });

  it.each([
    [404, {}, 'missing'],
    [500, {}, 'unavailable'],
    [200, { actorId: 4 }, 'unavailable'],
  ])('reads status %i with body %o as %s', async (status, body, kind) => {
    expect((await client(json(body, status)).gw.getAccount('4')).kind).toBe(kind);
  });

  it('pages the log', async () => {
    const event = { seq: '3', index: 0, type: 'nonceAdvanced', payload: {} };
    const page = client(json({ events: [event], nextCursor: '3', hasMore: false }));
    expect(await page.gw.getEvents(null, 5)).toEqual({
      kind: 'events',
      events: [event],
      nextCursor: '3',
      hasMore: false,
    });
    expect(page.calls.at(-1)?.path).toBe('/v1/events?since=0&limit=5');
    for (const answer of [json({}, 500), json({ events: 'x' })]) {
      expect((await client(answer).gw.getEvents('1', 5)).kind).toBe('unavailable');
    }
  });

  describe('confirms what it is talking to first (LI.5)', () => {
    const ok = json(ACCEPTED);

    it('once per window', async () => {
      const cached = client(ok);
      await submit(cached.gw);
      await submit(cached.gw);
      expect(cached.calls.map((c) => c.path)).toEqual(['/v1/info', '/v1/actions', '/v1/actions']);
      const eager = client(ok, { infoRecheckMs: 0 });
      await submit(eager.gw);
      await submit(eager.gw);
      expect(eager.calls.filter((c) => c.path === '/v1/info')).toHaveLength(2);
    });

    it.each([
      [
        'another contract',
        json({ ...INFO, contractVersion: '0.14.29' }),
        'serves contract 0.14.29',
      ],
      ['another ledger', json({ ...INFO, deploymentId: 'bb' }), 'serves ledger bb'],
      ['no version', json({ deploymentId: 'aa' }), 'not the pinned'],
      ['no JSON', () => new Response('not json'), 'not the pinned'],
    ])('and never sends an action to %s', async (_name, info, detail) => {
      const { gw, calls } = client(ok, { info });
      expect(await submit(gw)).toEqual({
        kind: 'mismatch',
        detail: expect.stringContaining(detail),
      });
      expect((await gw.getEvents(null, 1)).kind).toBe('unavailable');
      expect((await gw.getBalances('1')).kind).toBe('unavailable');
      // Not remembered as a match, either.
      expect(calls.map((c) => c.path)).toEqual(['/v1/info', '/v1/info', '/v1/info']);
    });

    it.each([
      [
        'a refused connection',
        () => {
          throw new Error('ECONNREFUSED');
        },
      ],
      ['a 503', () => new Response(null, { status: 503 })],
      [
        'a body cut off half way',
        () => new Response(new ReadableStream({ start: (c) => c.error(new Error('reset')) })),
      ],
    ])('and takes %s for an outage', async (_name, info) => {
      expect((await submit(client(ok, { info }).gw)).kind).toBe('unavailable');
    });
  });
});
