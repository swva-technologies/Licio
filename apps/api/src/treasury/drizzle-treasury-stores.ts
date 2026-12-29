// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M gated Postgres adapters — the SAME surfaces as the in-memory stores in
// `stores.ts`, backed by the migration-0082 tables.  Unique-collision paths
// return null exactly like the in-memory emulation (23505 on the specific
// indexes), CAS transitions carry their expectation in the WHERE clause, and
// no adapter holds any in-memory state (check:prod-parity leg 3).

import {
  actionBudgets,
  type createDbClient,
  type DbExecutor,
  dealFiles,
  governanceChallenges,
  governanceCharterVersions,
  jurorEvents,
  jurors,
  paymentIntents,
  roomGovernanceProfiles,
  roomReadinessAttestations,
  roomTreasuries,
  roomVoters,
  treasuryReconciliationSnapshots,
  users,
} from '@licio/db';
import { PAYMENT_INTENT_TIMED_STATES } from '@licio/governance';
import type { LedgerSide, PauseFlags, PaymentIntentState } from '@licio/shared';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  not,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import {
  DrizzleGovernanceAuditStore,
  DrizzleGovernanceProposalStore,
} from '../knomosis/drizzle-knomosis-stores.js';
import { isUniqueViolation } from '../lib/pg-errors.js';
import { DrizzleJuryDutyStore } from './drizzle-jury-duty-store.js';
import { BAR_KINDS } from './jury-duty-stores.js';
import type {
  ActionBudgetRecord,
  ActionBudgetStore,
  AttestationRecord,
  AttestationStore,
  ChallengeRecord,
  ChallengeStore,
  CharterStore,
  CharterVersionRecord,
  DealFileRecord,
  DealFileStore,
  DealFileText,
  GovernanceProfileRecord,
  GovernanceProfileStore,
  JurorRecord,
  JurorStore,
  NewPaymentIntent,
  PaymentIntentRecord,
  PaymentIntentStore,
  RoomVoterRecord,
  RoomVoterStore,
  SnapshotRecord,
  SnapshotStore,
  TreasuryRecord,
  TreasuryStore,
  TreasuryTransact,
} from './stores.js';
import { DEAL_FILE_VERSIONS, TERMINAL_INTENT_STATES } from './stores.js';

type Db = ReturnType<typeof createDbClient>;

const iso = (value: Date): string => value.toISOString();
const isoOrNull = (value: Date | null): string | null => (value ? value.toISOString() : null);
const dateOrNull = (value: string | null | undefined): Date | null =>
  value == null ? null : new Date(value);
// ---------------------------------------------------------------------------
// Governance profiles
// ---------------------------------------------------------------------------

function mapProfile(row: typeof roomGovernanceProfiles.$inferSelect): GovernanceProfileRecord {
  return {
    roomId: row.roomId,
    lawPackId: row.lawPackId,
    charterVersionId: row.charterVersionId,
    treasuryId: row.treasuryId,
    quorumPolicyRef: (row.quorumPolicyRef as Record<string, unknown> | null) ?? null,
    thresholdPolicyRef: (row.thresholdPolicyRef as Record<string, unknown> | null) ?? null,
    timelockPolicyRef: (row.timelockPolicyRef as Record<string, unknown> | null) ?? null,
    freezeState: row.freezeState,
    freezeReason: row.freezeReason,
    pauseFlags: row.pauseFlags as PauseFlags,
    updatedAt: iso(row.updatedAt),
  };
}

export class DrizzleGovernanceProfileStore implements GovernanceProfileStore {
  constructor(private readonly db: DbExecutor) {}

  async get(roomId: string): Promise<GovernanceProfileRecord | null> {
    const rows = await this.db
      .select()
      .from(roomGovernanceProfiles)
      .where(eq(roomGovernanceProfiles.roomId, roomId))
      .limit(1);
    return rows[0] ? mapProfile(rows[0]) : null;
  }

  async upsert(record: GovernanceProfileRecord): Promise<GovernanceProfileRecord> {
    await this.db
      .insert(roomGovernanceProfiles)
      .values({
        roomId: record.roomId,
        lawPackId: record.lawPackId,
        charterVersionId: record.charterVersionId,
        treasuryId: record.treasuryId,
        quorumPolicyRef: record.quorumPolicyRef,
        thresholdPolicyRef: record.thresholdPolicyRef,
        timelockPolicyRef: record.timelockPolicyRef,
        freezeState: record.freezeState,
        freezeReason: record.freezeReason,
        pauseFlags: record.pauseFlags,
        updatedAt: new Date(record.updatedAt),
      })
      .onConflictDoUpdate({
        target: roomGovernanceProfiles.roomId,
        set: {
          lawPackId: record.lawPackId,
          charterVersionId: record.charterVersionId,
          treasuryId: record.treasuryId,
          quorumPolicyRef: record.quorumPolicyRef,
          thresholdPolicyRef: record.thresholdPolicyRef,
          timelockPolicyRef: record.timelockPolicyRef,
          freezeState: record.freezeState,
          freezeReason: record.freezeReason,
          pauseFlags: record.pauseFlags,
          updatedAt: new Date(record.updatedAt),
        },
      });
    return record;
  }

  async setCharterPointer(
    roomId: string,
    charterVersionId: string,
    updatedAt: string,
  ): Promise<boolean> {
    const rows = await this.db
      .update(roomGovernanceProfiles)
      .set({ charterVersionId, updatedAt: new Date(updatedAt) })
      .where(eq(roomGovernanceProfiles.roomId, roomId))
      .returning({ roomId: roomGovernanceProfiles.roomId });
    return rows.length > 0;
  }

  async setProfileFreeze(
    roomId: string,
    state: 'active' | 'frozen',
    reason: string | null,
    updatedAt: string,
  ): Promise<boolean> {
    const rows = await this.db
      .update(roomGovernanceProfiles)
      .set({ freezeState: state, freezeReason: reason, updatedAt: new Date(updatedAt) })
      .where(eq(roomGovernanceProfiles.roomId, roomId))
      .returning({ roomId: roomGovernanceProfiles.roomId });
    return rows.length > 0;
  }

