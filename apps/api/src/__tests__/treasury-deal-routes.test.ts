// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Held grants and juries over HTTP: who may read a held grant and act on it, and
// that nobody becomes a juror without the identity check.

import type { DealView } from '@licio/shared';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createV1Routes } from '../routes/v1.js';
import { syncJurors } from '../treasury/jurors.js';
import { resetTreasuryServicesForTests } from '../treasury/services.js';
import { seedUserWithSession } from './event-test-helpers.js';
import { resetKnomosisFixture } from './knomosis-test-helpers.js';
import {
  act,
  linkWallet,
  type OpenedRoom,
  type Person,
  PROPOSER,
  passedProposal,
  person,
  roomForGrantsOf,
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
  ({ proposalId } = await passedProposal(room, {
    requested_amount: '300000000',
    recipient_ref: payee.address,
    requested_action: {
      kind: 'grant',
      held: {
        deliver_by: new Date(room.knomosis.now() + 60 * 86_400_000).toISOString(),
        fallback_share: '200000000',
      },
    },
  }));
  await act(room, PROPOSER, 'deal_opening', { proposalId });
});
afterEach(() => {
  resetTreasuryServicesForTests();
  resetKnomosisFixture();
});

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
    const joined = await join(payee);
    expect(joined.status).toBe(200);
    expect(await joined.json()).toMatchObject({ juror: { state: 'joining' } });
    const left = await req('DELETE', '/juror', payee.cookie);
    expect(await left.json()).toMatchObject({ juror: { state: 'none' } });
  });

  it('refuses who did not', async () => {
    const unchecked = await signedIn(7, false);
    const res = await join(unchecked);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: 'kyc_required' } });
  });
});
