// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Held grants and juries over HTTP: who may read a held grant and act on it, and
// that nobody becomes a juror without the identity check.

import { LEDGER_TURN_SECONDS, STANDING_TURNS } from '@licio/governance';
import type { DealView, JurorStatus } from '@licio/shared';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createV1Routes } from '../routes/v1.js';
import { saveDealFile } from '../treasury/deals.js';
import { registerJuror, syncJurors } from '../treasury/jurors.js';
import { resetTreasuryServicesForTests } from '../treasury/services.js';
import { seedUserWithSession } from './event-test-helpers.js';
import { resetKnomosisFixture, USDC } from './knomosis-test-helpers.js';
import {
  accountOf,
  act,
  linkWallet,
  type OpenedRoom,
  type Person,
  PROPOSER,
  passEntry,
  passedProposal,
  person,
  roomForGrantsOf,
  STEWARD,
  take,
} from './treasury-test-helpers.js';

const app = new Hono().route('/v1', createV1Routes());
const req = (method: string, path: string, cookie: string, body?: unknown) =>
  app.request(`http://localhost/v1${path}`, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

let room: OpenedRoom;
let payee: Person & { cookie: string };
let proposalId: string;

async function signedIn(n: number, kyc = true): Promise<Person & { cookie: string }> {
  const { userId, cookie } = await seedUserWithSession(room.identity, { kyc });
  const who = { ...person(n), userId };
  await linkWallet(room.treasury, who);
  return { ...who, cookie };
}

beforeEach(async () => {
  room = await roomForGrantsOf(300_000_000n);
  // The sweep that opens the pool of jurors.
  await syncJurors(room.treasury, (error) => {
    throw error;
  });
  payee = await signedIn(6);
  ({ proposalId } = await passedProposal(room, grantOf(payee)));
  await act(room, PROPOSER, 'deal_opening', { proposalId });
});
afterEach(() => {
  resetTreasuryServicesForTests();
  resetKnomosisFixture();
});

const grantOf = (who: Person) => ({
  requested_amount: '300000000',
  recipient_ref: who.address,
  requested_action: {
    kind: 'grant',
    held: {
      deliver_by: new Date(room.knomosis.now() + 60 * 86_400_000).toISOString(),
      fallback_share: '200000000',
      checks: ['The report has the data.'],
    },
  },
});

/** The payee accepts, and both sides offer. */
async function dispute(): Promise<void> {
  room.gateway.setBalance(await accountOf(room, STEWARD), USDC, '300000000');
  room.gateway.setBalance(await accountOf(room, payee), USDC, '300000000');
  await act(room, payee, 'deal_accept', { proposalId });
  for (const [who, payeeShare] of [
    [payee, '250000000'],
    [STEWARD, '50000000'],
  ] as const) {
    await saveDealFile(room.treasury, { proposalId, userId: who.userId, body: 'Our side.' });
    await act(room, who, 'deal_offer', { proposalId, payeeShare });
  }
}

const deal = async (cookie: string): Promise<DealView> => {
  const res = await req('GET', `/deals/${proposalId}`, cookie);
  expect(res.status).toBe(200);
  return ((await res.json()) as { deal: DealView }).deal;
};

describe('/v1/deals', () => {
  it('shows the payee, who is no member of the room, what they can do', async () => {
    expect(await deal(payee.cookie)).toMatchObject({
      viewer: 'payee',
      stage: 'open',
      steps: ['deal_accept', 'deal_close'],
    });
  });

  it('is there only for those who can read the room or have a part in it', async () => {
    const other = await signedIn(7);
    room.knomosis.rooms = {
      ...room.knomosis.rooms,
      contentVisibleToUser: async () => false,
    } as never;
    expect((await req('GET', `/deals/${proposalId}`, other.cookie)).status).toBe(404);
    expect((await deal(payee.cookie)).viewer).toBe('payee');
    expect((await req('GET', `/deals/${proposalId}`, '')).status).toBe(401);
    expect((await req('GET', `/deals/${crypto.randomUUID()}`, payee.cookie)).status).toBe(404);
  });

  it('drafts only a step that is open to the reader, and stores a side’s file', async () => {
    const other = await signedIn(7);
    const accept = (who: Person & { cookie: string }) =>
      req('POST', `/deals/${proposalId}/draft`, who.cookie, {
        action_type: 'deal_accept',
        actor: who.address,
        payee_share: null,
        choice: null,
        reasons: null,
      });
    const drafted = await accept(payee);
    expect(drafted.status).toBe(200);
    const { message } = (await drafted.json()) as { message: Record<string, string> };
    expect(message).toMatchObject({ proposalId, actor: payee.address });
    expect((await accept(other)).status).toBe(409);

    const write = (cookie: string) =>
      req('PUT', `/deals/${proposalId}/file`, cookie, { body: 'The work is done.' });
    // There is nothing to dispute before the payee has accepted.
    expect((await write(payee.cookie)).status).toBe(409);
    await take(room, 'deal_accept', message);
    const saved = await write(payee.cookie);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      deal: { files: [{ side: 'payee', body: 'The work is done.', filed: false }] },
    });
    expect((await write(other.cookie)).ok).toBe(false);
  });

  it('takes a reply only while the jury is being drawn', async () => {
    const reply = () => req('PUT', `/deals/${proposalId}/reply`, payee.cookie, { reply: 'No.' });
    expect((await reply()).status).toBe(409);
    await dispute();
    const replied = await reply();
    expect(replied.status).toBe(200);
    const { files } = ((await replied.json()) as { deal: DealView }).deal;
    expect(files.find((one) => one.side === 'payee')?.reply).toBe('No.');
  });
});

