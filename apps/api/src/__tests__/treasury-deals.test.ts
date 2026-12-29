// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Held grants and juries end to end on the server: a room sets a grant aside,
// the sides offer, drawn jurors decide, the loser appeals, and the money lands.

import { DEAL_DAY_TURNS, LEDGER_TURN_SECONDS, STANDING_TURNS } from '@licio/governance';
import { type DealStep, type DealView, ledgerTreasuryAccount } from '@licio/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eraseTreasuryData, exportTreasuryData } from '../treasury/data-rights.js';
import { dealsOf, dealView, saveDealFile, saveDealReply } from '../treasury/deals.js';
import { buildAccountingExport } from '../treasury/export.js';
import { jurorStatus, registerJuror, syncJurors, withdrawJuror } from '../treasury/jurors.js';
import { createProductionProposal } from '../treasury/proposals.js';
import { LOCAL_DEPLOYMENT, USDC } from './knomosis-test-helpers.js';
import {
  accountOf,
  act,
  DAY,
  draft,
  endDiscussion,
  grantDraft,
  linkWallet,
  type OpenedRoom,
  PAYEE,
  type Person,
  PROPOSER,
  passEntry,
  passedProposal,
  person,
  ROOM,
  roomForGrantsOf,
  STEWARD,
  STRANGER,
} from './treasury-test-helpers.js';

const GRANT = 300_000_000n;
const FALLBACK = 200_000_000n;
const DEPOSIT = 30_000_000n;
const TURN_MS = LEDGER_TURN_SECONDS * 1000;
const JURORS = [6, 7, 8, 9].map(person);
const extra = (n: number): Person => ({
  userId: `0000000${n}-0000-4000-8000-00000000000a`,
  address: `0x${`a${n}`.repeat(20)}`,
  walletAccountId: `0000000${n}-1111-4111-8111-00000000000a`,
});
const POOL = [...JURORS, ...[1, 2, 3, 4, 5, 6, 7, 8].map(extra)];

let room: OpenedRoom;
let proposalId: string;

const inDays = (days: number): string => new Date(room.knomosis.now() + days * DAY).toISOString();
const held = (days = 30) => ({
  requested_amount: `${GRANT}`,
  requested_action: {
    kind: 'grant',
    held: { deliver_by: inDays(days), fallback_share: `${FALLBACK}`, checks: ['It is there.'] },
  },
});
const sweep = () =>
  syncJurors(room.treasury, (error) => {
    throw error;
  });
const balance = async (account: string): Promise<bigint> => {
  const read = await room.gateway.getBalances(account);
  return read.kind === 'ok' ? BigInt(read.value.balances[USDC] ?? 0) : 0n;
};
const view = async (who: Person | null, id = proposalId): Promise<DealView> => {
  const read = await dealView(room.treasury, id, who?.userId ?? null, async () => true);
  if ('code' in read) throw new Error(read.code);
  return read.deal;
};
const write = (who: Person, body: string) =>
  saveDealFile(room.treasury, { proposalId, userId: who.userId, body });
const step = (who: Person, type: DealStep, of: Parameters<typeof draft>[3] = {}) =>
  act(room, who, type, { proposalId, ...of });
const offer = async (who: Person, share: bigint) => {
  expect(await write(who, `What ${who.userId} says.`)).toEqual({ ok: true });
  await step(who, 'deal_offer', { payeeShare: `${share}` });
};
const join = (who: Person) =>
  registerJuror(room.treasury, {
    userId: who.userId,
    walletAccountId: who.walletAccountId,
    actor: who.address,
  });

/** Every juror with a seat votes for one side, until the jury has decided. */
async function decide(choice: 'payer' | 'payee', on: 'ruling' | 'appeal'): Promise<Person[]> {
  const voted: Person[] = [];
  for (let day = 0; day < 10; day += 1) {
    for (const who of POOL) {
      const deal = await view(who);
      if (deal[on] !== null || !deal.steps.includes('deal_ballot')) continue;
      await step(who, 'deal_ballot', { choice });
      voted.push(who);
    }
    if ((await view(null))[on] !== null) return voted;
    // From the seventh day on, more seats open.
    await room.pass(DAY);
  }
  throw new Error('the jury did not decide');
}

/** The money of a deal, wherever it is, stays the same. */
async function open(): Promise<void> {
  ({ proposalId } = await passedProposal(room, held()));
  await act(room, PROPOSER, 'deal_opening', { proposalId });
}

beforeEach(async () => {
  room = await roomForGrantsOf(GRANT);
  for (const who of [PAYEE, ...POOL]) await linkWallet(room.treasury, who);
  room.gateway.setBalance(await accountOf(room, PAYEE), USDC, `${GRANT}`);
  room.gateway.setBalance(await accountOf(room, STEWARD), USDC, `${GRANT}`);
  await sweep();
  for (const { userId } of POOL) await passEntry(room, userId);
  for (const who of POOL) expect(await join(who)).toEqual({ ok: true });
  await sweep();
  await room.pass(Number(STANDING_TURNS) * TURN_MS);
});

