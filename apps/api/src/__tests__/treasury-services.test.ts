// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M services container + scheduler: the REAL port builders (membership
// facts from the forum subscription, in-context participation and identity
// verification), the singleton lifecycle, and the runWsmTick sweeps with
// per-task failure isolation (one broken sweep never blocks the rest).

import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createInMemoryAiGovernanceServices,
  setAiGovernanceServices,
} from '../ai-governance/services.js';
import type { ForumServices } from '../forum/services.js';
import type { IdentityServices } from '../identity/services.js';
import type { FinancialWalletRecord } from '../knomosis/stores.js';
import { runWsmTick, type WsmSchedulerTask } from '../treasury/scheduler.js';
import {
  buildRoomTreasuryPort,
  buildTreasuryObligationsPort,
  getTreasuryServices,
  resetTreasuryServicesForTests,
  setTreasuryServices,
  type TreasuryServices,
  treasuryServicesConfigured,
} from '../treasury/services.js';
import type { NewPaymentIntent, TreasuryRecord, TreasuryStore } from '../treasury/stores.js';
import { buildMembershipFactsPort } from '../treasury/voters.js';
import { freshForumServices } from './forum-test-helpers.js';
import { freshKnomosisServices, resetKnomosisFixture } from './knomosis-test-helpers.js';
import { freshRoomServices } from './treasury-test-helpers.js';

const ROOM = '77777777-7777-4777-8777-777777777777';
const USER = '88888888-8888-4888-8888-888888888888';

const wsmServices = async (): Promise<TreasuryServices> => (await freshRoomServices()).treasury;

function treasuryOf(over: Partial<TreasuryRecord> = {}): TreasuryRecord {
  return {
    treasuryId: randomUUID(),
    roomId: ROOM,
    deploymentId: randomUUID(),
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
    reconciliationState: 'pending',
    createdAt: new Date().toISOString(),
    ...over,
  };
}

function intentOf(over: Partial<NewPaymentIntent> = {}): NewPaymentIntent {
  return {
    paymentIntentId: randomUUID(),
    userId: USER,
    roomId: ROOM,
    treasuryId: randomUUID(),
    targetType: 'treasury_deposit',
    targetId: randomUUID(),
    asset: 'USDC',
    amount: '100',
    jurisdictionState: 'blocked',
    complianceState: 'pending',
    executionState: 'created',
    retryCount: 0,
    quoteRef: null,
    actionRecordId: null,
    receiptId: null,
    idempotencyKey: randomUUID(),
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...over,
  };
}

afterEach(() => {
  resetTreasuryServicesForTests();
  resetKnomosisFixture();
});

