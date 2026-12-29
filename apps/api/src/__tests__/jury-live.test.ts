// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A dispute and an appeal about a held grant, against the real system: Licio's
// services over the pinned gateway, the ledger behind it, and the contracts on a
// local L1 that draw the jurors.  The in-memory ledger that the other tests use is
// our own reading of the rules; this is Knomosis's.
//
// Run by hand when the pin moves, from a Knomosis checkout of the pinned commit
// (it takes some minutes, and more the first time, which builds the ledger):
//   KNOMOSIS_ROOT=$PWD scripts/e2e.sh -- \
//     pnpm --dir /path/to/licio/apps/api exec vitest run jury-live

import { LEDGER_TURN_SECONDS, STANDING_TURNS } from '@licio/governance';
import {
  type DealStep,
  type DealView,
  type LedgerUnsignedAction,
  ledgerTreasuryAccount,
} from '@licio/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FakeKnomosisGateway } from '../knomosis/gateway.js';
import { ledgerSalt } from '../knomosis/pin.js';
import { dealView, saveDealFile } from '../treasury/deals.js';
import { registerJuror, syncJurors } from '../treasury/jurors.js';
import { KeyRegistrar } from '../treasury/registrar.js';
import { LOCAL_DEPLOYMENT, USDC } from './knomosis-test-helpers.js';
import { LiveLedger } from './live-ledger.js';
import {
  accountOf,
  act,
  DAY,
  deliver,
  type draft,
  linkWallet,
  openTreasury,
  PAYEE,
  type Person,
  PROPOSER,
  packForGrantsOf,
  passEntry,
  passedProposal,
  type RoomFixture,
  readyRoom,
  registerVoters,
  STEWARD,
  VOTER,
} from './treasury-test-helpers.js';

const L1 = process.env['KNOMOSIS_L1_MANIFEST'];

// The local deployment is this one.  Its only money is ether, so that is what
// the room calls USDC here.
vi.mock('../knomosis/pin.config.json', async (original) => {
  const { default: pin } = await original<{
    default: typeof import('../knomosis/pin.config.json');
  }>();
  const path = process.env['KNOMOSIS_L1_MANIFEST'];
  if (path === undefined) return { default: pin };
  const { readFileSync } = await import('node:fs');
  const { deploymentId } = JSON.parse(readFileSync(path, 'utf8')) as { deploymentId: string };
  const deployments = pin.deployments.map((one) => ({
    ...one,
    ledger_deployment_id: deploymentId.slice(2),
    resources: { USDC: '0' },
  }));
  return { default: { ...pin, deployments } };
});

const GRANT = 300_000_000n;
const DEPOSIT = 30_000_000n;
const PAY = 5_000_000n;