describe('a held grant', () => {
  it('is paid in full when the room is content', async () => {
    const treasury = ledgerTreasuryAccount(room.record.ledgerRoom);
    const payee = await accountOf(room, PAYEE);
    const before = await balance(payee);
    await open();
    expect(await balance(treasury)).toBe(GRANT * 9n - DEPOSIT);
    expect(await view(PAYEE)).toMatchObject({ stage: 'open', viewer: 'payee', on_appeal: false });
    expect((await view(PAYEE)).steps).toEqual(['deal_accept', 'deal_close']);
    await step(PAYEE, 'deal_accept');
    const steward = await view(STEWARD);
    expect(steward).toMatchObject({
      stage: 'running',
      viewer: 'payer',
      gives_up: { to_payee: `${GRANT}`, to_payer: `${DEPOSIT}` },
      deposit: `${DEPOSIT}`,
    });
    await step(STEWARD, 'deal_close');
    expect(await balance(payee)).toBe(before + GRANT);
    expect(await balance(treasury)).toBe(GRANT * 9n);
    expect(await view(null)).toMatchObject({
      stage: 'closed',
      steps: [],
      viewer: null,
      result: { to_payee: `${GRANT}`, to_payer: `${DEPOSIT}`, to_appellant: '0' },
    });
  });

  it('goes back to the room when nobody accepts it, whoever closes it', async () => {
    await open();
    await room.pass(31 * DAY);
    expect((await view(STRANGER)).stage).toBe('final');
    expect((await view(STRANGER)).steps).toEqual(['deal_close']);
    await step(STRANGER, 'deal_close');
    expect((await view(null)).result).toMatchObject({ to_payee: '0' });
    expect(await balance(ledgerTreasuryAccount(room.record.ledgerRoom))).toBe(GRANT * 10n);
  });

  it('goes to a jury and an appeal, and the loser pays both', async () => {
    const treasury = ledgerTreasuryAccount(room.record.ledgerRoom);
    const told: string[] = [];
    room.treasury.notifyUser = async (userId) => {
      told.push(userId);
    };
    room.treasury.shortenCaseFile = async ({ body }) => `Short: ${body}`;
    await open();
    await step(PAYEE, 'deal_accept');
    await offer(PAYEE, 240_000_000n);
    expect(told).toEqual(expect.arrayContaining([PAYEE.userId, STEWARD.userId]));

    // The other side sees the offer, which is public, but not the file.
    const steward = await view(STEWARD);
    expect(steward).toMatchObject({ stage: 'answering', files: [] });
    expect(steward.offers).toEqual({ payer: null, payee: '240000000' });
    expect((await view(PAYEE)).files).toMatchObject([{ side: 'payee', filed: true }]);
    expect(await write(PAYEE, 'Something else.')).toMatchObject({ code: 'file_fixed' });
    await offer(STEWARD, 90_000_000n);
    expect((await view(null)).files).toHaveLength(2);
    expect((await view(null)).stage).toBe('drawing');

    // Each side can answer the other's file once, and nobody else can.
    expect(await view(PAYEE)).toMatchObject({ can_reply: true, checks: ['It is there.'] });
    expect((await view(STRANGER)).can_reply).toBe(false);
    const reply = (who: Person, text: string) =>
      saveDealReply(room.treasury, { proposalId, userId: who.userId, reply: text });
    expect(await reply(PAYEE, 'It was there.')).toEqual({ ok: true });
    expect(await reply(PAYEE, 'And again.')).toMatchObject({ code: 'reply_fixed' });
    expect(await reply(STRANGER, 'I think so.')).toMatchObject({ code: 'not_found' });
    expect(await view(PAYEE)).toMatchObject({ can_reply: false });
    expect((await view(null)).files.find((one) => one.side === 'payee')?.reply).toBe(
      'It was there.',
    );

    // A jury is drawn six to twelve hours later and told once.
    await room.pass(DAY / 2);
    told.length = 0;
    await sweep();
    const drawn = [...told];
    expect(drawn.length).toBeGreaterThan(0);
    await sweep();
    expect(told).toEqual(drawn);
    expect((await view(null)).files[0]?.summary).toMatch(/^Short: /);
    const juror = POOL.find((who) => who.userId === drawn[0]) as Person;
    expect(await view(juror)).toMatchObject({ stage: 'voting', viewer: 'juror', ruling: null });
    expect(await jurorStatus(room.treasury, juror.userId)).toMatchObject({
      status: { state: 'juror', cases: [{ proposal_id: proposalId, pay: '5000000' }] },
    });
    // The bar for governance is asked again for a ballot.
    room.treasury.governanceEligibility = async () => ({ code: 'kyc_required', message: 'No.' });
    expect(await draft(room, juror, 'deal_ballot', { proposalId, choice: 'payee' })).toMatchObject({
      code: 'ROLE_INSUFFICIENT',
    });
    room.treasury.governanceEligibility = async () => null;
    expect(await reply(STEWARD, 'Too late.')).toMatchObject({ code: 'reply_fixed' });
    const reasons = 'The report has what was agreed, and the room does not say what is missing.';
    for (const { userId } of POOL) {
      const updatedAt = new Date(room.treasury.now()).toISOString();
      const opinion = { proposalId, onAppeal: false, userId, reasons, updatedAt };
      await room.treasury.duty.saveOpinion({ ...opinion, choice: 'payee' });
      await room.treasury.duty.saveOpinion({
        ...opinion,
        choice: 'payer',
        reasons: 'Another draft.',
      });
    }
    expect((await view(null)).reasons).toEqual([]);
    const first = await decide('payee', 'ruling');
    expect(first).toHaveLength(2);
    // The reasons of those who voted, with the choice that the ledger has.
    expect((await view(PAYEE)).reasons).toEqual(
      first.map(() => ({ on_appeal: false, choice: 'payee', text: reasons })),
    );
    expect(await view(STEWARD)).toMatchObject({
      stage: 'ruled',
      ruling: { winner: 'payee', for_payee: 2, for_payer: 0 },
      steps: ['deal_appeal'],
    });
    expect((await view(PAYEE)).steps).toEqual([]);

    // The steward appeals for the room, and loses again.
    const paidIn = await balance(await accountOf(room, STEWARD));
    await step(STEWARD, 'deal_appeal');
    expect(await balance(await accountOf(room, STEWARD))).toBe(paidIn - 35_000_000n);
    await room.pass(DAY / 2);
    // Who decides the appeal is not shown what the first jury said.
    const seen = await Promise.all(POOL.map((who) => view(who)));
    const judges = seen.filter((deal) => deal.steps.includes('deal_ballot'));
    expect(judges.length).toBeGreaterThan(0);
    for (const deal of judges) {
      expect(deal).toMatchObject({ ruling: null, ruling_hidden: true, reasons: [] });
    }
    expect(await view(null)).toMatchObject({ ruling_hidden: false, ruling: { winner: 'payee' } });
    // Once the others have decided it, a juror who has not voted has one more day.
    await sweep();
    const waits = POOL[seen.findIndex((deal) => deal.steps.includes('deal_ballot'))] as Person;
    const getDeal = room.gateway.getDeal.bind(room.gateway);
    const decidedNow = vi.spyOn(room.gateway, 'getDeal').mockImplementation(async (...args) => {
      const read = await getDeal(...args);
      if (read.kind !== 'ok' || read.value.appeal === null) return read;
      const { appeal, turn } = read.value;
      const decided = { winner: 'payee' as const, turn };
      return { ...read, value: { ...read.value, appeal: { ...appeal, decided } } };
    });
    const status = await jurorStatus(room.treasury, waits.userId);
    const [listed] = status.ok ? status.status.cases : [];
    const before = Date.parse(listed?.decide_before ?? '') - room.knomosis.now();
    expect(before).toBeGreaterThan(DAY - 2 * TURN_MS);
    expect(before).toBeLessThanOrEqual(DAY);
    decidedNow.mockRestore();
    const second = await decide('payee', 'appeal');
    expect(second).toHaveLength(8);
    // The jurors who have not voted yet have one more day.
    const decided = await view(PAYEE);
    expect(decided).toMatchObject({ stage: 'voting', on_appeal: true, closing: null });
    expect(decided.appeal).toMatchObject({ winner: 'payee', for_payee: 8, for_payer: 0 });
    expect(Date.parse(decided.stage_ends_at ?? '') - room.knomosis.now()).toBeLessThanOrEqual(DAY);
    await room.pass(DAY + TURN_MS);
    const done = await view(PAYEE);
    expect(done).toMatchObject({ stage: 'final', appeal: { winner: 'payee' } });
    // The steward gets the rest of the bond back, so their wallet is checked too.
    const close = await step(PAYEE, 'deal_close');
    expect(close).toMatchObject({ toAppellant: '16333336' });
    expect(close['appellantAddress']?.toLowerCase()).toBe(STEWARD.address.toLowerCase());
    // The first jury's two ballots come out of the room's deposit, and the
    // appeal's eight out of the bond.
    expect((await view(null)).result).toEqual({
      to_payee: `${240_000_000n + DEPOSIT}`,
      to_payer: `${60_000_000n + DEPOSIT - 10_000_000n}`,
      to_appellant: '16333336',
    });
    expect(await balance(treasury)).toBe(GRANT * 10n - 240_000_000n - 10_000_000n);
    expect(await room.treasury.proposals.listOpenDeals()).toEqual([]);
    await sweep();
    expect(await jurorStatus(room.treasury, juror.userId)).toMatchObject({ status: { cases: [] } });

    // Everybody who was drawn is remembered, also who never voted.
    for (const [n, who] of POOL.entries()) {
      if (!seen[n]?.steps.includes('deal_ballot')) continue;
      expect(await room.treasury.duty.drawsOf(who.userId)).toEqual([proposalId]);
    }
    // The ruling does not go with the accounts of those who made it.
    for (const { userId } of [...first, ...second]) await eraseTreasuryData(room.treasury, userId);

    // A month later others can practise on it.
    const made = async () =>
      (await room.treasury.duty.listCases()).find((one) => one.proposalId === proposalId);
    expect(await made()).toBeUndefined();
    await room.pass(31 * DAY);
    await sweep();
    expect(await made()).toMatchObject({ withheld: false, ruled: 'payee', answer: null });
  });

  it('lets a juror who changed wallets decide the cases of the one before', async () => {
    await open();
    await step(PAYEE, 'deal_accept');
    await offer(STEWARD, 100_000_000n);
    await offer(PAYEE, 240_000_000n);
    let drawn: Person | undefined;
    for (let day = 0; day < 6 && drawn === undefined; day += 1) {
      await room.pass(DAY);
      for (const who of POOL) {
        if ((await view(who)).steps.includes('deal_ballot')) drawn ??= who;
      }
    }
    if (drawn === undefined) throw new Error('no juror was drawn');
    await sweep();
    const other = { ...extra(9), userId: drawn.userId };
    await linkWallet(room.treasury, other);
    await withdrawJuror(room.treasury, drawn.userId);
    expect(await join(other)).toEqual({ ok: true });
    await sweep();
    expect(await jurorStatus(room.treasury, drawn.userId)).toMatchObject({
      status: { state: 'juror', cases: [{ proposal_id: proposalId }] },
    });
    // Also when they may not read the room.
    const read = await dealView(room.treasury, proposalId, drawn.userId, async () => false);
    expect(read).toMatchObject({ deal: { viewer: 'juror', steps: ['deal_ballot'] } });
    await step(drawn, 'deal_ballot', { choice: 'payee' });
    expect((await view(drawn)).steps).toEqual([]);
  });

  it('gives no place to who takes over the account of a juror', async () => {
    await open();
    await step(PAYEE, 'deal_accept');
    await offer(STEWARD, 100_000_000n);
    await offer(PAYEE, 240_000_000n);
    let drawn: Person | undefined;
    for (let day = 0; day < 6 && drawn === undefined; day += 1) {
      await room.pass(DAY);
      for (const who of POOL) {
        if ((await view(who)).steps.includes('deal_ballot')) drawn ??= who;
      }
    }
    if (drawn === undefined) throw new Error('no juror was drawn');
    await linkWallet(room.treasury, STRANGER);
    const { getAccount, getAccountByAddress } = room.gateway;
    const account = await accountOf(room, drawn);
    let away = false;
    room.gateway.getAccount = async (id) => {
      const read = await getAccount.call(room.gateway, id);
      if (away) return { kind: 'unavailable', detail: 'away' };
      return read.kind === 'ok' && id === account
        ? { ...read, value: { ...read.value, signerAddress: STRANGER.address } }
        : read;
    };
    room.gateway.getAccountByAddress = (address) =>
      address.toLowerCase() === STRANGER.address.toLowerCase()
        ? room.gateway.getAccount(account)
        : getAccountByAddress.call(room.gateway, address);
    const vote = { proposalId, choice: 'payee' } as const;
    expect(await draft(room, STRANGER, 'deal_ballot', vote)).toMatchObject({
      code: 'ROLE_INSUFFICIENT',
      message: 'This wallet is not the one that can do that.',
    });
    // The ledger being away ends nobody's place; a new signer does.
    away = true;
    await expect(sweep()).rejects.toThrow('could not be read');
    away = false;
    const state = async () => {
      const read = await jurorStatus(room.treasury, (drawn as Person).userId);
      return 'code' in read ? read.code : read.status.state;
    };
    expect(await state()).toBe('juror');
    await sweep();
    expect(await state()).toBe('joining');
  });

  it('keeps a side with a second wallet off its own jury', async () => {
    await open();
    await step(PAYEE, 'deal_accept');
    await offer(STEWARD, 100_000_000n);
    await offer(PAYEE, 240_000_000n);
    const seated = async () => {
      for (const who of POOL) if ((await view(who)).steps.includes('deal_ballot')) return who;
      await room.pass(DAY);
      return null;
    };
    let drawn = await seated();
    for (let day = 0; day < 6 && drawn === null; day += 1) drawn = await seated();
    if (drawn === null) throw new Error('no juror was drawn');
    await sweep();
    const ballot = { proposalId, choice: 'payee' as const };
    expect(await draft(room, drawn, 'deal_ballot', ballot)).toMatchObject({ ok: true });
    // The payee's wallet turns out to be the same person's.
    const { wallets } = room.treasury;
    const listByUser = wallets.listByUser.bind(wallets);
    const { userId } = drawn;
    wallets.listByUser = async (id, all) => [
      ...(await listByUser(id, all)),
      ...(id === userId ? await listByUser(PAYEE.userId, all) : []),
    ];
    expect(await draft(room, drawn, 'deal_ballot', ballot)).toMatchObject({
      message: 'A side of the dispute cannot decide it.',
    });
    expect((await view(drawn)).steps).not.toContain('deal_ballot');
    expect(await jurorStatus(room.treasury, drawn.userId)).toMatchObject({
      status: { cases: [] },
    });
  });

  it('leaves out a deal in a token that it does not know', async () => {
    const deals = async () => (await dealsOf(room.treasury, PAYEE.userId)).length;
    await open();
    expect(await deals()).toBe(1);
    const { proposals } = room.treasury;
    const getById = proposals.getById.bind(proposals);
    const listOpenDeals = proposals.listOpenDeals.bind(proposals);
    proposals.getById = async (id) => {
      const row = await getById(id);
      return row === null ? null : { ...row, asset: null };
    };
    proposals.listOpenDeals = async () =>
      (await listOpenDeals()).map((row) => ({ ...row, asset: null }));
    expect(await deals()).toBe(0);
    expect(await dealView(room.treasury, proposalId, PAYEE.userId, async () => true)).toMatchObject(
      { code: 'not_found' },
    );
    expect(await draft(room, PAYEE, 'deal_accept', { proposalId })).toMatchObject({
      code: 'PAYLOAD_MISMATCH',
    });
  });

  it('belongs to whoever signs for the payee now', async () => {
    await open();
    await step(PAYEE, 'deal_accept');
    const { getAccount } = room.gateway;
    const account = await accountOf(room, PAYEE);
    const signerAddress = STRANGER.address.toLowerCase();
    room.gateway.getAccount = async (id) => {
      const read = await getAccount.call(room.gateway, id);
      return read.kind === 'ok' && id === account
        ? { ...read, value: { ...read.value, signerAddress } }
        : read;
    };
    // The grant is theirs, and no longer the one before's.
    await linkWallet(room.treasury, STRANGER);
    expect(await dealsOf(room.treasury, STRANGER.userId)).toMatchObject([{ side: 'payee' }]);
    expect(await dealsOf(room.treasury, PAYEE.userId)).toEqual([]);
    expect(await draft(room, STEWARD, 'deal_close', { proposalId })).toMatchObject({
      message: { recipient: signerAddress, recipientAccount: account },
    });
  });

  it('counts the deposit for a jury against the caps of the room', async () => {
    const propose = (amount: bigint) =>
      createProductionProposal(room.treasury, {
        roomId: ROOM,
        userId: PROPOSER.userId,
        create: grantDraft({ ...held(), requested_amount: `${amount}` }),
      });
    // The room's cap is this grant, and the deposit is a tenth of it.
    room = await roomForGrantsOf(GRANT / 10n);
    await linkWallet(room.treasury, PAYEE);
    await accountOf(room, PAYEE);
    await sweep();
    const treasury = ledgerTreasuryAccount(room.record.ledgerRoom);
    room.gateway.setBalance(treasury, USDC, `${GRANT * 10n}`);
    expect(await propose(GRANT)).toMatchObject({ code: 'per_action_cap_exceeded' });
    expect(await propose((GRANT * 9n) / 10n)).toMatchObject({ ok: true });
  });

  it('does not take a deal with other terms for the one that was agreed', async () => {
    await open();
    const { getDeal } = room.gateway;
    room.gateway.getDeal = async (payer, deal) => {
      const read = await getDeal.call(room.gateway, payer, deal);
      if (read.kind !== 'ok') return read;
      const terms = { ...read.value.terms, fallbackShare: 0n };
      return { ...read, value: { ...read.value, terms } };
    };
    expect(await view(PAYEE)).toMatchObject({ stage: 'unavailable', steps: [] });
    expect(await draft(room, PAYEE, 'deal_accept', { proposalId })).toMatchObject({
      code: 'GATEWAY_UNAVAILABLE',
    });
  });

  it('reports what comes back when it does, not in the period it left in', async () => {
    const treasuryId = room.record.treasuryId;
    const books = async (from: number, to: number) => {
      const built = await buildAccountingExport(room.treasury, {
        roomId: ROOM,
        periodStartIso: new Date(from).toISOString(),
        periodEndIso: new Date(to).toISOString(),
      });
      if (!built.ok) throw new Error(built.message);
      return built.export.rows.map((row) => [row.event_kind, row.amount]);
    };
    const start = room.knomosis.now();
    await open();
    await step(PAYEE, 'deal_accept');
    await room.treasury.snapshots.append({
      snapshotId: '99999999-9999-4999-8999-999999999999',
      treasuryId,
      asset: 'USDC',
      productLedgerBalance: '0',
      receiptsBalance: '0',
      onchainObservedBalance: '0',
      gap: '0',
      explanation: null,
      result: 'synced',
      observedAt: new Date(start).toISOString(),
    });
    const between = room.knomosis.now() + DAY;
    const left = ['disbursement', `${GRANT + DEPOSIT}`];
    expect(await books(start, between)).toEqual([left]);
    await room.pass(31 * DAY);
    await step(PAYEE, 'deal_close');
    const end = room.knomosis.now() + 1;
    const back = ['return', `${GRANT + DEPOSIT - FALLBACK}`];
    expect(await books(start, between)).toEqual([left]);
    expect(await books(between, end)).toEqual([back]);
    expect(await books(start, end)).toEqual([left, back]);
  });

  it('settles in the middle when the offers are close', async () => {
    await open();
    await step(PAYEE, 'deal_accept');
    await offer(STEWARD, 200_000_000n);
    await offer(PAYEE, 210_000_000n);
    expect(await view(null)).toMatchObject({
      stage: 'final',
      closing: { to_payee: `${205_000_000n + DEPOSIT}` },
    });
  });

  it('takes the only offer when the other side is silent, and the signed share without any', async () => {
    await open();
    await step(PAYEE, 'deal_accept');
    await offer(PAYEE, 250_000_000n);
    await room.pass(3 * DAY + TURN_MS);
    expect((await view(null)).closing).toMatchObject({ to_payee: `${250_000_000n + DEPOSIT}` });
    await step(STRANGER, 'deal_close');
    await open();
    await step(PAYEE, 'deal_accept');
    await room.pass(31 * DAY);
    expect((await view(null)).closing).toMatchObject({ to_payee: `${FALLBACK}` });
  });

  it('lets each side do only its own steps', async () => {
    await open();
    const ask = (who: Person, type: DealStep, of = {}) =>
      draft(room, who, type, { proposalId, ...of });
    expect(await ask(STEWARD, 'deal_accept')).toMatchObject({ code: 'ROLE_INSUFFICIENT' });
    expect(await ask(STRANGER, 'deal_close')).toMatchObject({ code: 'ROLE_INSUFFICIENT' });
    expect(await ask(STEWARD, 'deal_offer', { payeeShare: '1' })).toMatchObject({
      code: 'POLICY_CONFLICT',
    });
    await step(PAYEE, 'deal_accept');
    expect(await ask(PAYEE, 'deal_accept')).toMatchObject({ code: 'POLICY_CONFLICT' });
    expect(await ask(PAYEE, 'deal_offer', { payeeShare: '1' })).toMatchObject({
      message: 'Write what the jurors should know first.',
    });
    await write(PAYEE, 'All of it was delivered.');
    expect(await ask(PAYEE, 'deal_offer', { payeeShare: `${GRANT + 1n}` })).toMatchObject({
      code: 'PAYLOAD_MISMATCH',
    });
    room.gateway.setBalance(await accountOf(room, PAYEE), USDC, '1');
    expect(await ask(PAYEE, 'deal_offer', { payeeShare: '1' })).toMatchObject({
      code: 'CAP_EXCEEDED',
    });
    expect(await ask(PAYEE, 'deal_ballot', { choice: 'payee' })).toMatchObject({
      code: 'ROLE_INSUFFICIENT',
    });
    expect(await ask(PAYEE, 'deal_appeal')).toMatchObject({ code: 'POLICY_CONFLICT' });
    expect(await write(STRANGER, 'Me too.')).toMatchObject({ code: 'not_found' });
    expect(await dealsOf(room.treasury, PAYEE.userId)).toMatchObject([{ side: 'payee' }]);
    expect(await dealsOf(room.treasury, STEWARD.userId)).toMatchObject([{ side: 'payer' }]);
    expect(await dealsOf(room.treasury, STRANGER.userId)).toEqual([]);
    // A new steward does not take over a deal that names the one before.
    room.treasury.rooms.isSteward = async (_, userId) => userId === STRANGER.userId;
    expect(await dealsOf(room.treasury, STEWARD.userId)).toMatchObject([{ side: 'payer' }]);
    expect(await dealsOf(room.treasury, STRANGER.userId)).toEqual([]);
    const hidden = await dealView(room.treasury, proposalId, STRANGER.userId, async () => false);
    expect(hidden).toMatchObject({ code: 'not_found' });
  });

  it('is refused when its terms cannot work', async () => {
    const propose = async (create: ReturnType<typeof held>) =>
      createProductionProposal(room.treasury, {
        roomId: ROOM,
        userId: PROPOSER.userId,
        create: grantDraft(create),
      });
    const codeOf = async (create: ReturnType<typeof held>) => {
      const made = await propose(create);
      return made.ok ? null : made.code;
    };
    const base = held();
    expect(await codeOf(held(1))).toBe('held_too_soon');
    expect(await codeOf({ ...base, requested_amount: '14999999' })).toBe('held_terms_invalid');
    const small = { ...base.requested_action, held: { ...base.requested_action.held } };
    small.held.fallback_share = '1';
    expect(await codeOf({ requested_amount: '14999999', requested_action: small })).toBe(
      'held_too_small',
    );
    expect(await codeOf({ requested_amount: '1000000001', requested_action: small })).toBe(
      'held_too_large',
    );
    // The deposit has to be there too.
    room.gateway.setBalance(ledgerTreasuryAccount(room.record.ledgerRoom), USDC, `${GRANT}`);
    expect(await codeOf(base)).toBe('insufficient_funds');
    const made = await propose({ ...base, requested_amount: '270000000' });
    expect(made).toMatchObject({ ok: true, proposal: { ledgerEffect: { kind: 'deal' } } });
    if (!made.ok) return;
    expect(await view(null, made.proposal.proposalId)).toMatchObject({ stage: 'unopened' });
    // The terms stay as they were agreed, however late the vote is opened.
    await endDiscussion(room);
    expect(
      await draft(room, STEWARD, 'deal_proposal', { proposalId: made.proposal.proposalId }),
    ).toMatchObject({ ok: true });
  });

  it('says what the ledger being away hides', async () => {
    await open();
    room.treasury.gateway = () => null;
    expect(await view(null)).toMatchObject({ stage: 'unavailable', steps: [], closing: null });
    expect(await jurorStatus(room.treasury, STEWARD.userId)).toMatchObject({
      code: 'gateway_unavailable',
    });
  });
});