  async setTreasuryPointer(
    roomId: string,
    treasuryId: string,
    updatedAt: string,
  ): Promise<boolean> {
    const rows = await this.db
      .update(roomGovernanceProfiles)
      .set({ treasuryId, updatedAt: new Date(updatedAt) })
      .where(eq(roomGovernanceProfiles.roomId, roomId))
      .returning({ roomId: roomGovernanceProfiles.roomId });
    return rows.length > 0;
  }

  async setProfilePauseFlags(
    roomId: string,
    flags: PauseFlags,
    updatedAt: string,
  ): Promise<boolean> {
    const rows = await this.db
      .update(roomGovernanceProfiles)
      .set({ pauseFlags: flags, updatedAt: new Date(updatedAt) })
      .where(eq(roomGovernanceProfiles.roomId, roomId))
      .returning({ roomId: roomGovernanceProfiles.roomId });
    return rows.length > 0;
  }

  async setLawPackRefs(
    roomId: string,
    refs: {
      lawPackId: string;
      quorumPolicyRef: Record<string, unknown>;
      thresholdPolicyRef: Record<string, unknown>;
      timelockPolicyRef: Record<string, unknown>;
    },
    updatedAt: string,
  ): Promise<boolean> {
    const rows = await this.db
      .update(roomGovernanceProfiles)
      .set({
        lawPackId: refs.lawPackId,
        quorumPolicyRef: refs.quorumPolicyRef,
        thresholdPolicyRef: refs.thresholdPolicyRef,
        timelockPolicyRef: refs.timelockPolicyRef,
        updatedAt: new Date(updatedAt),
      })
      .where(eq(roomGovernanceProfiles.roomId, roomId))
      .returning({ roomId: roomGovernanceProfiles.roomId });
    return rows.length > 0;
  }

  async listAll(): Promise<GovernanceProfileRecord[]> {
    const rows = await this.db.select().from(roomGovernanceProfiles);
    return rows.map(mapProfile);
  }

  async clear(): Promise<void> {
    await this.db.delete(roomGovernanceProfiles);
  }
}

// ---------------------------------------------------------------------------
// Charter versions (append-only; the trigger enforces immutability)
// ---------------------------------------------------------------------------

function mapCharter(row: typeof governanceCharterVersions.$inferSelect): CharterVersionRecord {
  return {
    charterVersionId: row.charterVersionId,
    roomId: row.roomId,
    version: row.version,
    sections: row.sections as CharterVersionRecord['sections'],
    contentHash: row.contentHash,
    createdByUserId: row.createdByUserId,
    createdAt: iso(row.createdAt),
  };
}

export class DrizzleCharterStore implements CharterStore {
  constructor(private readonly db: DbExecutor) {}

  async latestByRoom(roomId: string): Promise<CharterVersionRecord | null> {
    const rows = await this.db
      .select()
      .from(governanceCharterVersions)
      .where(eq(governanceCharterVersions.roomId, roomId))
      .orderBy(desc(governanceCharterVersions.version))
      .limit(1);
    return rows[0] ? mapCharter(rows[0]) : null;
  }

  async getById(charterVersionId: string): Promise<CharterVersionRecord | null> {
    const rows = await this.db
      .select()
      .from(governanceCharterVersions)
      .where(eq(governanceCharterVersions.charterVersionId, charterVersionId))
      .limit(1);
    return rows[0] ? mapCharter(rows[0]) : null;
  }

  async insert(record: CharterVersionRecord): Promise<CharterVersionRecord | null> {
    // A taken (room, version) is skipped and not raised: an error would abort
    // the transaction this may run in, and the retry with it.
    const rows = await this.db
      .insert(governanceCharterVersions)
      .values({
        charterVersionId: record.charterVersionId,
        roomId: record.roomId,
        version: record.version,
        sections: record.sections,
        contentHash: record.contentHash,
        createdByUserId: record.createdByUserId,
        createdAt: new Date(record.createdAt),
      })
      .onConflictDoNothing({
        target: [governanceCharterVersions.roomId, governanceCharterVersions.version],
      })
      .returning({ id: governanceCharterVersions.charterVersionId });
    return rows.length > 0 ? record : null;
  }

  async listByRoom(roomId: string): Promise<CharterVersionRecord[]> {
    const rows = await this.db
      .select()
      .from(governanceCharterVersions)
      .where(eq(governanceCharterVersions.roomId, roomId))
      .orderBy(desc(governanceCharterVersions.version));
    return rows.map(mapCharter);
  }

  /** Test/dev reset ONLY (interface parity with the in-memory store).  The
   *  append-only trigger rejects row DELETEs, so the sole reset path is
   *  TRUNCATE (which does not fire row-level triggers). */
  async clear(): Promise<void> {
    await this.db.execute(sql`truncate table ${governanceCharterVersions}`);
  }
}

// ---------------------------------------------------------------------------
// Room treasuries
// ---------------------------------------------------------------------------

function mapTreasury(row: typeof roomTreasuries.$inferSelect): TreasuryRecord {
  const limits = row.depositLimits as {
    perUserPerPeriod: string;
    perRoomPerPeriod: string;
    perDepositMax: string;
    periodSeconds: number;
  };
  return {
    treasuryId: row.treasuryId,
    roomId: row.roomId,
    deploymentId: row.deploymentId,
    ledgerRoom: row.ledgerRoom.toString(),
    acceptedAssets: row.acceptedAssets as string[],
    balanceSnapshot: (row.balanceSnapshot as Record<string, string> | null) ?? null,
    balancesReconciledAt: isoOrNull(row.balancesReconciledAt),
    depositLimits: limits,
    freezeState: row.freezeState,
    freezeReason: row.freezeReason,
    freezeCascade: row.freezeCascade,
    pauseFlags: row.pauseFlags as PauseFlags,
    reconciliationState: row.reconciliationState,
    createdAt: iso(row.createdAt),
  };
}

export class DrizzleTreasuryStore implements TreasuryStore {
  constructor(private readonly db: Db) {}

  async getById(treasuryId: string): Promise<TreasuryRecord | null> {
    const rows = await this.db
      .select()
      .from(roomTreasuries)
      .where(eq(roomTreasuries.treasuryId, treasuryId))
      .limit(1);
    return rows[0] ? mapTreasury(rows[0]) : null;
  }