it('takes a ballot only with reasons, which are kept until the ledger has the vote', async () => {
  const jurors = await Promise.all([7, 8, 9].map((n) => signedIn(n)));
  for (const { userId, walletAccountId, address: actor } of jurors) {
    await passEntry(room, userId);
    await registerJuror(room.treasury, { userId, walletAccountId, actor });
  }
  const sweep = () =>
    syncJurors(room.treasury, (error) => {
      throw error;
    });
  await sweep();
  await room.pass(Number(STANDING_TURNS) * LEDGER_TURN_SECONDS * 1000);
  ({ proposalId } = await passedProposal(room, grantOf(payee)));
  await act(room, PROPOSER, 'deal_opening', { proposalId });
  await dispute();
  await room.pass(43_200_000);
  const vote = (juror: { cookie: string; address: string }, more: object) =>
    req('POST', `/deals/${proposalId}/draft`, juror.cookie, {
      action_type: 'deal_ballot',
      actor: juror.address,
      payee_share: null,
      choice: 'payee',
      ...more,
    });
  const views = await Promise.all(jurors.map((one) => deal(one.cookie)));
  const juror = jurors[views.findIndex((one) => one.steps.includes('deal_ballot'))];
  if (juror === undefined) throw new Error('nobody was drawn');
  const reasons = 'All that was agreed is in the report, and it came in time.';
  expect((await vote(juror, { reasons: null })).status).toBe(400);
  expect((await vote(juror, { reasons: 'Yes.' })).status).toBe(400);
  const drafted = await vote(juror, { reasons });
  expect(drafted.status).toBe(200);
  const kept = () => room.treasury.duty.opinionsBy(juror.userId);
  expect(await kept()).toMatchObject([{ reasons, onAppeal: false, choice: 'payee', cast: false }]);
  const { message } = (await drafted.json()) as { message: Record<string, string> };
  await take(room, 'deal_ballot', message);
  expect(await kept()).toMatchObject([{ reasons, cast: true }]);
});

describe('/v1/juror', () => {
  const join = (who: Person & { cookie: string }) =>
    req('POST', '/juror', who.cookie, {
      wallet_account_id: who.walletAccountId,
      actor: who.address,
      accepts_public_record: true,
    });

  it('takes in who passed the identity check, and lets them leave', async () => {
    expect(await (await req('GET', '/juror', payee.cookie)).json()).toMatchObject({
      juror: { state: 'none', sides: [{ proposal_id: proposalId, side: 'payee' }] },
    });
    expect((await join(payee)).status).toBe(409);
    const entry = await req('POST', '/juror/entry', payee.cookie);
    expect(entry.status).toBe(200);
    const { juror } = (await entry.json()) as { juror: JurorStatus };
    expect(juror.service).toMatchObject({ passed: false, barred: null });
    const known = await room.treasury.duty.listCases();
    for (const { case_id: caseId } of juror.service.cases) {
      const choice = known.find((one) => one.caseId === caseId)?.answer;
      const body = { case_id: caseId, choice };
      expect((await req('POST', '/juror/answers', payee.cookie, body)).status).toBe(200);
    }
    expect((await req('POST', '/juror/entry', payee.cookie)).status).toBe(409);
    const joined = await join(payee);
    expect(joined.status).toBe(200);
    expect(await joined.json()).toMatchObject({ juror: { state: 'joining' } });
    const left = await req('DELETE', '/juror', payee.cookie);
    expect(await left.json()).toMatchObject({ juror: { state: 'none' } });
  });

  it('lets staff end a place for a bribe, and the juror ask for a review', async () => {
    await passEntry(room, payee.userId);
    await join(payee);
    const { cookie } = await seedUserWithSession(room.identity, { steward: true });
    const decide = (decision: string, by = cookie) =>
      req('POST', '/juries/decisions', by, { user_id: payee.userId, decision, note: 'A message.' });
    const oversight = async (by = cookie) => req('GET', '/juries/oversight', by);
    expect((await oversight(payee.cookie)).status).toBe(403);
    expect((await decide('bribery', payee.cookie)).status).toBe(403);
    expect(await (await oversight()).json()).toMatchObject({ reviews: [], doubtful: [] });
    expect((await decide('cleared')).status).toBe(409);
    expect((await decide('bribery')).status).toBe(200);
    expect(await (await req('GET', '/juror', payee.cookie)).json()).toMatchObject({
      juror: { state: 'none', service: { barred: 'bribery', review: 'none' } },
    });
    expect((await join(payee)).status).toBe(403);
    const ask = () => req('POST', '/juror/review', payee.cookie, { statement: 'It was a gift.' });
    expect(await (await ask()).json()).toMatchObject({
      juror: { service: { review: 'requested' } },
    });
    expect((await ask()).status).toBe(409);
    expect(await (await oversight()).json()).toMatchObject({
      reviews: [{ user_id: payee.userId, ended_because: 'A message.' }],
    });
    expect(await (await decide('cleared')).json()).toMatchObject({ reviews: [] });
  });

  it('refuses who did not', async () => {
    const unchecked = await signedIn(7, false);
    const res = await join(unchecked);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: 'kyc_required' } });
  });
});