describe.skipIf(L1 === undefined)('a held grant on the real ledger', () => {
  let ledger: LiveLedger;
  let room: RoomFixture;
  let jurors: Person[];

  const fail = (error: unknown) => {
    throw error;
  };
  const balance = async (account: string): Promise<bigint> => {
    const read = await ledger.gateway.getBalances(account);
    return read.kind === 'ok' ? BigInt(read.value.balances[USDC] ?? 0) : 0n;
  };

  /** Ether from one account of the ledger to another. */
  const pay = async (who: Person, recipient: string, amount: bigint) => {
    const signer = await accountOf(room, who);
    const account = await ledger.gateway.getAccount(signer);
    const limits = await ledger.gateway.getLimits();
    if (account.kind !== 'ok' || limits.kind !== 'ok') throw new Error('the ledger is away');
    const unsigned: LedgerUnsignedAction = {
      action: {
        kind: 'transfer',
        resource: BigInt(USDC),
        sender: BigInt(signer),
        recipient: BigInt(recipient),
        amount,
      },
      signer: BigInt(signer),
      nonce: BigInt(account.value.nextNonce),
      limits: {
        maxCharge: BigInt(limits.value.maxCharge),
        lastTurn: BigInt(limits.value.lastTurn),
        relayOnly: false,
      },
    };
    const signature = await room.sign(who.address, unsigned);
    const verdict = await ledger.gateway.submitAction({
      signedAction: { ...unsigned, signature },
      idempotencyKey: crypto.randomUUID(),
    });
    expect(verdict.kind).toBe('accepted');
  };

  beforeAll(async () => {
    ledger = await LiveLedger.start();
    // The people of the test room get addresses whose keys we have.
    for (const who of [STEWARD, PROPOSER, VOTER, PAYEE]) {
      Object.assign(who, { address: await ledger.person() });
    }
    jurors = [];
    for (let n = 10; n < 34; n += 1) {
      jurors.push({
        userId: `000000${n}-0000-4000-8000-000000000000`,
        walletAccountId: `000000${n}-1111-4111-8111-111111111111`,
        address: await ledger.person(),
      });
    }
    const registrarKey = await ledger.registrarKey();
    await ledger.admit();
    const salt = ledgerSalt(LOCAL_DEPLOYMENT);
    room = await readyRoom({
      pack: packForGrantsOf(GRANT),
      live: {
        gateway: ledger.gateway as unknown as FakeKnomosisGateway,
        registrar: new KeyRegistrar(registrarKey, salt, () => ledger.gateway),
        pass: (ms) => ledger.pass(ms),
        sign: (address, action) => ledger.sign(address, action, salt),
      },
    });
    for (const who of [PAYEE, ...jurors]) await linkWallet(room.treasury, who);
  }, 600_000);
  afterAll(() => ledger?.close());

  it('goes to a jury and an appeal, and pays what they say', { timeout: 1_800_000 }, async () => {
    // The pool opens, and everybody gets a place.
    await syncJurors(room.treasury, fail);
    for (const { userId, walletAccountId, address: actor } of jurors) {
      await passEntry(room, userId);
      expect(await registerJuror(room.treasury, { userId, walletAccountId, actor })).toEqual({
        ok: true,
      });
    }
    await syncJurors(room.treasury, fail);

    const { ledgerRoom } = await openTreasury(room);
    const treasury = ledgerTreasuryAccount(ledgerRoom);
    await registerVoters(room, STEWARD, PROPOSER, VOTER);
    await pay(STEWARD, treasury, GRANT * 2n);
    // Only who has been in the pool long enough when the deal is opened can judge it.
    await room.pass(Number(STANDING_TURNS) * LEDGER_TURN_SECONDS * 1000);

    const { proposalId } = await passedProposal(room, {
      requested_amount: `${GRANT}`,
      requested_action: {
        kind: 'grant',
        held: {
          deliver_by: new Date(room.knomosis.now() + 30 * DAY).toISOString(),
          fallback_share: '200000000',
          checks: ['The report has the data.'],
        },
      },
    });
    const view = async (who: Person | null): Promise<DealView> => {
      const read = await dealView(room.treasury, proposalId, who?.userId ?? null, async () => true);
      if ('code' in read) throw new Error(read.code);
      return read.deal;
    };
    const step = (who: Person, type: DealStep, of: Parameters<typeof draft>[3] = {}) =>
      act(room, who, type, { proposalId, ...of });
    const offer = async (who: Person, payeeShare: bigint) => {
      const { userId } = who;
      const saved = await saveDealFile(room.treasury, { proposalId, userId, body: 'Our side.' });
      expect(saved).toEqual({ ok: true });
      await step(who, 'deal_offer', { payeeShare: `${payeeShare}` });
    };
    /** Every juror with a seat votes for the payee, until the jury has decided. */
    const decide = async (on: 'ruling' | 'appeal'): Promise<Person[]> => {
      const voted: Person[] = [];
      for (let day = 0; day < 3; day += 1) {
        // The draw is six to twelve hours after the case is complete.
        await room.pass(DAY / 2);
        for (const who of jurors) {
          const deal = await view(who);
          if (deal[on] !== null || !deal.steps.includes('deal_ballot')) continue;
          await step(who, 'deal_ballot', { choice: 'payee' });
          voted.push(who);
        }
        if ((await view(null))[on] !== null) return voted;
      }
      throw new Error('the jury did not decide');
    };

    await act(room, PROPOSER, 'deal_opening', { proposalId });
    expect(await balance(treasury)).toBe(GRANT - DEPOSIT);
    await step(PAYEE, 'deal_accept');
    expect(await view(PAYEE)).toMatchObject({ stage: 'running', viewer: 'payee' });

    const paid = await balance(await accountOf(room, PAYEE));
    await offer(PAYEE, 240_000_000n);
    expect((await view(STEWARD)).stage).toBe('answering');
    await offer(STEWARD, 90_000_000n);
    expect((await view(null)).stage).toBe('drawing');

    expect(await decide('ruling')).toHaveLength(2);
    expect(await view(STEWARD)).toMatchObject({
      stage: 'ruled',
      ruling: { winner: 'payee', for_payee: 2, for_payer: 0 },
      steps: ['deal_appeal'],
    });
    await step(STEWARD, 'deal_appeal');
    expect(await decide('appeal')).toHaveLength(8);
    // The other seven have one more day.
    expect(await view(null)).toMatchObject({ stage: 'voting', appeal: { winner: 'payee' } });
    await room.pass(DAY);
    expect(await view(null)).toMatchObject({ stage: 'final', appeal: { winner: 'payee' } });
    await step(PAYEE, 'deal_close');

    // The loser paid two ballots out of the room's deposit, and eight out of the bond.
    expect(await balance(await accountOf(room, PAYEE))).toBe(paid + 240_000_000n);
    expect(await balance(treasury)).toBe(GRANT * 2n - 240_000_000n - 2n * PAY);
    // Licio learns the result from the ledger's log, once L1 has it for good.
    await room.pass(DAY / 4);
    await deliver(room);
    expect(await view(null)).toMatchObject({
      stage: 'closed',
      result: {
        to_payee: `${240_000_000n + DEPOSIT}`,
        to_appellant: `${7n * PAY - 8n * ((7n * PAY) / 15n)}`,
      },
    });
  });
});