describe('runWsmTick (WS-M sweeps)', () => {
  it('abandons expired pre-submission intents', async () => {
    const services = await wsmServices();
    const expired = intentOf();
    await services.intents.insert(expired);

    const onError = vi.fn();
    await runWsmTick(services, onError);

    expect(onError).not.toHaveBeenCalled();
    expect((await services.intents.getById(expired.paymentIntentId))?.executionState).toBe(
      'abandoned',
    );
  });

  it('isolates a failing sweep: the rest still run and the error is reported', async () => {
    const services = await wsmServices();
    const expired = intentOf();
    await services.intents.insert(expired);
    // Break the voter sweep's list.
    services.voters.listAll = async () => {
      throw new Error('voters down');
    };

    const failures: WsmSchedulerTask[] = [];
    await runWsmTick(services, (_error, task) => failures.push(task));

    expect(failures).toEqual(['wsm_voter_sync']);
    // The intent sweep before it and the treasury sweep after it both ran.
    expect((await services.intents.getById(expired.paymentIntentId))?.executionState).toBe(
      'abandoned',
    );
  });

  it('isolates ONE poison treasury: every treasury after it still reconciles', async () => {
    const services = await wsmServices();
    const POISON_TREASURY = randomUUID();
    const HEALTHY_TREASURY = randomUUID();
    // Distinct rooms AND distinct addresses: the store enforces one treasury
    // per room and a unique address, so a shared fixture address silently
    // inserts nothing.
    for (const [index, treasuryId] of [POISON_TREASURY, HEALTHY_TREASURY].entries()) {
      await services.treasuries.insert(
        treasuryOf({ treasuryId, roomId: randomUUID(), ledgerRoom: String(index) }),
      );
    }
    const realGetById = services.treasuries.getById.bind(services.treasuries);
    services.treasuries.getById = async (treasuryId: string) => {
      if (treasuryId === POISON_TREASURY) throw new Error('unreadable treasury row');
      return realGetById(treasuryId);
    };

    const failures: WsmSchedulerTask[] = [];
    await runWsmTick(services, (_error, task) => failures.push(task));

    expect(failures).toEqual(['wsm_treasury_reconcile']);
    // An unreconciled treasury blocks its room's new spend proposals, so the
    // tail of the list must not inherit the poison row's failure.
    const healthy = (await services.treasuries.listAll()).find(
      (t) => t.treasuryId === HEALTHY_TREASURY,
    );
    expect(healthy?.reconciliationState).toBe('synced');
  });

  it('reconciles every treasury and reports intent-sweep failures independently', async () => {
    const services = await wsmServices();
    await services.treasuries.insert(treasuryOf());
    // Break every intent sweep: reconcile, expiry, AND the reorg-recovery pass
    // each report separately, and the treasury reconciliation still runs
    // afterwards.  (The tick RECOVERS before it reaps — reconcile attaches a
    // died-mid-flow client's durable action, W13; expiry abandons only what is
    // genuinely dead; the reorg-recovery pass abandons a reorg past its grace
    // window — so the failures report in sweep order.  This test is about the
    // failures being independent; the order is the sweep order.)
    services.intents.listExpired = async () => {
      throw new Error('expiry down');
    };
    services.intents.listByStates = async () => {
      throw new Error('reconcile down');
    };
    const failures: WsmSchedulerTask[] = [];
    await runWsmTick(services, (_error, task) => failures.push(task));
    expect(failures).toEqual([
      'wsm_intent_reconcile',
      'wsm_intent_expiry',
      'wsm_intent_reorg_recovery',
    ]);
    // The empty ledger reconciles to synced: the sweep reached the treasury.
    const [treasury] = await services.treasuries.listAll();
    expect(treasury?.reconciliationState).toBe('synced');
  });

  it('reports a treasury-reconciliation failure through its own task label', async () => {
    const services = await wsmServices();
    services.treasuries.listAll = async () => {
      throw new Error('treasuries down');
    };
    const failures: WsmSchedulerTask[] = [];
    await runWsmTick(services, (_error, task) => failures.push(task));
    expect(failures).toEqual(['wsm_treasury_reconcile']);
  });
});