describe('the pool of jurors', () => {
  const placeOf = async (who: Person) =>
    (await room.treasury.jurors.listByUser(LOCAL_DEPLOYMENT.deployment_id, who.userId))[0]?.place;
  const status = async (who: Person) => {
    const read = await jurorStatus(room.treasury, who.userId);
    return 'code' in read ? read.code : read.status.state;
  };
  const pool = async () => {
    const read = await room.gateway.getJuryPool('1');
    return read.kind === 'ok' ? read.value.places : null;
  };

  it('gives one person one place, which nobody else gets when they leave', async () => {
    const [leaver] = POOL as [Person];
    expect(await pool()).toBe(BigInt(POOL.length));
    expect(await status(leaver)).toBe('juror');
    await sweep();
    expect(await pool()).toBe(BigInt(POOL.length));
    const place = await placeOf(leaver);
    await withdrawJuror(room.treasury, leaver.userId);
    expect(await status(leaver)).toBe('leaving');
    await sweep();
    expect(await status(leaver)).toBe('none');

    // A new juror gets the next place, however long the one before is empty.
    await linkWallet(room.treasury, STRANGER);
    await passEntry(room, STRANGER.userId);
    expect(await join(STRANGER)).toEqual({ ok: true });
    expect(await status(STRANGER)).toBe('joining');
    await sweep();
    expect(await placeOf(STRANGER)).toBe(`${POOL.length}`);
    await room.pass(Number(60n * DEAL_DAY_TURNS) * TURN_MS);
    await passEntry(room, PAYEE.userId);
    expect(await join(PAYEE)).toEqual({ ok: true });
    await sweep();
    expect(await placeOf(PAYEE)).toBe(`${POOL.length + 1}`);
    expect(await status(PAYEE)).toBe('juror');
    expect(await room.gateway.getJuryPlace('1', place ?? '')).toMatchObject({
      value: { juror: await accountOf(room, leaver), left: null },
    });
    expect(await placeOf(leaver)).toBeUndefined();
  });

  it('takes no place for somebody who leaves while it is at work', async () => {
    await linkWallet(room.treasury, STRANGER);
    await passEntry(room, STRANGER.userId);
    expect(await join(STRANGER)).toEqual({ ok: true });
    const { jurors, registrar } = room.treasury;
    const claim = jurors.claimPlace.bind(jurors);
    jurors.claimPlace = async (...asked) => {
      await withdrawJuror(room.treasury, STRANGER.userId);
      return claim(...asked);
    };
    await sweep();
    expect(await pool()).toBe(BigInt(POOL.length));
    expect(await placeOf(STRANGER)).toBeNull();

    // Who leaves once it is claimed is remembered until the request is decided.
    jurors.claimPlace = claim;
    expect(await join(STRANGER)).toEqual({ ok: true });
    const setPlace = registrar.setPlace.bind(registrar);
    let late = async (): Promise<unknown> => null;
    registrar.setPlace = async (asked) => {
      late = () => setPlace(asked);
      return 'unavailable';
    };
    await sweep();
    registrar.setPlace = setPlace;
    await withdrawJuror(room.treasury, STRANGER.userId);
    await sweep();
    await late();
    expect(await status(STRANGER)).toBe('leaving');
    await sweep();
    expect(await status(STRANGER)).toBe('none');
  });

  it('remembers a juror who left for the deals that were opened before', async () => {
    await open();
    await step(PAYEE, 'deal_accept');
    for (const who of POOL) await withdrawJuror(room.treasury, who.userId);
    await sweep();
    await room.pass(2 * DAY);
    await sweep();
    // The jury was fixed when the deal was opened, whatever the registrar does since.
    await offer(STEWARD, 100_000_000n);
    await offer(PAYEE, 240_000_000n);
    await room.pass(DAY);
    expect(await decide('payee', 'ruling')).toHaveLength(2);
    await room.pass(DAY + TURN_MS);
    await step(STRANGER, 'deal_close');
    await sweep();
    expect(await room.treasury.jurors.listAll(LOCAL_DEPLOYMENT.deployment_id)).toEqual([]);
  });

  it('asks again for the place that a slow request was for', async () => {
    await linkWallet(room.treasury, STRANGER);
    const { registrar } = room.treasury;
    const setPlace = registrar.setPlace.bind(registrar);
    const sent: Parameters<typeof setPlace>[0][] = [];
    registrar.setPlace = async (asked) => {
      sent.push(asked);
      return 'accepted';
    };
    for (const { userId } of [STRANGER, PAYEE]) await passEntry(room, userId);
    for (const who of [STRANGER, PAYEE]) expect(await join(who)).toEqual({ ok: true });
    await sweep();
    await sweep();
    expect(sent.slice(2)).toEqual(sent.slice(0, 2));
    // Both arrive in the end, and nobody has two places.
    registrar.setPlace = setPlace;
    for (const asked of sent) await setPlace(asked);
    await sweep();
    expect(await pool()).toBe(BigInt(POOL.length + 2));
    for (const who of [STRANGER, PAYEE]) expect(await status(who)).toBe('juror');
    // A request that never arrived is given up after a day.
    const [late] = POOL as [Person];
    await withdrawJuror(room.treasury, late.userId);
    await sweep();
    expect(await join(late)).toEqual({ ok: true });
    const { jurors } = room.treasury;
    const [row] = await jurors.listByUser(LOCAL_DEPLOYMENT.deployment_id, late.userId);
    await jurors.claimPlace(row?.jurorId ?? '', row?.place ?? null, '99', row?.updatedAt ?? '');
    await sweep();
    expect(await status(late)).toBe('joining');
    await room.pass(DAY + TURN_MS);
    await sweep();
    expect(await placeOf(late)).toBe(`${POOL.length + 2}`);
    expect(await status(late)).toBe('juror');
  });

  it('says when too many places are empty', async () => {
    const alerts: [string, Record<string, unknown>][] = [];
    room.treasury.alert = (event, meta) => alerts.push([event, meta]);
    // Ten places whose jurors are none of Licio's any more.
    for (let gone = 900; gone < 910; gone += 1) {
      const place = `${await pool()}`;
      await room.treasury.registrar.setPlace({ pool: '1', place, juror: `${gone}` });
    }
    await sweep();
    expect(alerts).toEqual([
      ['treasury.jury.pool_worn', { pool: '1', places: '22', seated: `${POOL.length}` }],
    ]);
  });

  it('asks who somebody is, and ends the place of who no longer qualifies', async () => {
    const [juror] = POOL as [Person];
    const denial = { code: 'kyc_required' as const, message: 'Verify your identity.' };
    room.treasury.governanceEligibility = async () => denial;
    await linkWallet(room.treasury, STRANGER);
    expect(await join(STRANGER)).toMatchObject({ code: 'juror_ineligible' });
    expect(await join({ ...STRANGER, address: PAYEE.address })).toMatchObject({
      code: 'wallet_not_active',
    });
    // Not knowing changes nothing.
    const errors: unknown[] = [];
    room.treasury.governanceEligibility = async () => ({
      code: 'eligibility_unavailable',
      message: 'Away.',
    });
    await syncJurors(room.treasury, (error) => errors.push(error));
    expect(errors).toHaveLength(POOL.length);
    expect(await status(juror)).toBe('juror');
    room.treasury.governanceEligibility = async (userId) =>
      userId === juror.userId ? denial : null;
    await sweep();
    expect(await status(juror)).toBe('joining');
  });

  it('keeps out of a pool that somebody else opened', async () => {
    const alerts: string[] = [];
    room.treasury.alert = (event) => alerts.push(event);
    const { registrar } = room.treasury;
    room.treasury.registrar = {
      account: async () => '999',
      setRole: (role) => registrar.setRole(role),
      openPool: (pool) => registrar.openPool(pool),
      setPlace: (place) => registrar.setPlace(place),
    };
    await sweep();
    expect(alerts).toEqual(['treasury.jury.pool_of_another']);
    const made = await createProductionProposal(room.treasury, {
      roomId: ROOM,
      userId: PROPOSER.userId,
      create: grantDraft(held()),
    });
    expect(made).toMatchObject({ code: 'no_jury_pool' });
  });

  it('gives a reply to who wrote it, when the account of the side has changed hands', async () => {
    await open();
    await step(PAYEE, 'deal_accept');
    await offer(PAYEE, 240_000_000n);
    await offer(STEWARD, 90_000_000n);
    const { dealFiles } = room.treasury;
    await dealFiles.setReply(proposalId, 'payee', 'It was there.', STRANGER.userId);
    const files = async (who: Person) =>
      (await exportTreasuryData(room.treasury, who.userId)).deal_files;
    expect(await files(PAYEE)).toMatchObject([{ body: `What ${PAYEE.userId} says.`, reply: null }]);
    expect(await files(STRANGER)).toMatchObject([{ body: null, reply: 'It was there.' }]);
    await eraseTreasuryData(room.treasury, STRANGER.userId);
    expect(await files(STRANGER)).toEqual([]);
    const shown = (await view(null)).files.find((one) => one.side === 'payee');
    expect(shown).toMatchObject({ body: `What ${PAYEE.userId} says.`, reply: null });
  });

  it('exports what somebody wrote, and erases it', async () => {
    await open();
    await step(PAYEE, 'deal_accept');
    await offer(PAYEE, 250_000_000n);
    expect(await join(PAYEE)).toMatchObject({ code: 'juror_untested' });
    await passEntry(room, PAYEE.userId);
    expect(await join(PAYEE)).toEqual({ ok: true });
    const data = await exportTreasuryData(room.treasury, PAYEE.userId);
    expect(data).toMatchObject({
      deal_files: [{ side: 'payee', filed: true }],
      juror_places: [{ wanted: true }],
      practice: [{ week: null }, { week: null }, { week: null }],
      juror_history: [{ kind: 'passed' }],
    });
    await eraseTreasuryData(room.treasury, PAYEE.userId);
    expect(await exportTreasuryData(room.treasury, PAYEE.userId)).toEqual({
      deal_files: [],
      juror_places: [],
      juror_draws: [],
      juror_votes: [],
      practice: [],
      juror_history: [],
    });
    expect((await view(PAYEE)).files).toEqual([]);
  });
});
