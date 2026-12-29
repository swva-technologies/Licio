// SPDX-License-Identifier: AGPL-3.0-or-later
//
// GATED live-Postgres contract tests for the WS-M Drizzle treasury adapters —
// the same interfaces the in-memory adapters satisfy, against the REAL
// migration chain (0082's CHECKs, partial uniques, and append-only triggers):
// idempotency-key-as-record intent inserts, CAS state transitions, the
// voter list's two uniques, the ledger number's compare-and-set, the fork-proof hash-chained audit (one child per (room, prevHash), one
// genesis per room), and the simulated proposals' execution claim.  Run when
// DATABASE_URL is set (the CI test job provisions the service container).
//
//   DATABASE_URL=postgres://licio:licio_dev@localhost:5432/licio_dev pnpm test

import { randomUUID } from 'node:crypto';
import {
  actionBudgets,
  createDbClient,
  governanceChallenges,
  governanceProposals,
  knomosisActionRecords,
  knomosisDeployments,
  migrationsFolder,
  paymentIntents,
  roomGovernanceProfiles,
  roomReadinessAttestations,
  roomTreasuries,
  roomVoters,
  users,
  walletAccounts,
} from '@licio/db';
import { defaultPersonalizationSettings, defaultPrivacySettings } from '@licio/shared';
import { eq, inArray, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DrizzleGovernanceAuditStore,
  DrizzleGovernanceProposalStore,
  DrizzleKnomosisActionStore,
  DrizzleKnomosisReceiptStore,
} from '../knomosis/drizzle-knomosis-stores.js';
import type {
  GovernanceAuditRecord,
  GovernanceProposalRecord,
  KnomosisReceiptRecord,
} from '../knomosis/stores.js';
import { createDrizzleTreasuryStores } from '../treasury/drizzle-treasury-stores.js';
import type {
  GovernanceProfileRecord,
  NewPaymentIntent,
  TreasuryRecord,
} from '../treasury/stores.js';
import { storedAction } from './knomosis-test-helpers.js';
import {
  dealFileStoreContract,
  jurorStoreContract,
  juryDutyStoreContract,
  voterStoreContract,
} from './treasury-test-helpers.js';

const DB_URL = process.env['DATABASE_URL'];
type Db = ReturnType<typeof createDbClient>;

const NOW = () => new Date().toISOString();
const HEX32 = (seed: string) => `0x${seed.repeat(64).slice(0, 64)}`;

async function makeUser(db: Db, handle: string): Promise<string> {
  const inserted = await db
    .insert(users)
    .values({
      handle: `${handle}_${randomUUID().slice(0, 8)}`,
      displayName: 'WS-M Integration',
      email: null,
      privacySettings: defaultPrivacySettings(),
      personalizationSettings: defaultPersonalizationSettings(),
    })
    .returning();
  return (inserted[0] as { userId: string }).userId;
}

function proposalOf(roomId: string, userId: string): GovernanceProposalRecord {
  return {
    proposalId: randomUUID(),
    roomId,
    proposerUserId: userId,
    proposalType: 'capped_grant',
    title: 'WS-M contract fixture',
    plainLanguageSummary: 'A fixture proposal for the store contract.',
    requestedAmount: '1000',
    asset: 'USDC',
    recipientRef: 'fixture-recipient',
    conflictDisclosures: 'None.',
    riskAssessment: 'Low.',
    requestedAction: {},
    expectedDeliverable: 'Nothing.',
    preflightState: 'passed',
    votingState: 'open',
    challengeState: 'none',
    executionState: 'not_executed',
    // The database wants a real one's ledger number and effect.
    simulationMode: true,
    executableAfter: null,
    createdAt: NOW(),
    executedAt: null,
    executionClaimedAt: null,
    lawPackVersionId: null,
    ledgerNumber: null,
    ledgerEffect: null,
    deliberationEndsAt: null,
  };
}

let ledgerRooms = Date.now(); // unique across runs of a kept database

function treasuryOf(roomId: string, deploymentId: string): TreasuryRecord {
  return {
    treasuryId: randomUUID(),
    roomId,
    deploymentId,
    ledgerRoom: String(ledgerRooms++),
    acceptedAssets: ['USDC'],
    balanceSnapshot: null,
    balancesReconciledAt: null,
    depositLimits: {
      perUserPerPeriod: '100000000',
      perRoomPerPeriod: '1000000000',
      perDepositMax: '50000000',
      periodSeconds: 86_400,
    },
    freezeState: 'active',
    freezeReason: null,
    freezeCascade: false,
    pauseFlags: { deposits: false, proposals: false, executions: false },
    reconciliationState: 'pending',
    createdAt: NOW(),
  };
}