  async getByRoom(roomId: string): Promise<TreasuryRecord | null> {
    const rows = await this.db
      .select()
      .from(roomTreasuries)
      .where(eq(roomTreasuries.roomId, roomId))
      .limit(1);
    return rows[0] ? mapTreasury(rows[0]) : null;
  }

  async insert(record: TreasuryRecord): Promise<TreasuryRecord | null> {
    try {
      await this.db.insert(roomTreasuries).values({
        treasuryId: record.treasuryId,
        roomId: record.roomId,
        deploymentId: record.deploymentId,
        ledgerRoom: BigInt(record.ledgerRoom),
        acceptedAssets: record.acceptedAssets,
        balanceSnapshot: record.balanceSnapshot,
        balancesReconciledAt: dateOrNull(record.balancesReconciledAt),
        depositLimits: record.depositLimits,
        freezeState: record.freezeState,
        freezeReason: record.freezeReason,
        freezeCascade: record.freezeCascade,
        pauseFlags: record.pauseFlags,
        reconciliationState: record.reconciliationState,
        createdAt: new Date(record.createdAt),
      });
      return record;
    } catch (error) {
      if (isUniqueViolation(error)) return null; // room or ledger-room collision
      throw error;
    }
  }

  async setFreeze(
    treasuryId: string,
    state: 'active' | 'frozen',
    reason: string | null,
    cascaded: boolean,
  ): Promise<boolean> {
    const rows = await this.db
      .update(roomTreasuries)
      .set({
        freezeState: state,
        freezeReason: reason,
        freezeCascade: state === 'frozen' ? cascaded : false,
      })
      .where(eq(roomTreasuries.treasuryId, treasuryId))
      .returning({ treasuryId: roomTreasuries.treasuryId });
    return rows.length > 0;
  }

  async setPauseFlags(treasuryId: string, flags: PauseFlags): Promise<boolean> {
    const rows = await this.db
      .update(roomTreasuries)
      .set({ pauseFlags: flags })
      .where(eq(roomTreasuries.treasuryId, treasuryId))
      .returning({ treasuryId: roomTreasuries.treasuryId });
    return rows.length > 0;
  }

  async setReconciliation(
    treasuryId: string,
    state: TreasuryRecord['reconciliationState'],
    balanceSnapshot: Record<string, string> | null,
    reconciledAt: string | null,
  ): Promise<boolean> {
    const rows = await this.db
      .update(roomTreasuries)
      .set({
        reconciliationState: state,
        ...(balanceSnapshot !== null
          ? { balanceSnapshot, balancesReconciledAt: dateOrNull(reconciledAt) }
          : {}),
      })
      .where(eq(roomTreasuries.treasuryId, treasuryId))
      .returning({ treasuryId: roomTreasuries.treasuryId });
    return rows.length > 0;
  }

  async getByLedgerRoom(deploymentId: string, ledgerRoom: string): Promise<TreasuryRecord | null> {
    const rows = await this.db
      .select()
      .from(roomTreasuries)
      .where(
        and(
          eq(roomTreasuries.deploymentId, deploymentId),
          eq(roomTreasuries.ledgerRoom, BigInt(ledgerRoom)),
        ),
      )
      .limit(1);
    return rows[0] ? mapTreasury(rows[0]) : null;
  }

  async listAll(): Promise<TreasuryRecord[]> {
    const rows = await this.db.select().from(roomTreasuries);
    return rows.map(mapTreasury);
  }

  async clear(): Promise<void> {
    await this.db.delete(roomTreasuries);
  }
}

// ---------------------------------------------------------------------------
// Payment intents
// ---------------------------------------------------------------------------