describe('buildMembershipFactsPort (WS-M.4.2c-2)', () => {
  const forumOf = (
    subscription: { status: string; requestedAt: string; joinedAt?: string } | null,
  ): ForumServices =>
    ({
      rooms: { getSubscription: async () => subscription },
    }) as unknown as ForumServices;
  const identityOf = (emailVerified: boolean | null): IdentityServices =>
    ({
      store: { getAuth: async () => (emailVerified === null ? null : { emailVerified }) },
    }) as unknown as IdentityServices;

  it('derives facts from the time in the room, the participation and the email', async () => {
    const { knomosis } = await freshKnomosisServices();
    const count = vi
      .spyOn(knomosis.governanceAudit, 'countQualifyingByRoomActor')
      .mockResolvedValue(7);
    // In a room that approves its members, asking is not joining.
    const requestedAt = new Date(knomosis.now() - 365 * 86_400_000).toISOString();
    const joinedAt = new Date(knomosis.now() - 60 * 86_400_000).toISOString();
    const port = buildMembershipFactsPort(
      forumOf({ status: 'active', requestedAt, joinedAt }),
      identityOf(true),
      knomosis,
    );
    expect(await port.memberFacts(ROOM, USER)).toEqual({
      membershipDays: 60,
      contributionCount: 7,
      verifiedIdentity: true,
    });
    expect(count).toHaveBeenCalledWith(ROOM, USER);
  });

  it('falls back to the request where the row has no join, and to unknown without either', async () => {
    const { knomosis } = await freshKnomosisServices();
    const days = async (requestedAt: string) =>
      (
        await buildMembershipFactsPort(
          forumOf({ status: 'active', requestedAt }),
          identityOf(true),
          knomosis,
        ).memberFacts(ROOM, USER)
      )?.membershipDays;
    expect(await days(new Date(knomosis.now() - 10 * 86_400_000).toISOString())).toBe(10);
    expect(await days('not a date')).toBeNull();
  });

  it('returns null facts for a missing or inactive subscription (fail-closed)', async () => {
    const fixture = await freshKnomosisServices();
    const none = buildMembershipFactsPort(forumOf(null), identityOf(true), fixture.knomosis);
    expect(await none.memberFacts(ROOM, USER)).toBeNull();
    const pending = buildMembershipFactsPort(
      forumOf({ status: 'pending', requestedAt: new Date().toISOString() }),
      identityOf(true),
      fixture.knomosis,
    );
    expect(await pending.memberFacts(ROOM, USER)).toBeNull();
  });

  it('treats an unverified (or missing) email as unverified identity', async () => {
    const { knomosis } = await freshKnomosisServices();
    const forum = forumOf({ status: 'active', requestedAt: new Date().toISOString() });
    for (const verified of [false, null]) {
      const port = buildMembershipFactsPort(forum, identityOf(verified), knomosis);
      expect(await port.memberFacts(ROOM, USER)).toMatchObject({
        membershipDays: 0,
        verifiedIdentity: false,
      });
    }
  });
});

describe('buildRoomTreasuryPort (LI.2)', () => {
  it('names a room’s ledger account on the deployment that holds it, and nowhere else', async () => {
    const [treasuryId, deploymentId] = [randomUUID(), randomUUID()];
    const getByRoom = async (roomId: string) =>
      roomId === ROOM ? ({ treasuryId, deploymentId, ledgerRoom: '7' } as TreasuryRecord) : null;
    const port = buildRoomTreasuryPort({
      treasuries: { getByRoom } as TreasuryStore,
    } as TreasuryServices);
    // Account 2^63 + 7.
    expect(await port.treasuryFor(ROOM, deploymentId)).toEqual({
      treasuryId,
      account: '9223372036854775815',
    });
    expect(await port.treasuryFor(ROOM, randomUUID())).toBeNull();
    expect(await port.treasuryFor(randomUUID(), deploymentId)).toBeNull();
  });
});

describe('buildTreasuryObligationsPort (WS-L.2.5b, W12)', () => {
  const walletOf = (hash: string): FinancialWalletRecord => ({
    walletAccountId: randomUUID(),
    userId: USER,
    addressHashHex: hash.repeat(64),
    addressTruncated: '0xabcd…ef01',
    chainId: 1337,
    walletType: 'eoa',
    unlinkState: 'active',
    riskState: 'normal',
    label: null,
    linkedAt: new Date().toISOString(),
    lastUsedAt: null,
    unlinkRequestedAt: null,
    unlinkFinalizeAfter: null,
    unlinkedAt: null,
  });

  it('keeps the LAST wallet while a payment is in flight, and only then', async () => {
    const services = await wsmServices();
    const port = buildTreasuryObligationsPort(services);
    const wallet = walletOf('a');
    await services.wallets.insert(wallet);
    const held = async () =>
      (await port.obligationsForWallet(wallet.walletAccountId)).map((o) => o.type);
    expect(await port.obligationsForWallet(randomUUID())).toEqual([]);
    expect(await held()).toEqual([]);
    // A reorged transfer was reversed (W14): it holds nothing.
    await services.intents.insert(intentOf({ executionState: 'reorged' }));
    expect(await held()).toEqual([]);
    await services.intents.insert(intentOf({ executionState: 'confirmed' }));
    expect(await held()).toEqual(['pending_payment']);
    // A second active wallet frees this one.
    await services.wallets.insert(walletOf('b'));
    expect(await held()).toEqual([]);
  });
});