describe.skipIf(!DB_URL)('WS-M treasury Drizzle adapters (live Postgres)', () => {
  let db: Db;
  let stores: ReturnType<typeof createDrizzleTreasuryStores>;
  let proposals: DrizzleGovernanceProposalStore;
  let audit: DrizzleGovernanceAuditStore;
  const roomId = randomUUID();
  // A second room + actor, used only to prove the audit counters are scoped by
  // BOTH (a decoy that a room-blind or actor-blind predicate would swallow).
  const otherRoomId = randomUUID();
  const deploymentId = randomUUID();
  let userId: string;
  let otherUserId: string;
  let treasury: TreasuryRecord;
  const proposalIds: string[] = [];

  async function makeProposal(): Promise<string> {
    const record = proposalOf(roomId, userId);
    await proposals.insert(record);
    proposalIds.push(record.proposalId);
    return record.proposalId;
  }

  beforeAll(async () => {
    db = createDbClient(DB_URL as string, { onNotice: 'discard' });
    await migrate(db, { migrationsFolder: migrationsFolder() });
    stores = createDrizzleTreasuryStores(db);
    proposals = new DrizzleGovernanceProposalStore(db);
    audit = new DrizzleGovernanceAuditStore(db);
    userId = await makeUser(db, 'wsm_it');
    otherUserId = await makeUser(db, 'wsm_it_other');
    // A pinned deployment row (FK target for the treasury). A huge random
    // chain id dodges the (environment, chain) active-unique across runs.
    await db.insert(knomosisDeployments).values({
      deploymentId,
      environment: 'local',
      chainId: 100_000 + Math.floor(Math.random() * 800_000),
      l1BridgeAddress: `0x${'12'.repeat(20)}`,
      runtimeEndpointRef: 'config:wsm-itest',
      contractManifestHash: HEX32('a'),
      pinnedKnomosisCommit: 'c'.repeat(40),
      status: 'active',
    } as typeof knomosisDeployments.$inferInsert);
    treasury = treasuryOf(roomId, deploymentId);
    // The treasury ROW and its reconciled baseline are fixture state, not one
    // test's output: five later tests FK-reference `treasury.treasuryId` and the
    // nullable-column test reads this snapshot back to prove a `divergent` tick
    // preserves it.  Creating them here is what makes `-t '<name>'` usable on
    // each of those tests instead of failing with an opaque FK violation.  Both
    // are asserted so a broken adapter fails the fixture loudly rather than
    // twelve unrelated tests obscurely.
    expect(await stores.treasuries.insert(treasury)).not.toBeNull();
    expect(
      await stores.treasuries.setReconciliation(
        treasury.treasuryId,
        'synced',
        { USDC: '1500000' },
        NOW(),
      ),
    ).toBe(true);
  });

  /** Row-scoped delete from an append-only table (test cleanup only): the
   *  BEFORE DELETE trigger is disabled around the scoped delete so other rows
   *  in a shared dev database are never touched (TRUNCATE would be table-wide). */
  async function deleteAppendOnly(table: string, trigger: string, where: string): Promise<void> {
    await db.execute(sql.raw(`ALTER TABLE ${table} DISABLE TRIGGER "${trigger}"`));
    try {
      await db.execute(sql.raw(`DELETE FROM ${table} WHERE ${where}`));
    } finally {
      await db.execute(sql.raw(`ALTER TABLE ${table} ENABLE TRIGGER "${trigger}"`));
    }
  }

  afterAll(async () => {
    // FK-safe order: children first, soft-ref rows by roomId.  Charter,
    // snapshot, and chained-audit rows sit behind append-only triggers.
    await db.delete(roomReadinessAttestations).where(eq(roomReadinessAttestations.roomId, roomId));
    await deleteAppendOnly(
      '"knomosis"."treasury_reconciliation_snapshot"',
      'treasury_snapshot_no_mutate_trg',
      `treasury_id = '${treasury.treasuryId}'`,
    );
    if (proposalIds.length > 0) {
      await db
        .delete(governanceChallenges)
        .where(inArray(governanceChallenges.proposalId, proposalIds));
    }
    await db.delete(roomVoters).where(eq(roomVoters.roomId, roomId));
    await db.delete(actionBudgets).where(eq(actionBudgets.roomId, roomId));
    await db.delete(paymentIntents).where(eq(paymentIntents.roomId, roomId));
    await db.delete(roomGovernanceProfiles).where(eq(roomGovernanceProfiles.roomId, roomId));
    await deleteAppendOnly(
      '"knomosis"."governance_charter_version"',
      'charter_version_no_mutate_trg',
      `room_id = '${roomId}'`,
    );
    await db.delete(roomTreasuries).where(eq(roomTreasuries.roomId, roomId));
    if (proposalIds.length > 0) {
      await db
        .delete(governanceProposals)
        .where(inArray(governanceProposals.proposalId, proposalIds));
    }
    await deleteAppendOnly(
      '"knomosis"."governance_audit_log"',
      'governance_audit_no_mutate_trg',
      `room_id IN ('${roomId}', '${otherRoomId}')`,
    );
    await db.delete(knomosisDeployments).where(eq(knomosisDeployments.deploymentId, deploymentId));
    await db.delete(users).where(inArray(users.userId, [userId, otherUserId]));
    const client = (db as unknown as { $client: { end: () => Promise<void> } }).$client;
    await client.end();
  });

  // --- Governance profile ----------------------------------------------------

  it('upserts + reads the governance profile in place', async () => {
    const record: GovernanceProfileRecord = {
      roomId,
      lawPackId: null,
      charterVersionId: null,
      treasuryId: null,
      quorumPolicyRef: null,
      thresholdPolicyRef: null,
      timelockPolicyRef: null,
      freezeState: 'active',
      freezeReason: null,
      pauseFlags: { deposits: false, proposals: false, executions: false },
      updatedAt: NOW(),
    };
    await stores.profiles.upsert(record);
    expect((await stores.profiles.get(roomId))?.freezeState).toBe('active');

    await stores.profiles.upsert({
      ...record,
      freezeState: 'frozen',
      freezeReason: 'contract test',
      pauseFlags: { deposits: true, proposals: false, executions: false },
      updatedAt: NOW(),
    });
    const frozen = await stores.profiles.get(roomId);
    expect(frozen?.freezeState).toBe('frozen');
    expect(frozen?.freezeReason).toBe('contract test');
    expect(frozen?.pauseFlags.deposits).toBe(true);
    expect((await stores.profiles.listAll()).some((p) => p.roomId === roomId)).toBe(true);
  });

  // --- Charters ----------------------------------------------------------------

  it('inserts charter versions and rejects a (room, version) collision', async () => {
    const sections = {
      purpose: 'p',
      decision_making: 'd',
      fund_management: 'f',
      member_rights: 'm',
      dispute_resolution: 'r',
      amendment_process: 'a',
      safety_override_acknowledgment: 's',
      appeals_path: 'x',
    };
    const v1 = {
      charterVersionId: randomUUID(),
      roomId,
      version: 1,
      sections,
      contentHash: HEX32('1'),
      createdByUserId: userId,
      createdAt: NOW(),
    };
    expect(await stores.charters.insert(v1)).not.toBeNull();
    // The (room, version) unique bites: a racing writer loses cleanly.
    expect(await stores.charters.insert({ ...v1, charterVersionId: randomUUID() })).toBeNull();
    expect(
      await stores.charters.insert({
        ...v1,
        charterVersionId: randomUUID(),
        version: 2,
        contentHash: HEX32('2'),
      }),
    ).not.toBeNull();
    expect((await stores.charters.latestByRoom(roomId))?.version).toBe(2);
    expect((await stores.charters.getById(v1.charterVersionId))?.version).toBe(1);
    expect(await stores.charters.listByRoom(roomId)).toHaveLength(2);
  });

  // --- Treasury ----------------------------------------------------------------

  it('inserts the treasury once per room, one room per ledger room, and column-scopes updates', async () => {
    // One treasury per room (the fixture already inserted this room's).
    expect(await stores.treasuries.insert({ ...treasuryOf(roomId, deploymentId) })).toBeNull();
    // A ledger room is attached once on its deployment.
    expect(
      await stores.treasuries.insert({
        ...treasuryOf(randomUUID(), deploymentId),
        ledgerRoom: treasury.ledgerRoom,
      }),
    ).toBeNull();

    expect(
      await stores.treasuries.setFreeze(treasury.treasuryId, 'frozen', 'divergence', false),
    ).toBe(true);
    expect(
      await stores.treasuries.setPauseFlags(treasury.treasuryId, {
        deposits: true,
        proposals: false,
        executions: false,
      }),
    ).toBe(true);
    const stored = await stores.treasuries.getById(treasury.treasuryId);
    expect(stored?.freezeState).toBe('frozen');
    expect(stored?.freezeReason).toBe('divergence');
    expect(stored?.pauseFlags.deposits).toBe(true);
    // Untouched by the freeze/pause writes above — each setter is column-scoped.
    expect(stored?.reconciliationState).toBe('synced');
    expect(stored?.balanceSnapshot).toEqual({ USDC: '1500000' });
    expect((await stores.treasuries.getByRoom(roomId))?.treasuryId).toBe(treasury.treasuryId);
    expect(
      (await stores.treasuries.listAll()).some((t) => t.treasuryId === treasury.treasuryId),
    ).toBe(true);
    // Unfreeze for the intent tests below.
    expect(await stores.treasuries.setFreeze(treasury.treasuryId, 'active', null, false)).toBe(
      true,
    );
  });

  // --- Reservations --------------------------------------------------------------

  // --- Payment intents -------------------------------------------------------------

  it('treats the idempotency unique as the record and CAS-transitions states', async () => {
    const idempotencyKey = randomUUID();
    const record: NewPaymentIntent = {
      paymentIntentId: randomUUID(),
      userId,
      roomId,
      treasuryId: treasury.treasuryId,
      targetType: 'treasury_deposit',
      targetId: treasury.treasuryId,
      asset: 'USDC',
      amount: '2500000',
      jurisdictionState: 'blocked',
      complianceState: 'pending',
      executionState: 'created',
      retryCount: 0,
      quoteRef: null,
      actionRecordId: null,
      receiptId: null,
      idempotencyKey,
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      createdAt: NOW(),
      updatedAt: NOW(),
    };
    const inserted = await stores.intents.insert(record);
    expect(inserted.paymentIntentId).toBe(record.paymentIntentId);
    // A replay with the SAME (user, room, key) returns the EXISTING row.
    const replay = await stores.intents.insert({ ...record, paymentIntentId: randomUUID() });
    expect(replay.paymentIntentId).toBe(record.paymentIntentId);
    expect(
      (await stores.intents.findByIdempotencyKey(userId, roomId, idempotencyKey))?.paymentIntentId,
    ).toBe(record.paymentIntentId);

    const preflighted = await stores.intents.transition(
      record.paymentIntentId,
      'created',
      'preflighted',
      { jurisdictionState: 'allowed', complianceState: 'cleared' },
      NOW(),
    );
    expect(preflighted?.executionState).toBe('preflighted');
    expect(preflighted?.jurisdictionState).toBe('allowed');
    // The CAS loses when the stored state moved on.
    expect(
      await stores.intents.transition(record.paymentIntentId, 'created', 'quoted', {}, NOW()),
    ).toBeNull();
    const quoted = await stores.intents.transition(
      record.paymentIntentId,
      'preflighted',
      'quoted',
      { quoteRef: { estimated_fee: '1000' } },
      NOW(),
    );
    expect(quoted?.quoteRef).toEqual({ estimated_fee: '1000' });

    expect(
      (await stores.intents.listByRoom(roomId, 10)).some(
        (i) => i.paymentIntentId === record.paymentIntentId,
      ),
    ).toBe(true);
    expect(
      (await stores.intents.listByStates(['quoted'], 10)).some(
        (i) => i.paymentIntentId === record.paymentIntentId,
      ),
    ).toBe(true);
    // Keyset paging (W5 review): an afterId cursor excludes rows at/below it.
    expect(
      (await stores.intents.listByStates(['quoted'], 10, record.paymentIntentId)).some(
        (i) => i.paymentIntentId === record.paymentIntentId,
      ),
    ).toBe(false);
  });

  it('lists only timed-out PRE-SUBMISSION intents as expired', async () => {
    const expired: NewPaymentIntent = {
      paymentIntentId: randomUUID(),
      userId,
      roomId,
      treasuryId: treasury.treasuryId,
      targetType: 'treasury_deposit',
      targetId: treasury.treasuryId,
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
      createdAt: NOW(),
      updatedAt: NOW(),
    };
    await stores.intents.insert(expired);
    const listed = await stores.intents.listExpired(NOW(), 50);
    expect(listed.some((i) => i.paymentIntentId === expired.paymentIntentId)).toBe(true);
    // A post-submission state never appears in the expiry sweep.
    await stores.intents.transition(expired.paymentIntentId, 'created', 'preflighted', {}, NOW());
    await stores.intents.transition(expired.paymentIntentId, 'preflighted', 'quoted', {}, NOW());
    await stores.intents.transition(expired.paymentIntentId, 'quoted', 'signed', {}, NOW());
    await stores.intents.transition(expired.paymentIntentId, 'signed', 'submitted', {}, NOW());
    const relisted = await stores.intents.listExpired(NOW(), 50);
    expect(relisted.some((i) => i.paymentIntentId === expired.paymentIntentId)).toBe(false);
  });

  it('listActiveByUser excludes FAILED intents (W14: nothing moved)', async () => {
    const owner = await makeUser(db, 'wsm_failed');
    const intentOf = (executionState: 'pending' | 'failed'): NewPaymentIntent => ({
      paymentIntentId: randomUUID(),
      userId: owner,
      roomId,
      treasuryId: treasury.treasuryId,
      targetType: 'treasury_deposit',
      targetId: treasury.treasuryId,
      asset: 'USDC',
      amount: '100',
      jurisdictionState: 'allowed',
      complianceState: 'cleared',
      executionState,
      retryCount: 0,
      quoteRef: null,
      actionRecordId: null,
      receiptId: null,
      idempotencyKey: randomUUID(),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      createdAt: NOW(),
      updatedAt: NOW(),
    });
    await stores.intents.insert(intentOf('failed'));
    const pending = await stores.intents.insert(intentOf('pending'));
    const active = await stores.intents.listActiveByUser(owner, 10);
    expect(active.map((i) => i.paymentIntentId)).toEqual([pending.paymentIntentId]);
    await db.delete(paymentIntents).where(eq(paymentIntents.userId, owner));
    await db.delete(users).where(eq(users.userId, owner));
  });

  it('recovers a room-owned steward action by intent and by ledger nonce, and sums its receipts', async () => {
    const actions = new DrizzleKnomosisActionStore(db);
    const steward = await makeUser(db, 'wsm_stew_a');
    const inserted = await db
      .insert(walletAccounts)
      .values({
        userId: steward,
        addressHash: Buffer.from(randomUUID().replaceAll('-', ''), 'hex'),
        addressTruncated: '0xabcd…ef01',
        chainId: 1337,
        walletType: 'eoa' as const,
        unlinkState: 'active' as const,
        riskState: 'normal' as const,
      })
      .returning();
    const wallet = (inserted[0] as { walletAccountId: string }).walletAccountId;
    const intentId = randomUUID();
    const actionOf = (state: 'submitted' | 'failed') => ({
      actionRecordId: randomUUID(),
      deploymentId,
      actionType: 'grant_payout' as const,
      roomId,
      actorWalletAccountId: wallet,
      actorUserId: steward,
      payloadHash: HEX32('1'),
      typedDataHash: `0x${randomUUID().replaceAll('-', '')}${'0'.repeat(32)}`,
      signedAction: storedAction({ amount: '10', asset: 'USDC' }),
      submissionState: state,
      ledgerSeq: '1',
      failureReason: null,
      indexedEventRef: null,
      reconciliationState: 'pending' as const,
      // A room-owned payout carries the steward's OWN client idempotency key —
      // the intent↔action link is `payment_intent_id`, not the key (W14).
      idempotencyKey: randomUUID(),
      paymentIntentId: intentId,
      createdAt: NOW(),
      updatedAt: NOW(),
    });
    // A dead prior attempt for the SAME intent stays invisible; the live action
    // is recovered regardless of which steward's key it carries.
    const dead = actionOf('failed');
    await actions.insert(dead);
    expect(await actions.getByPaymentIntentId(intentId)).toBeNull();
    const live = actionOf('submitted');
    await actions.insert(live);
    expect((await actions.getByPaymentIntentId(intentId))?.actionRecordId).toBe(
      live.actionRecordId,
    );

    const unsettled = async (type: 'grant_payout' | 'payout_proposal') =>
      (await actions.listUnsettledByRoom(roomId, type)).map((record) => record.actionRecordId);
    expect(await unsettled('grant_payout')).toEqual([live.actionRecordId]);
    expect(await unsettled('payout_proposal')).toEqual([]);

    // A ledger event names a signer and a nonce: whoever spends it, live first.
    const { signer, nonce } = live.signedAction.ledger.message;
    const failed = { ...actionOf('failed'), signedAction: live.signedAction };
    await actions.insert(failed);
    const spenders = async (deployment: string, account = String(signer)) =>
      (await actions.listByLedgerNonce(deployment, account, String(nonce))).map(
        (record) => record.actionRecordId,
      );
    expect(await spenders(deploymentId)).toEqual([live.actionRecordId, failed.actionRecordId]);
    expect(await spenders(deploymentId, '999')).toEqual([]);
    expect(await spenders(randomUUID())).toEqual([]);
    const rival = { ...actionOf('submitted'), paymentIntentId: null };
    await expect(
      actions.insert({ ...rival, signedAction: live.signedAction }),
    ).rejects.toMatchObject({ cause: { constraint_name: 'knomosis_action_ledger_nonce_uq' } });

    // Accepted at an entry, then sent again once that entry is final without it.
    const accept = (ledgerSeq: string | null) =>
      actions.updateIfState(live.actionRecordId, 'submitted', {
        submissionState: 'accepted',
        ledgerSeq,
        failureReason: null,
        indexedEventRef: null,
        updatedAt: NOW(),
      });
    const upTo = async (seq: string) =>
      (await actions.listAcceptedUpTo(deploymentId, seq, 10)).map((r) => r.actionRecordId);
    await expect(accept(null)).rejects.toMatchObject({
      cause: { constraint_name: 'knomosis_action_ledger_seq_check' },
    });
    expect(await accept('392641')).toMatchObject({ ledgerSeq: '392641' });
    expect(await accept('392641')).toBeNull();
    expect(await upTo('392640')).toEqual([]);
    expect(await upTo('392641')).toEqual([live.actionRecordId]);

    // The retry queue starts with the one that was updated longest ago.
    const queued = async (updatedAt: string) => {
      const record = { ...actionOf('submitted'), paymentIntentId: null, updatedAt };
      await actions.insert(record);
      return record.actionRecordId;
    };
    const later = await queued('2026-01-02T00:00:00.000Z');
    const sooner = await queued('2026-01-01T00:00:00.000Z');
    const queue = await actions.listSubmittedRetryable(deploymentId, 2);
    expect(queue.map((record) => record.actionRecordId)).toEqual([sooner, later]);

    // Only what is public, final and has an amount counts towards a balance.
    const receipts = new DrizzleKnomosisReceiptStore(db);
    const receiptOf = (
      actionRecordId: string,
      amount: string | null,
      over: Partial<KnomosisReceiptRecord> = {},
    ): KnomosisReceiptRecord => ({
      receiptId: randomUUID(),
      actionRecordId,
      kind: 'public',
      payload: { room_id: roomId, action_type: 'grant_payout', asset: 'USDC', amount },
      summaryPayloadHash: HEX32('3'),
      ownerUserId: null,
      finalState: 'finalized',
      createdAt: NOW(),
      updatedAt: NOW(),
      ...over,
    });
    // Past 2^64, so a sum that went through a double would show.
    await receipts.upsert(receiptOf(live.actionRecordId, '18446744073709551617'));
    await receipts.upsert(receiptOf(dead.actionRecordId, '2'));
    await receipts.upsert(receiptOf(failed.actionRecordId, '4', { finalState: 'failed' }));
    await receipts.upsert(
      receiptOf(live.actionRecordId, '8', { kind: 'private', ownerUserId: steward }),
    );
    expect((await receipts.sumFinalized()).filter((sum) => sum.roomId === roomId)).toEqual([
      { roomId, actionType: 'grant_payout', asset: 'USDC', total: '18446744073709551619' },
    ]);

    await db.delete(knomosisActionRecords).where(eq(knomosisActionRecords.roomId, roomId));
    await db.delete(walletAccounts).where(eq(walletAccounts.userId, steward));
    await db.delete(users).where(eq(users.userId, steward));
  });

  // --- Grants ----------------------------------------------------------------------

  // --- Action budgets -----------------------------------------------------------------

  it('guards budget writes with the optimistic updatedAt', async () => {
    const record = {
      budgetId: randomUUID(),
      roomId,
      actorKey: `user:${userId}`,
      availableUnits: 10,
      lastRefillAt: NOW(),
      rateLimitState: null,
      updatedAt: NOW(),
    };
    // Insert-only (expected null) succeeds once…
    expect(await stores.budgets.put(record, null)).not.toBeNull();
    // …and loses on a repeat insert-only write (the row exists).
    expect(await stores.budgets.put({ ...record, budgetId: randomUUID() }, null)).toBeNull();

    const stored = await stores.budgets.get(roomId, `user:${userId}`);
    expect(stored?.availableUnits).toBe(10);
    // A stale expectedUpdatedAt loses; the fresh one wins.
    const charged = {
      ...(stored as NonNullable<typeof stored>),
      availableUnits: 9,
      updatedAt: new Date(Date.now() + 1_000).toISOString(),
    };
    expect(await stores.budgets.put(charged, '1999-01-01T00:00:00.000Z')).toBeNull();
    expect(
      await stores.budgets.put(charged, (stored as NonNullable<typeof stored>).updatedAt),
    ).not.toBeNull();
    expect((await stores.budgets.get(roomId, `user:${userId}`))?.availableUnits).toBe(9);
  });

  // --- Delegations -----------------------------------------------------------------------

  // --- Challenges -----------------------------------------------------------------------

  it('CAS-resolves challenges per the pure table', async () => {
    const proposalId = await makeProposal();
    const record = {
      challengeId: randomUUID(),
      proposalId,
      challengerUserId: userId,
      challengeType: 'coi' as const,
      description: 'Quorum math looks off.',
      evidenceRefs: [],
      state: 'open' as const,
      resolutionNote: null,
      resolvedByUserId: null,
      createdAt: NOW(),
      resolvedAt: null,
    };
    await stores.challenges.insert(record);

    const upheld = await stores.challenges.transition(record.challengeId, 'open', 'upheld', {
      note: 'Confirmed.',
      resolvedByUserId: userId,
      resolvedAt: NOW(),
    });
    expect(upheld?.state).toBe('upheld');
    expect(upheld?.resolutionNote).toBe('Confirmed.');
    // The CAS loses once the challenge left `open`.
    expect(
      await stores.challenges.transition(record.challengeId, 'open', 'dismissed', {
        note: null,
        resolvedByUserId: userId,
        resolvedAt: NOW(),
      }),
    ).toBeNull();
    expect((await stores.challenges.listByProposal(proposalId))[0]?.challengeId).toBe(
      record.challengeId,
    );
  });

  // --- Reconciliation snapshots -------------------------------------------------------------

  it('appends snapshots and serves the newest per (treasury, asset)', async () => {
    const base = {
      treasuryId: treasury.treasuryId,
      asset: 'USDC',
      productLedgerBalance: '100',
      receiptsBalance: '100',
      onchainObservedBalance: '100',
      gap: '0',
      explanation: null,
      result: 'synced' as const,
    };
    await stores.snapshots.append({
      ...base,
      snapshotId: randomUUID(),
      observedAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const newest = await stores.snapshots.append({
      ...base,
      snapshotId: randomUUID(),
      productLedgerBalance: '200',
      result: 'divergent',
      explanation: { kind: 'gap' },
      observedAt: NOW(),
    });
    const latest = await stores.snapshots.latestByTreasuryAsset(treasury.treasuryId, 'USDC');
    expect(latest?.snapshotId).toBe(newest.snapshotId);
    expect(latest?.result).toBe('divergent');
    expect(await stores.snapshots.listByTreasury(treasury.treasuryId, 10)).toHaveLength(2);
  });

  // --- Attestations ------------------------------------------------------------------------

  it('upserts attestations in place per (room, item)', async () => {
    await stores.attestations.upsert({
      roomId,
      item: 'external_audit_passed',
      attestedByUserId: userId,
      note: 'v1',
      createdAt: NOW(),
    });
    await stores.attestations.upsert({
      roomId,
      item: 'external_audit_passed',
      attestedByUserId: userId,
      note: 'v2',
      createdAt: NOW(),
    });
    expect((await stores.attestations.get(roomId, 'external_audit_passed'))?.note).toBe('v2');
    expect(await stores.attestations.get(roomId, 'safety_override_acknowledged')).toBeNull();
  });

  // --- The hash-chained audit (evolved knomosis store, migration 0082) ----------------------

  it('appends the chained audit fork-proof: one genesis, one child per prevHash', async () => {
    const genesis = await audit.appendChained({
      entryId: randomUUID(),
      roomId,
      actionType: 'treasury_created',
      actorUserId: userId,
      actionDetails: { step: 'genesis' },
      simulationMode: false,
      createdAt: NOW(),
      prevHash: null,
      integrityHash: HEX32('d'),
    });
    expect(genesis).not.toBeNull();
    // A second GENESIS for the same room loses (one chain per room).
    expect(
      await audit.appendChained({
        entryId: randomUUID(),
        roomId,
        actionType: 'treasury_created',
        actorUserId: userId,
        actionDetails: { step: 'genesis-dup' },
        simulationMode: false,
        createdAt: NOW(),
        prevHash: null,
        integrityHash: HEX32('e'),
      }),
    ).toBeNull();

    expect((await audit.chainHead(roomId))?.integrityHash).toBe(HEX32('d'));

    const child = await audit.appendChained({
      entryId: randomUUID(),
      roomId,
      actionType: 'payment_intent_created',
      actorUserId: userId,
      actionDetails: { step: 'child' },
      simulationMode: false,
      createdAt: NOW(),
      prevHash: HEX32('d'),
      integrityHash: HEX32('f'),
    });
    expect(child).not.toBeNull();
    // A FORK (second child of the same parent) loses.
    expect(
      await audit.appendChained({
        entryId: randomUUID(),
        roomId,
        actionType: 'payment_intent_created',
        actorUserId: userId,
        actionDetails: { step: 'fork' },
        simulationMode: false,
        createdAt: NOW(),
        prevHash: HEX32('d'),
        integrityHash: HEX32('0'),
      }),
    ).toBeNull();

    expect((await audit.chainHead(roomId))?.integrityHash).toBe(HEX32('f'));
    expect(await audit.listChainedByRoom(roomId)).toHaveLength(2);
  });

  it('marks an enactment with its audit entry, past a lost race for the chain, or not at all', async () => {
    const { proposalId } = await proposals.insert(proposalOf(roomId, userId));
    proposalIds.push(proposalId);
    const { transact } = createDrizzleTreasuryStores(db);
    const entry = (prevHash: string, integrityHash: string): GovernanceAuditRecord => ({
      entryId: randomUUID(),
      roomId,
      actionType: 'proposal_executed',
      actorUserId: null,
      actionDetails: {},
      simulationMode: false,
      createdAt: NOW(),
      prevHash,
      integrityHash,
    });
    const enact = (fail: boolean) =>
      transact(async (unit) => {
        expect(await unit.proposals.markEnacted(proposalId, NOW())).toBe(true);
        // Taken already; the transaction goes on to the head there is now.
        expect(await unit.governanceAudit.appendChained(entry(HEX32('d'), HEX32('1')))).toBeNull();
        const head = await unit.governanceAudit.chainHead(roomId);
        await unit.governanceAudit.appendChained(entry(head?.integrityHash ?? '', HEX32('2')));
        if (fail) throw new Error('lost');
      });
    await expect(enact(true)).rejects.toThrow('lost');
    expect((await proposals.getById(proposalId))?.executionState).toBe('not_executed');
    expect((await audit.chainHead(roomId))?.integrityHash).toBe(HEX32('f'));
    await enact(false);
    expect((await proposals.getById(proposalId))?.executionState).toBe('executed');
    expect((await audit.chainHead(roomId))?.integrityHash).toBe(HEX32('2'));
  });

  // --- Non-null mapping arms + scoped-type delegations -------------------------

  it('round-trips non-null optional columns across the mapping layer', async () => {
    const intent: NewPaymentIntent = {
      paymentIntentId: randomUUID(),
      userId,
      roomId,
      treasuryId: treasury.treasuryId,
      targetType: 'bounty_contribution',
      targetId: randomUUID(),
      asset: 'USDC',
      amount: '10',
      jurisdictionState: 'allowed',
      complianceState: 'cleared',
      executionState: 'created',
      retryCount: 1,
      quoteRef: { estimated_fee: '5' },
      actionRecordId: null,
      receiptId: null,
      idempotencyKey: randomUUID(),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      createdAt: NOW(),
      updatedAt: NOW(),
    };
    await stores.intents.insert(intent);
    const stored = await stores.intents.getById(intent.paymentIntentId);
    expect(stored?.quoteRef).toEqual({ estimated_fee: '5' });
    expect(stored?.retryCount).toBe(1);

    // A budget carrying rate-limit state.
    const budget = await stores.budgets.put(
      {
        budgetId: randomUUID(),
        roomId,
        actorKey: 'workflow:report',
        availableUnits: 3,
        lastRefillAt: NOW(),
        rateLimitState: { burst: 2 },
        updatedAt: NOW(),
      },
      null,
    );
    expect(budget?.rateLimitState).toEqual({ burst: 2 });
  });

  it('round-trips the remaining nullable-column arms', async () => {
    // Profile with non-null policy refs + a law-pack-free charter link.
    await stores.profiles.upsert({
      roomId,
      lawPackId: null,
      charterVersionId: null,
      treasuryId: treasury.treasuryId,
      quorumPolicyRef: { rule: 'fraction', v: '0.2' },
      thresholdPolicyRef: { rule: 'strict-majority' },
      timelockPolicyRef: { seconds: 3600 },
      freezeState: 'active',
      freezeReason: null,
      pauseFlags: { deposits: false, proposals: false, executions: false },
      updatedAt: NOW(),
    });
    const profile = await stores.profiles.get(roomId);
    expect(profile?.quorumPolicyRef).toEqual({ rule: 'fraction', v: '0.2' });
    expect(profile?.treasuryId).toBe(treasury.treasuryId);

    // Charter row whose author was erased (created_by null arm).
    const anonymous = await stores.charters.insert({
      charterVersionId: randomUUID(),
      roomId,
      version: 99,
      sections: {
        purpose: 'p',
        decision_making: 'd',
        fund_management: 'f',
        member_rights: 'm',
        dispute_resolution: 'r',
        amendment_process: 'a',
        safety_override_acknowledgment: 's',
        appeals_path: 'x',
      } as never,
      contentHash: HEX32('9'),
      createdByUserId: null,
      createdAt: NOW(),
    });
    expect(anonymous?.createdByUserId).toBeNull();

    // A divergent tick passes null and PRESERVES the last-reconciled snapshot
    // (the dashboard keeps showing last-reconciled balances, WS-M.2.2c).
    await stores.treasuries.setReconciliation(treasury.treasuryId, 'divergent', null, null);
    const divergent = await stores.treasuries.getById(treasury.treasuryId);
    expect(divergent?.reconciliationState).toBe('divergent');
    expect(divergent?.balanceSnapshot).toEqual({ USDC: '1500000' });
    expect(divergent?.balancesReconciledAt).not.toBeNull();

    // A challenge carrying evidence refs (the non-empty array arm).
    const proposalId = await makeProposal();
    const withEvidence = await stores.challenges.insert({
      challengeId: randomUUID(),
      proposalId,
      challengerUserId: null,
      challengeType: 'fraud',
      description: 'Evidence attached.',
      evidenceRefs: ['story:abc', 'comment:def'],
      state: 'open',
      resolutionNote: null,
      resolvedByUserId: null,
      createdAt: NOW(),
      resolvedAt: null,
    });
    expect(withEvidence.evidenceRefs).toEqual(['story:abc', 'comment:def']);
    expect(
      (await stores.challenges.getById(withEvidence.challengeId))?.challengerUserId,
    ).toBeNull();

    // Attestation with an erased attester (null arm).
    await stores.attestations.upsert({
      roomId,
      item: 'safety_override_acknowledged',
      attestedByUserId: null,
      note: 'acknowledged',
      createdAt: NOW(),
    });
    expect(
      (await stores.attestations.get(roomId, 'safety_override_acknowledged'))?.attestedByUserId,
    ).toBeNull();

    // Intent expiresAt patch arm.
    const intent: NewPaymentIntent = {
      paymentIntentId: randomUUID(),
      userId,
      roomId,
      treasuryId: treasury.treasuryId,
      targetType: 'treasury_deposit',
      targetId: randomUUID(),
      asset: 'USDC',
      amount: '1',
      jurisdictionState: 'restricted',
      complianceState: 'flagged',
      executionState: 'created',
      retryCount: 0,
      quoteRef: null,
      actionRecordId: null,
      receiptId: null,
      idempotencyKey: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: NOW(),
      updatedAt: NOW(),
    };
    await stores.intents.insert(intent);
    const later = new Date(Date.now() + 3_600_000).toISOString();
    const patched = await stores.intents.transition(
      intent.paymentIntentId,
      'created',
      'preflighted',
      { expiresAt: later },
      NOW(),
    );
    expect(patched?.expiresAt).toBe(later);
  });

  it('keeps the list of voters by the same rules as the in-memory store', async () => {
    await voterStoreContract(stores.voters, {
      room: roomId,
      users: [userId, otherUserId],
      wallets: [null, null],
    });
  });

  it('keeps case files and jurors by the same rules as the in-memory stores', async () => {
    const users: [string, string] = [userId, otherUserId];
    await dealFileStoreContract(stores.dealFiles, { proposalId: await makeProposal(), users });
    await jurorStoreContract(stores.jurors, { users });
    await juryDutyStoreContract(stores, {
      proposalId: await makeProposal(),
      another: await makeProposal(),
      users,
    });
  });

  it('follows a payout on the ledger: its number once, its enactment once', async () => {
    const payoutOf = async (ledgerNumber: string) => {
      const record = await proposals.insert({
        ...proposalOf(roomId, userId),
        simulationMode: false,
        ledgerNumber,
        ledgerEffect: { kind: 'payout', to: '42', resource: '1', amount: '1000' },
      });
      proposalIds.push(record.proposalId);
      return record;
    };
    const payout = await payoutOf('9007199254740993'); // past 2^53
    expect((await proposals.getByLedgerNumber(roomId, '9007199254740993'))?.ledgerEffect).toEqual(
      payout.ledgerEffect,
    );
    // Two rows never share a number in one room.
    await expect(payoutOf('9007199254740993')).rejects.toMatchObject({
      cause: { code: '23505' },
    });
    expect(await proposals.renumber(payout.proposalId, '1', '5')).toBe(false);
    expect(await proposals.renumber(payout.proposalId, '9007199254740993', '5')).toBe(true);
    expect(await proposals.getByLedgerNumber(roomId, '9007199254740993')).toBeNull();

    const count = async (since: string | null) =>
      (await proposals.listLedgerPayouts(roomId, since)).length;
    const enactedAt = NOW();
    const later = new Date(Date.parse(enactedAt) + 1_000).toISOString();
    expect(await count(null)).toBe(1);
    expect(await count(later)).toBe(1); // not enacted, so it counts whatever the period
    expect(await proposals.markEnacted(payout.proposalId, enactedAt)).toBe(true);
    expect(await proposals.markEnacted(payout.proposalId, later)).toBe(false);
    expect((await proposals.getById(payout.proposalId))?.executedAt).toBe(enactedAt);
    expect(await count(enactedAt)).toBe(1);
    expect(await count(later)).toBe(0);

    expect(await proposals.setChallengeState(payout.proposalId, 'open')).toBe(true);
    expect((await proposals.getById(payout.proposalId))?.challengeState).toBe('open');
  });

  it('follows a held grant until its deal is closed', async () => {
    const { proposalId } = await proposals.insert({
      ...proposalOf(roomId, userId),
      simulationMode: false,
      ledgerNumber: '77',
      ledgerEffect: { kind: 'deal', terms: { amount: '1000' } },
    });
    proposalIds.push(proposalId);
    const isOpen = async () =>
      (await proposals.listOpenDeals()).some((row) => row.proposalId === proposalId);
    const counted = async () =>
      (await proposals.listLedgerPayouts(roomId, null)).some((r) => r.proposalId === proposalId);
    expect(await isOpen()).toBe(false);
    expect(await counted()).toBe(true);
    await proposals.markEnacted(proposalId, NOW());
    expect(await isOpen()).toBe(true);
    const closedAt = new Date(Date.now() + 60_000).toISOString();
    expect(await proposals.setLedgerResult(proposalId, { toPayer: '30' }, closedAt)).toBe(true);
    expect(await proposals.setLedgerResult(proposalId, { toPayer: '31' }, NOW())).toBe(false);
    expect(await proposals.getById(proposalId)).toMatchObject({
      ledgerResult: { toPayer: '30' },
      ledgerResultAt: closedAt,
    });
    // It counts in the period it was closed in, too.
    const since = async (at: string) =>
      (await proposals.listLedgerPayouts(roomId, at)).some((r) => r.proposalId === proposalId);
    expect(await since(closedAt)).toBe(true);
    expect(await since(new Date(Date.parse(closedAt) + 1).toISOString())).toBe(false);
    expect(await isOpen()).toBe(false);
    const closedIn = async (from: number, to: number) => {
      const at = (offset: number) => new Date(Date.parse(closedAt) + offset).toISOString();
      const rows = await proposals.listClosedDeals(at(from), at(to));
      return rows.some((row) => row.proposalId === proposalId);
    };
    expect(await closedIn(0, 1)).toBe(true);
    expect(await closedIn(-1, 0)).toBe(false);
    expect(await closedIn(1, 2)).toBe(false);
  });

  it('claims, finalizes, and lists executable proposals atomically (Drizzle CAS)', async () => {
    const proposalId = await makeProposal();
    const past = new Date(Date.now() - 60_000).toISOString();
    const settled = await proposals.resolveVotingIfOpen(proposalId, {
      votingState: 'passed',
      executionState: 'timelocked',
      executableAfter: past,
    });
    expect(settled?.executionState).toBe('timelocked');

    const executable = await proposals.listExecutable(NOW());
    expect(executable.some((p) => p.proposalId === proposalId)).toBe(true);

    const claimed = await proposals.claimForExecution(proposalId, NOW());
    expect(claimed?.executionState).toBe('executing');
    // A racing claim loses cleanly.
    expect(await proposals.claimForExecution(proposalId, NOW())).toBeNull();

    const finalized = await proposals.finalizeExecution(proposalId, NOW());
    expect(finalized?.executionState).toBe('executed');
    expect(await proposals.finalizeExecution(proposalId, NOW())).toBeNull();

    // Whole-record update round-trips the WS-M columns.
    const updated = await proposals.update({
      ...(finalized as NonNullable<typeof finalized>),
      challengeState: 'dismissed',
    });
    expect(updated.challengeState).toBe('dismissed');
    expect((await proposals.listByRoom(roomId, 100)).some((p) => p.proposalId === proposalId)).toBe(
      true,
    );
  });

  it('dedupes plain audit appends by key and counts actor participation', async () => {
    const dedupeKey = `wsm-itest:${randomUUID()}`;
    const entry = {
      entryId: randomUUID(),
      roomId,
      actionType: 'proposal_published' as const,
      actorUserId: userId,
      actionDetails: { via: 'itest' },
      simulationMode: false,
      createdAt: NOW(),
      dedupeKey,
    };
    await audit.append(entry);
    // The idempotency-key arm: a replay is a NO-OP, never a duplicate row.
    await audit.append({ ...entry, entryId: randomUUID() });
    const listed = await audit.listByRoom(roomId, 100);
    // The projection omits dedupeKey; the details payload identifies the row.
    expect(listed.filter((e) => e.actionDetails['via'] === 'itest')).toHaveLength(1);
    expect(await audit.countByRoom(roomId)).toBeGreaterThan(0);

    // `countQualifyingByRoomActor` feeds `memberFacts.contributionCount`, which
    // gates the `minContributions` eligibility rule — a predicate that silently
    // returns 0 disenfranchises every member of a room with a contributions
    // threshold.  Seed one row per arm of it: room, actor, and qualifying action
    // type, plus the deliberate NON-arm — unlike the room-scoped sibling it does
    // NOT filter `simulationMode`, because simulated practice IS the record the
    // readiness rule counts.  The `proposal_published` row appended above is the
    // non-qualifying decoy for this same (room, actor).
    const qualifying = (over: Partial<GovernanceAuditRecord> = {}) =>
      audit.append({
        entryId: randomUUID(),
        roomId,
        actionType: 'vote_cast',
        actorUserId: userId,
        actionDetails: {},
        simulationMode: false,
        createdAt: NOW(),
        ...over,
      });
    await qualifying();
    await qualifying({ actionType: 'proposal_created' });
    await qualifying({ simulationMode: true });
    await qualifying({ actorUserId: otherUserId }); // another actor, same room
    await qualifying({ roomId: otherRoomId }); // same actor, another room
    expect(await audit.countQualifyingByRoomActor(roomId, userId)).toBe(3);
    expect(await audit.countQualifyingByRoomActor(roomId, otherUserId)).toBe(1);
    expect(await audit.countQualifyingByRoomActor(otherRoomId, userId)).toBe(1);
    // The room-scoped sibling DOES demand `simulation_mode` — pinning the
    // asymmetry from both sides, since either query drifting toward the other
    // is one of the ways this silently returns the wrong number.
    expect(await audit.countQualifyingByRoom(roomId)).toBe(1);

    // Cursor-paged read (the keyset arm).
    const newest = listed[0];
    if (newest !== undefined) {
      const page = await audit.listByRoom(roomId, 10, {
        createdAt: newest.createdAt,
        entryId: newest.entryId,
      });
      expect(page.every((e) => e.entryId !== newest.entryId)).toBe(true);
    }

    // Last, so it perturbs none of the arms above: right-to-erasure NULLs
    // `actor_user_id` in place (the rows survive; only the attribution goes), so
    // the actor count must follow it to zero rather than keep matching a stale
    // predicate on the erased id.
    expect(await audit.anonymizeActor(userId)).toBeGreaterThan(0);
    expect(await audit.countQualifyingByRoomActor(roomId, userId)).toBe(0);
    expect(await audit.countByRoom(roomId)).toBeGreaterThan(0);
  });

  it('W3 surfaces: keyset pages and period deposits', async () => {
    // Keyset pagination over the treasury history is complete and duplicate-free.
    const pageIds: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const record: NewPaymentIntent = {
        paymentIntentId: randomUUID(),
        userId,
        roomId,
        treasuryId: treasury.treasuryId,
        targetType: 'treasury_deposit',
        targetId: treasury.treasuryId,
        asset: 'USDC',
        amount: '1',
        jurisdictionState: 'blocked',
        complianceState: 'pending',
        executionState: 'created',
        retryCount: 0,
        quoteRef: null,
        actionRecordId: null,
        receiptId: null,
        idempotencyKey: randomUUID(),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        createdAt: NOW(),
        updatedAt: NOW(),
      };
      await stores.intents.insert(record);
      pageIds.push(record.paymentIntentId);
    }
    const walked: string[] = [];
    let after: string | null = null;
    for (;;) {
      const page = await stores.intents.listByTreasuryPage(treasury.treasuryId, after, 2);
      walked.push(...page.map((r) => r.paymentIntentId));
      if (page.length < 2) break;
      after = page[page.length - 1]?.paymentIntentId ?? null;
    }
    for (const id of pageIds) expect(walked).toContain(id);
    expect(new Set(walked).size).toBe(walked.length);

    // The in-period deposit aggregate sees every deposit-class row.
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const deposits = await stores.intents.listDepositsInPeriod(roomId, since);
    expect(deposits.length).toBeGreaterThanOrEqual(3);
    expect(deposits.every((d) => d.roomId === roomId && d.createdAt >= since)).toBe(true);
  });
});