function mapIntent(row: typeof paymentIntents.$inferSelect): PaymentIntentRecord {
  return {
    paymentIntentId: row.paymentIntentId,
    userId: row.userId,
    roomId: row.roomId,
    treasuryId: row.treasuryId,
    targetType: row.targetType,
    targetId: row.targetId,
    asset: row.asset,
    amount: row.amount,
    jurisdictionState: row.jurisdictionState,
    complianceState: row.complianceState,
    executionState: row.executionState,
    retryCount: row.retryCount,
    quoteRef: (row.quoteRef as Record<string, unknown> | null) ?? null,
    actionRecordId: row.actionRecordId,
    receiptId: row.receiptId,
    idempotencyKey: row.idempotencyKey,
    expiresAt: iso(row.expiresAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export class DrizzlePaymentIntentStore implements PaymentIntentStore {
  constructor(private readonly db: Db) {}

  async getById(paymentIntentId: string): Promise<PaymentIntentRecord | null> {
    const rows = await this.db
      .select()
      .from(paymentIntents)
      .where(eq(paymentIntents.paymentIntentId, paymentIntentId))
      .limit(1);
    return rows[0] ? mapIntent(rows[0]) : null;
  }

  async deleteById(paymentIntentId: string): Promise<boolean> {
    // The create's own atomic rollback only (see the interface): a just-inserted
    // row with no audit / action / downstream reference.
    const rows = await this.db
      .delete(paymentIntents)
      .where(eq(paymentIntents.paymentIntentId, paymentIntentId))
      .returning({ paymentIntentId: paymentIntents.paymentIntentId });
    return rows.length > 0;
  }

  async deleteIfUntouched(paymentIntentId: string): Promise<boolean> {
    // CONDITIONAL rollback (see the interface): delete only the still-untouched
    // insert, so a concurrent idempotent replay that already advanced the row is
    // never yanked out from under its client.
    const rows = await this.db
      .delete(paymentIntents)
      .where(
        and(
          eq(paymentIntents.paymentIntentId, paymentIntentId),
          eq(paymentIntents.executionState, 'created'),
          isNull(paymentIntents.actionRecordId),
        ),
      )
      .returning({ paymentIntentId: paymentIntents.paymentIntentId });
    return rows.length > 0;
  }

  async findByIdempotencyKey(
    userId: string,
    roomId: string,
    idempotencyKey: string,
  ): Promise<PaymentIntentRecord | null> {
    const rows = await this.db
      .select()
      .from(paymentIntents)
      .where(
        and(
          eq(paymentIntents.userId, userId),
          eq(paymentIntents.roomId, roomId),
          eq(paymentIntents.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return rows[0] ? mapIntent(rows[0]) : null;
  }

  async findByActionRecordId(actionRecordId: string): Promise<PaymentIntentRecord | null> {
    const rows = await this.db
      .select()
      .from(paymentIntents)
      .where(eq(paymentIntents.actionRecordId, actionRecordId))
      .limit(1);
    return rows[0] ? mapIntent(rows[0]) : null;
  }

  async insert(record: NewPaymentIntent): Promise<PaymentIntentRecord> {
    try {
      await this.db.insert(paymentIntents).values({
        paymentIntentId: record.paymentIntentId,
        userId: record.userId,
        roomId: record.roomId,
        treasuryId: record.treasuryId,
        targetType: record.targetType,
        targetId: record.targetId,
        asset: record.asset,
        amount: record.amount,
        jurisdictionState: record.jurisdictionState,
        complianceState: record.complianceState,
        executionState: record.executionState,
        retryCount: record.retryCount,
        quoteRef: record.quoteRef,
        actionRecordId: record.actionRecordId,
        receiptId: record.receiptId,
        idempotencyKey: record.idempotencyKey,
        expiresAt: new Date(record.expiresAt),
        createdAt: new Date(record.createdAt),
        updatedAt: new Date(record.updatedAt),
      });
      return record;
    } catch (error) {
      // The same (user, room, key) again: the EXISTING row is the answer.
      if (isUniqueViolation(error)) {
        const existing = await this.findByIdempotencyKey(
          record.userId,
          record.roomId,
          record.idempotencyKey,
        );
        if (existing !== null) return existing;
      }
      throw error;
    }
  }

  async transition(
    paymentIntentId: string,
    from: PaymentIntentState,
    to: PaymentIntentState,
    patch: Parameters<PaymentIntentStore['transition']>[3],
    updatedAt: string,
  ): Promise<PaymentIntentRecord | null> {
    try {
      const rows = await this.db
        .update(paymentIntents)
        .set({
          executionState: to,
          updatedAt: new Date(updatedAt),
          ...(patch.jurisdictionState !== undefined
            ? { jurisdictionState: patch.jurisdictionState }
            : {}),
          ...(patch.complianceState !== undefined
            ? { complianceState: patch.complianceState }
            : {}),
          ...(patch.retryCount !== undefined ? { retryCount: patch.retryCount } : {}),
          ...(patch.quoteRef !== undefined ? { quoteRef: patch.quoteRef } : {}),
          ...(patch.actionRecordId !== undefined ? { actionRecordId: patch.actionRecordId } : {}),
          ...(patch.receiptId !== undefined ? { receiptId: patch.receiptId } : {}),
          ...(patch.expiresAt !== undefined ? { expiresAt: new Date(patch.expiresAt) } : {}),
        })
        .where(
          and(
            eq(paymentIntents.paymentIntentId, paymentIntentId),
            eq(paymentIntents.executionState, from),
          ),
        )
        .returning();
      return rows[0] ? mapIntent(rows[0]) : null;
    } catch (error) {
      // The 0087 partial unique (one intent per action record): the attach
      // race's loser surfaces as a clean CAS loss, never a thrown 500.
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async listByRoom(roomId: string, limit: number): Promise<PaymentIntentRecord[]> {
    const rows = await this.db
      .select()
      .from(paymentIntents)
      .where(eq(paymentIntents.roomId, roomId))
      .orderBy(desc(paymentIntents.createdAt))
      .limit(limit);
    return rows.map(mapIntent);
  }

  async listByTreasuryPage(
    treasuryId: string,
    afterId: string | null,
    limit: number,
  ): Promise<PaymentIntentRecord[]> {
    const rows = await this.db
      .select()
      .from(paymentIntents)
      .where(
        afterId === null
          ? eq(paymentIntents.treasuryId, treasuryId)
          : and(
              eq(paymentIntents.treasuryId, treasuryId),
              gt(paymentIntents.paymentIntentId, afterId),
            ),
      )
      .orderBy(asc(paymentIntents.paymentIntentId))
      .limit(limit);
    return rows.map(mapIntent);
  }

  async listDepositsInPeriod(roomId: string, sinceIso: string): Promise<PaymentIntentRecord[]> {
    const rows = await this.db
      .select()
      .from(paymentIntents)
      .where(
        and(eq(paymentIntents.roomId, roomId), gte(paymentIntents.createdAt, new Date(sinceIso))),
      );
    return rows.map(mapIntent);
  }

  async listActiveByUser(userId: string, limit: number): Promise<PaymentIntentRecord[]> {
    const rows = await this.db
      .select()
      .from(paymentIntents)
      .where(
        and(
          eq(paymentIntents.userId, userId),
          // Terminal intents pin no wallet-unlink obligation (incl.
          // post-finality `disputed`) — single source of truth so
          // a new terminal state can never drift out of this filter (W14).
          notInArray(paymentIntents.executionState, [...TERMINAL_INTENT_STATES]),
        ),
      )
      .limit(limit);
    return rows.map(mapIntent);
  }

  async anonymizeUser(userId: string): Promise<number> {
    const rows = await this.db
      .update(paymentIntents)
      .set({ userId: null })
      .where(eq(paymentIntents.userId, userId))
      .returning({ paymentIntentId: paymentIntents.paymentIntentId });
    return rows.length;
  }

  async listExpired(
    nowIso: string,
    limit: number,
    afterId: string | null = null,
  ): Promise<PaymentIntentRecord[]> {
    const rows = await this.db
      .select()
      .from(paymentIntents)
      .where(
        and(
          inArray(paymentIntents.executionState, [...PAYMENT_INTENT_TIMED_STATES]),
          lte(paymentIntents.expiresAt, new Date(nowIso)),
          afterId === null ? undefined : gt(paymentIntents.paymentIntentId, afterId),
        ),
      )
      .orderBy(asc(paymentIntents.paymentIntentId))
      .limit(limit);
    return rows.map(mapIntent);
  }

  async listByStates(
    states: readonly PaymentIntentState[],
    limit: number,
    afterId: string | null = null,
  ): Promise<PaymentIntentRecord[]> {
    const rows = await this.db
      .select()
      .from(paymentIntents)
      .where(
        and(
          inArray(paymentIntents.executionState, [...states]),
          afterId === null ? undefined : gt(paymentIntents.paymentIntentId, afterId),
        ),
      )
      .orderBy(asc(paymentIntents.paymentIntentId))
      .limit(limit);
    return rows.map(mapIntent);
  }

  async listByComplianceState(
    state: PaymentIntentRecord['complianceState'],
    limit: number,
  ): Promise<PaymentIntentRecord[]> {
    // LIVE only (see the in-memory adapter): a fraud-held intent that expired to
    // a terminal state must not ride the fraud queue nor consume its page.
    const rows = await this.db
      .select()
      .from(paymentIntents)
      .where(
        and(
          eq(paymentIntents.complianceState, state),
          notInArray(paymentIntents.executionState, [...TERMINAL_INTENT_STATES]),
        ),
      )
      .orderBy(asc(paymentIntents.createdAt))
      .limit(limit);
    return rows.map(mapIntent);
  }

  async updateComplianceState(
    paymentIntentId: string,
    from: PaymentIntentRecord['complianceState'],
    to: PaymentIntentRecord['complianceState'],
    updatedAt: string,
  ): Promise<PaymentIntentRecord | null> {
    const rows = await this.db
      .update(paymentIntents)
      .set({ complianceState: to, updatedAt: new Date(updatedAt) })
      .where(
        and(
          eq(paymentIntents.paymentIntentId, paymentIntentId),
          eq(paymentIntents.complianceState, from),
          // …AND a LIVE execution state (see the in-memory adapter): a review
          // decision must not flip a terminal intent's compliance column.
          notInArray(paymentIntents.executionState, [...TERMINAL_INTENT_STATES]),
        ),
      )
      .returning();
    const row = rows[0];
    return row === undefined ? null : mapIntent(row);
  }

  async clear(): Promise<void> {
    await this.db.delete(paymentIntents);
  }
}

// ---------------------------------------------------------------------------
// Action budgets (optimistic concurrency via updated_at expectation)
// ---------------------------------------------------------------------------

function mapBudget(row: typeof actionBudgets.$inferSelect): ActionBudgetRecord {
  return {
    budgetId: row.budgetId,
    roomId: row.roomId,
    actorKey: row.actorKey,
    availableUnits: row.availableUnits,
    lastRefillAt: iso(row.lastRefillAt),
    rateLimitState: (row.rateLimitState as Record<string, unknown> | null) ?? null,
    updatedAt: iso(row.updatedAt),
  };
}

export class DrizzleActionBudgetStore implements ActionBudgetStore {
  constructor(private readonly db: DbExecutor) {}

  async get(roomId: string, actorKey: string): Promise<ActionBudgetRecord | null> {
    const rows = await this.db
      .select()
      .from(actionBudgets)
      .where(and(eq(actionBudgets.roomId, roomId), eq(actionBudgets.actorKey, actorKey)))
      .limit(1);
    return rows[0] ? mapBudget(rows[0]) : null;
  }

  async put(
    record: ActionBudgetRecord,
    expectedUpdatedAt: string | null,
  ): Promise<ActionBudgetRecord | null> {
    if (expectedUpdatedAt === null) {
      // Not a caught violation: that would end the caller's transaction.
      const inserted = await this.db
        .insert(actionBudgets)
        .values({
          budgetId: record.budgetId,
          roomId: record.roomId,
          actorKey: record.actorKey,
          availableUnits: record.availableUnits,
          lastRefillAt: new Date(record.lastRefillAt),
          rateLimitState: record.rateLimitState,
          updatedAt: new Date(record.updatedAt),
        })
        .onConflictDoNothing()
        .returning({ budgetId: actionBudgets.budgetId });
      return inserted.length > 0 ? record : null;
    }
    const rows = await this.db
      .update(actionBudgets)
      .set({
        availableUnits: record.availableUnits,
        lastRefillAt: new Date(record.lastRefillAt),
        rateLimitState: record.rateLimitState,
        updatedAt: new Date(record.updatedAt),
      })
      .where(
        and(
          eq(actionBudgets.roomId, record.roomId),
          eq(actionBudgets.actorKey, record.actorKey),
          eq(actionBudgets.updatedAt, new Date(expectedUpdatedAt)),
        ),
      )
      .returning({ budgetId: actionBudgets.budgetId });
    return rows.length > 0 ? record : null;
  }

  async clear(): Promise<void> {
    await this.db.delete(actionBudgets);
  }
}

// ---------------------------------------------------------------------------
// Voters on the ledger
// ---------------------------------------------------------------------------

function mapVoter(row: typeof roomVoters.$inferSelect): RoomVoterRecord {
  return { ...row, updatedAt: iso(row.updatedAt) };
}

const mapDealFile = (row: typeof dealFiles.$inferSelect): DealFileRecord => ({
  ...row,
  updatedAt: iso(row.updatedAt),
});

export class DrizzleDealFileStore implements DealFileStore {
  constructor(private readonly db: Db) {}

  async save(record: DealFileText): Promise<DealFileRecord | null> {
    const { proposalId, side, authorUserId, body, fileHash } = record;
    const updatedAt = new Date(record.updatedAt);
    const ofSide = and(eq(dealFiles.proposalId, proposalId), eq(dealFiles.side, side));
    return this.db.transaction(async (tx) => {
      const filed = tx.select({ one: sql`1` }).from(dealFiles).where(and(ofSide, dealFiles.filed));
      const rows = await tx
        .insert(dealFiles)
        .select(
          sql`SELECT ${proposalId}::uuid, ${side}, ${authorUserId}::uuid, ${body}, ${fileHash}, NULL, false, ${updatedAt.toISOString()}::timestamptz, NULL, NULL, NULL, NULL WHERE NOT EXISTS ${filed}`,
        )
        .onConflictDoUpdate({
          target: [dealFiles.proposalId, dealFiles.side, dealFiles.fileHash],
          set: { authorUserId, body, updatedAt },
          setWhere: not(dealFiles.filed),
        })
        .returning();
      if (rows[0] === undefined) return null;
      const kept = tx
        .select({ fileHash: dealFiles.fileHash })
        .from(dealFiles)
        .where(ofSide)
        .orderBy(desc(dealFiles.updatedAt))
        .limit(DEAL_FILE_VERSIONS);
      await tx
        .delete(dealFiles)
        .where(and(ofSide, not(dealFiles.filed), notInArray(dealFiles.fileHash, kept)));
      return mapDealFile(rows[0]);
    });
  }

  async list(proposalId: string): Promise<DealFileRecord[]> {
    const rows = await this.db
      .selectDistinctOn([dealFiles.side])
      .from(dealFiles)
      .where(eq(dealFiles.proposalId, proposalId))
      .orderBy(dealFiles.side, desc(dealFiles.filed), desc(dealFiles.updatedAt));
    return rows.map(mapDealFile);
  }

  async markFiled(proposalId: string, side: LedgerSide, fileHash: string): Promise<boolean> {
    const ofSide = and(eq(dealFiles.proposalId, proposalId), eq(dealFiles.side, side));
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .update(dealFiles)
        .set({ filed: true })
        .where(and(ofSide, eq(dealFiles.fileHash, fileHash)))
        .returning({ side: dealFiles.side });
      if (rows.length === 0) return false;
      await tx.delete(dealFiles).where(and(ofSide, not(dealFiles.filed)));
      return true;
    });
  }

  /** The file a side's offer named; an erased one stays erased. */
  #filed(proposalId: string, side: LedgerSide) {
    return and(
      eq(dealFiles.proposalId, proposalId),
      eq(dealFiles.side, side),
      dealFiles.filed,
      isNotNull(dealFiles.authorUserId),
    );
  }

  async setSummary(
    proposalId: string,
    side: LedgerSide,
    summary: string,
    offer: string,
  ): Promise<void> {
    await this.db.update(dealFiles).set({ summary, offer }).where(this.#filed(proposalId, side));
  }

  async setReply(
    proposalId: string,
    side: LedgerSide,
    reply: string,
    replyAuthorUserId: string,
  ): Promise<boolean> {
    const rows = await this.db
      .update(dealFiles)
      .set({ reply, replyAuthorUserId })
      .where(and(this.#filed(proposalId, side), isNull(dealFiles.reply)))
      .returning({ side: dealFiles.side });
    return rows.length > 0;
  }

  async setPicked(proposalId: string, winner: LedgerSide): Promise<void> {
    await this.db
      .update(dealFiles)
      .set({ picked: sql`${dealFiles.side} = ${winner}` })
      .where(and(eq(dealFiles.proposalId, proposalId), dealFiles.filed));
  }

  #by(userId: string) {
    return or(eq(dealFiles.authorUserId, userId), eq(dealFiles.replyAuthorUserId, userId));
  }

  async listByAuthor(userId: string): Promise<DealFileRecord[]> {
    const rows = await this.db.select().from(dealFiles).where(this.#by(userId));
    return rows.map(mapDealFile);
  }

  async eraseAuthor(userId: string): Promise<number> {
    const wrote = sql`${dealFiles.authorUserId} = ${userId}`;
    const replied = sql`${dealFiles.replyAuthorUserId} = ${userId}`;
    const rows = await this.db
      .update(dealFiles)
      .set({
        authorUserId: sql`CASE WHEN ${wrote} THEN NULL ELSE ${dealFiles.authorUserId} END`,
        body: sql`CASE WHEN ${wrote} THEN '' ELSE ${dealFiles.body} END`,
        summary: sql`CASE WHEN ${wrote} THEN NULL ELSE ${dealFiles.summary} END`,
        replyAuthorUserId: sql`CASE WHEN ${replied} THEN NULL ELSE ${dealFiles.replyAuthorUserId} END`,
        reply: sql`CASE WHEN ${replied} THEN '' ELSE ${dealFiles.reply} END`,
      })
      .where(this.#by(userId))
      .returning({ side: dealFiles.side });
    return rows.length;
  }

  async clear(): Promise<void> {
    await this.db.delete(dealFiles);
  }
}

const mapJuror = (row: typeof jurors.$inferSelect): JurorRecord => ({
  ...row,
  updatedAt: iso(row.updatedAt),
});

export class DrizzleJurorStore implements JurorStore {
  constructor(private readonly db: Db) {}

  async request(record: JurorRecord): Promise<JurorRecord | null> {
    const updatedAt = new Date(record.updatedAt);
    const { userId, walletAccountId } = record;
    try {
      return await this.db.transaction(async (tx) => {
        if (userId !== null) {
          // An event that ends a place waits for this lock, or was there before it.
          await tx
            .select({ userId: users.userId })
            .from(users)
            .where(eq(users.userId, userId))
            .for('update');
          const [last] = await tx
            .select({ kind: jurorEvents.kind })
            .from(jurorEvents)
            .where(and(eq(jurorEvents.userId, userId), inArray(jurorEvents.kind, [...BAR_KINDS])))
            .orderBy(desc(jurorEvents.seq))
            .limit(1);
          if (last !== undefined && last.kind !== 'cleared') return null;
        }
        const rows = await tx
          .insert(jurors)
          .values({ ...record, wanted: true, updatedAt })
          .onConflictDoUpdate({
            target: [jurors.deploymentId, jurors.actorId],
            set: { userId, walletAccountId, wanted: true, updatedAt },
            setWhere: sql`${jurors.userId} = ${userId} OR NOT ${jurors.wanted}`,
          })
          .returning();
        return rows[0] ? mapJuror(rows[0]) : null;
      });
    } catch (error) {
      // `juror_user_uq`: this person is a juror with another wallet already.
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async listByUser(deploymentId: string, userId: string): Promise<JurorRecord[]> {
    const rows = await this.db
      .select()
      .from(jurors)
      .where(and(eq(jurors.deploymentId, deploymentId), eq(jurors.userId, userId)))
      .orderBy(desc(jurors.wanted));
    return rows.map(mapJuror);
  }

  async listAll(deploymentId: string): Promise<JurorRecord[]> {
    const rows = await this.db.select().from(jurors).where(eq(jurors.deploymentId, deploymentId));
    return rows.map(mapJuror);
  }

  async withdraw(deploymentId: string, userId: string, updatedAt: string): Promise<void> {
    await this.db
      .update(jurors)
      .set({ wanted: false, updatedAt: new Date(updatedAt) })
      .where(and(eq(jurors.deploymentId, deploymentId), eq(jurors.userId, userId), jurors.wanted));
  }

  async withdrawUser(userId: string, updatedAt: string): Promise<number> {
    const rows = await this.db
      .update(jurors)
      .set({
        userId: null,
        walletAccountId: null,
        wanted: false,
        updatedAt: new Date(updatedAt),
      })
      .where(eq(jurors.userId, userId))
      .returning({ jurorId: jurors.jurorId });
    return rows.length;
  }

  async claimPlace(
    jurorId: string,
    from: string | null,
    place: string,
    updatedAt: string,
  ): Promise<boolean> {
    const rows = await this.db
      .update(jurors)
      .set({ place, ...(from === place ? {} : { updatedAt: new Date(updatedAt) }) })
      .where(
        and(
          eq(jurors.jurorId, jurorId),
          jurors.wanted,
          from === null ? isNull(jurors.place) : eq(jurors.place, from),
        ),
      )
      .returning({ jurorId: jurors.jurorId });
    return rows.length > 0;
  }

  async setToldOf(jurorId: string, toldOf: string[]): Promise<void> {
    await this.db.update(jurors).set({ toldOf }).where(eq(jurors.jurorId, jurorId));
  }

  async delete(jurorId: string): Promise<void> {
    await this.db.delete(jurors).where(and(eq(jurors.jurorId, jurorId), not(jurors.wanted)));
  }

  async clear(): Promise<void> {
    await this.db.delete(jurors);
  }
}

export class DrizzleRoomVoterStore implements RoomVoterStore {
  constructor(private readonly db: Db) {}

  async request(record: RoomVoterRecord): Promise<RoomVoterRecord | null> {
    const updatedAt = new Date(record.updatedAt);
    try {
      const rows = await this.db
        .insert(roomVoters)
        .values({ ...record, wanted: true, member: false, updatedAt })
        .onConflictDoUpdate({
          target: [roomVoters.roomId, roomVoters.actorId],
          set: {
            userId: record.userId,
            walletAccountId: record.walletAccountId,
            wanted: true,
            updatedAt,
          },
          setWhere: sql`${roomVoters.userId} = ${record.userId} OR NOT (${roomVoters.wanted} OR ${roomVoters.member})`,
        })
        .returning();
      return rows[0] ? mapVoter(rows[0]) : null;
    } catch (error) {
      // `room_voter_user_uq`: this member votes with another wallet already.
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async getByUser(roomId: string, userId: string): Promise<RoomVoterRecord | null> {
    const rows = await this.db
      .select()
      .from(roomVoters)
      .where(and(eq(roomVoters.roomId, roomId), eq(roomVoters.userId, userId)))
      .orderBy(desc(roomVoters.wanted))
      .limit(1);
    return rows[0] ? mapVoter(rows[0]) : null;
  }

  async listAll(): Promise<RoomVoterRecord[]> {
    return (await this.db.select().from(roomVoters)).map(mapVoter);
  }

  async withdraw(roomId: string, userId: string, updatedAt: string): Promise<void> {
    await this.db
      .update(roomVoters)
      .set({ wanted: false, updatedAt: new Date(updatedAt) })
      .where(and(eq(roomVoters.roomId, roomId), eq(roomVoters.userId, userId), roomVoters.wanted));
  }

  async withdrawUser(userId: string): Promise<number> {
    const rows = await this.db
      .update(roomVoters)
      .set({ userId: null, walletAccountId: null, wanted: false })
      .where(eq(roomVoters.userId, userId))
      .returning({ voterId: roomVoters.voterId });
    return rows.length;
  }

  async setMember(
    roomId: string,
    actorId: string,
    member: boolean,
    updatedAt: string,
  ): Promise<void> {
    await this.db
      .update(roomVoters)
      .set({ member, updatedAt: new Date(updatedAt) })
      .where(and(eq(roomVoters.roomId, roomId), eq(roomVoters.actorId, actorId)));
  }

  async deleteSettled(voterId: string): Promise<void> {
    await this.db
      .delete(roomVoters)
      .where(
        and(
          eq(roomVoters.voterId, voterId),
          eq(roomVoters.wanted, false),
          eq(roomVoters.member, false),
        ),
      );
  }

  async clear(): Promise<void> {
    await this.db.delete(roomVoters);
  }
}

// ---------------------------------------------------------------------------
// Challenges
// ---------------------------------------------------------------------------

function mapChallenge(row: typeof governanceChallenges.$inferSelect): ChallengeRecord {
  return {
    challengeId: row.challengeId,
    proposalId: row.proposalId,
    challengerUserId: row.challengerUserId,
    challengeType: row.challengeType,
    description: row.description,
    evidenceRefs: row.evidenceRefs as string[],
    state: row.state,
    resolutionNote: row.resolutionNote,
    resolvedByUserId: row.resolvedByUserId,
    createdAt: iso(row.createdAt),
    resolvedAt: isoOrNull(row.resolvedAt),
  };
}

export class DrizzleChallengeStore implements ChallengeStore {
  constructor(private readonly db: DbExecutor) {}

  async getById(challengeId: string): Promise<ChallengeRecord | null> {
    const rows = await this.db
      .select()
      .from(governanceChallenges)
      .where(eq(governanceChallenges.challengeId, challengeId))
      .limit(1);
    return rows[0] ? mapChallenge(rows[0]) : null;
  }

  async insert(record: ChallengeRecord): Promise<ChallengeRecord> {
    await this.db.insert(governanceChallenges).values({
      challengeId: record.challengeId,
      proposalId: record.proposalId,
      challengerUserId: record.challengerUserId,
      challengeType: record.challengeType,
      description: record.description,
      evidenceRefs: record.evidenceRefs,
      state: record.state,
      resolutionNote: record.resolutionNote,
      resolvedByUserId: record.resolvedByUserId,
      createdAt: new Date(record.createdAt),
      resolvedAt: dateOrNull(record.resolvedAt),
    });
    return record;
  }

  async transition(
    challengeId: string,
    from: ChallengeRecord['state'],
    to: ChallengeRecord['state'],
    resolution: { note: string | null; resolvedByUserId: string | null; resolvedAt: string },
  ): Promise<ChallengeRecord | null> {
    const rows = await this.db
      .update(governanceChallenges)
      .set({
        state: to,
        resolutionNote: resolution.note,
        resolvedByUserId: resolution.resolvedByUserId,
        resolvedAt: to === 'escalated' ? null : new Date(resolution.resolvedAt),
      })
      .where(
        and(
          eq(governanceChallenges.challengeId, challengeId),
          eq(governanceChallenges.state, from),
        ),
      )
      .returning();
    return rows[0] ? mapChallenge(rows[0]) : null;
  }

  async listByProposal(proposalId: string): Promise<ChallengeRecord[]> {
    const rows = await this.db
      .select()
      .from(governanceChallenges)
      .where(eq(governanceChallenges.proposalId, proposalId))
      .orderBy(governanceChallenges.createdAt);
    return rows.map(mapChallenge);
  }

  async clear(): Promise<void> {
    await this.db.delete(governanceChallenges);
  }
}

// ---------------------------------------------------------------------------
// Reconciliation snapshots (append-only) + attestations
// ---------------------------------------------------------------------------

function mapSnapshot(row: typeof treasuryReconciliationSnapshots.$inferSelect): SnapshotRecord {
  return {
    snapshotId: row.snapshotId,
    treasuryId: row.treasuryId,
    asset: row.asset,
    productLedgerBalance: row.productLedgerBalance,
    receiptsBalance: row.receiptsBalance,
    onchainObservedBalance: row.onchainObservedBalance,
    gap: row.gap,
    explanation: (row.explanation as Record<string, unknown> | null) ?? null,
    result: row.result,
    observedAt: iso(row.observedAt),
  };
}

export class DrizzleSnapshotStore implements SnapshotStore {
  constructor(private readonly db: Db) {}

  async append(record: SnapshotRecord): Promise<SnapshotRecord> {
    await this.db.insert(treasuryReconciliationSnapshots).values({
      snapshotId: record.snapshotId,
      treasuryId: record.treasuryId,
      asset: record.asset,
      productLedgerBalance: record.productLedgerBalance,
      receiptsBalance: record.receiptsBalance,
      onchainObservedBalance: record.onchainObservedBalance,
      gap: record.gap,
      explanation: record.explanation,
      result: record.result,
      observedAt: new Date(record.observedAt),
    });
    return record;
  }

  async latestByTreasuryAsset(treasuryId: string, asset: string): Promise<SnapshotRecord | null> {
    const rows = await this.db
      .select()
      .from(treasuryReconciliationSnapshots)
      .where(
        and(
          eq(treasuryReconciliationSnapshots.treasuryId, treasuryId),
          eq(treasuryReconciliationSnapshots.asset, asset),
        ),
      )
      .orderBy(desc(treasuryReconciliationSnapshots.observedAt))
      .limit(1);
    return rows[0] ? mapSnapshot(rows[0]) : null;
  }

  async listByTreasury(treasuryId: string, limit: number): Promise<SnapshotRecord[]> {
    const rows = await this.db
      .select()
      .from(treasuryReconciliationSnapshots)
      .where(eq(treasuryReconciliationSnapshots.treasuryId, treasuryId))
      .orderBy(desc(treasuryReconciliationSnapshots.observedAt))
      .limit(limit);
    return rows.map(mapSnapshot);
  }

  /** Test/dev reset ONLY (interface parity with the in-memory store).  The
   *  append-only trigger rejects row DELETEs, so the sole reset path is
   *  TRUNCATE (which does not fire row-level triggers). */
  async clear(): Promise<void> {
    await this.db.execute(sql`truncate table ${treasuryReconciliationSnapshots}`);
  }
}

export class DrizzleAttestationStore implements AttestationStore {
  constructor(private readonly db: Db) {}

  async get(roomId: string, item: AttestationRecord['item']): Promise<AttestationRecord | null> {
    const rows = await this.db
      .select()
      .from(roomReadinessAttestations)
      .where(
        and(eq(roomReadinessAttestations.roomId, roomId), eq(roomReadinessAttestations.item, item)),
      )
      .limit(1);
    const row = rows[0];
    return row
      ? {
          roomId: row.roomId,
          item: row.item as AttestationRecord['item'],
          attestedByUserId: row.attestedByUserId,
          note: row.note,
          createdAt: iso(row.createdAt),
        }
      : null;
  }

  async upsert(record: AttestationRecord): Promise<AttestationRecord> {
    await this.db
      .insert(roomReadinessAttestations)
      .values({
        roomId: record.roomId,
        item: record.item,
        attestedByUserId: record.attestedByUserId,
        note: record.note,
        createdAt: new Date(record.createdAt),
      })
      .onConflictDoUpdate({
        target: [roomReadinessAttestations.roomId, roomReadinessAttestations.item],
        set: {
          attestedByUserId: record.attestedByUserId,
          note: record.note,
          createdAt: new Date(record.createdAt),
        },
      });
    return record;
  }

  async clear(): Promise<void> {
    await this.db.delete(roomReadinessAttestations);
  }
}

/** Build every WS-M Postgres adapter over one client (the production boot). */
export function createDrizzleTreasuryStores(db: Db) {
  return {
    profiles: new DrizzleGovernanceProfileStore(db),
    charters: new DrizzleCharterStore(db),
    treasuries: new DrizzleTreasuryStore(db),
    intents: new DrizzlePaymentIntentStore(db),
    budgets: new DrizzleActionBudgetStore(db),
    voters: new DrizzleRoomVoterStore(db),
    dealFiles: new DrizzleDealFileStore(db),
    jurors: new DrizzleJurorStore(db),
    duty: new DrizzleJuryDutyStore(db),
    challenges: new DrizzleChallengeStore(db),
    snapshots: new DrizzleSnapshotStore(db),
    attestations: new DrizzleAttestationStore(db),
    transact: ((work) =>
      db.transaction((tx) =>
        work({
          proposals: new DrizzleGovernanceProposalStore(tx),
          challenges: new DrizzleChallengeStore(tx),
          budgets: new DrizzleActionBudgetStore(tx),
          governanceAudit: new DrizzleGovernanceAuditStore(tx),
          profiles: new DrizzleGovernanceProfileStore(tx),
          charters: new DrizzleCharterStore(tx),
        }),
      )) satisfies TreasuryTransact,
  };
}