describe('the treasury services singleton', () => {
  it('throws when unconfigured and flips configured on set', async () => {
    expect(treasuryServicesConfigured()).toBe(false);
    expect(() => getTreasuryServices()).toThrow(/not configured/);
    const services = await wsmServices();
    setTreasuryServices(services);
    expect(treasuryServicesConfigured()).toBe(true);
    expect(getTreasuryServices()).toBe(services);
  });
});

describe('governanceAdvisor (the SHIPPED closure, §24.5)', () => {
  // Nothing drove this closure before: `treasury-proposals.test.ts` assigns a
  // stub `deps.governanceAdvisor`, and this file never mentioned it — so the
  // per-capability isolation it claims was untested as well as incomplete.
  async function advisorFixture() {
    const forum = freshForumServices();
    const ai = createInMemoryAiGovernanceServices(forum.events, { now: () => Date.now() });
    setAiGovernanceServices(ai);
    return { ai, services: await wsmServices() };
  }

  const PROPOSER = 'user-a';
  const SCAM_TEXT = 'guaranteed returns — send funds to me now';

  it('persists BOTH advisories and the summary on ordinary input', async () => {
    const { ai, services } = await advisorFixture();
    await services.governanceAdvisor?.({
      proposalRef: 'prop-1',
      roomId: ROOM,
      proposerRef: PROPOSER,
      recipientRef: PROPOSER, // proposer IS recipient ⇒ conflict of interest
      fields: { purpose: 'buy servers', amount: '100', recipient: PROPOSER },
      text: SCAM_TEXT,
    });
    const advisories = await ai.governanceAdvisories.listByProposal('prop-1');
    expect(advisories.map((a) => a.kind).sort()).toEqual(['coi_highlight', 'scam_pattern']);
    expect(await ai.governanceSummaries.listByProposal('prop-1')).toHaveLength(1);
  });

  it('a PADDED field can no longer silence the advisories', async () => {
    // The attack: `requested_action` is the one unbounded field of
    // `productionProposalCreateSchema`, it reaches `summarizeProposal` verbatim,
    // and the summary body was capped at 8,000 — so a long value made the
    // summarizer throw from OUTSIDE the isolation loop and both advisories were
    // lost.  The proposer who is also the recipient could suppress their own
    // conflict-of-interest flag by padding a field.
    const { ai, services } = await advisorFixture();
    await expect(
      services.governanceAdvisor?.({
        proposalRef: 'prop-2',
        roomId: ROOM,
        proposerRef: PROPOSER,
        recipientRef: PROPOSER,
        fields: { purpose: 'buy servers', citations: 'x'.repeat(9_000), recipient: PROPOSER },
        text: SCAM_TEXT,
      }),
    ).resolves.toBeUndefined();
    const advisories = await ai.governanceAdvisories.listByProposal('prop-2');
    expect(advisories.map((a) => a.kind).sort()).toEqual(['coi_highlight', 'scam_pattern']);
    // …and the summary itself survived, truncated rather than refused.
    const [summary] = await ai.governanceSummaries.listByProposal('prop-2');
    expect(summary).toBeDefined();
    expect(summary?.body.length).toBeLessThanOrEqual(8_000);
    expect(summary?.body).toContain('…');
  });

  it('a summarizer failure no longer costs the advisories', async () => {
    // The containment, independent of the input bound above: the summary is a
    // §24.5 capability with its own guard and its own store, so it belongs in the
    // isolation loop rather than three lines above it.
    const { ai, services } = await advisorFixture();
    ai.governanceSummaries.put = async () => {
      throw new Error('summary store unavailable');
    };
    await services.governanceAdvisor?.({
      proposalRef: 'prop-3',
      roomId: ROOM,
      proposerRef: PROPOSER,
      recipientRef: PROPOSER,
      fields: { purpose: 'buy servers', recipient: PROPOSER },
      text: SCAM_TEXT,
    });
    const advisories = await ai.governanceAdvisories.listByProposal('prop-3');
    expect(advisories.map((a) => a.kind).sort()).toEqual(['coi_highlight', 'scam_pattern']);
  });
});
