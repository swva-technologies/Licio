// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M treasury-and-governance tables (SPEC §22.2;
// docs/planning/14-treasury-and-governance.md), in the isolated `knomosis`
// bounded context.  Isolation rule (WS-D.3.2, extended): the ONLY hard foreign
// keys leaving this context point at `public.users` (the identity root) or stay
// WITHIN the wallet/knomosis context — room references are SOFT (bare uuid, no
// FK), so no SQL join path can connect financial data to the ranking/attention
// context (the structural "no pay-to-rank" guarantee).  Every table here is
// registered in the schema-isolation allowlist (packages/db/src/isolation.ts).
//
// Amount discipline (SPEC §22.2): monetary amounts are `numeric(78,0)` minor
// units read/written as decimal STRINGS; services compare them with the exact
// decimal math in @licio/governance — never IEEE floats.

import { JUROR_EVENT_KINDS, type JurorEventKind } from '@licio/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { instant } from './_custom.js';
import { knomosisSchema, roomLawPacks } from './governance.js';
import {
  governanceProposals,
  knomosisActionRecords,
  knomosisDeployments,
} from './knomosis-gateway.js';
import { users } from './user.js';
import { walletAccounts } from './wallet/wallet-account.js';

// ---------------------------------------------------------------------------
// Enums.
// ---------------------------------------------------------------------------

export const treasuryFreezeStateEnum = knomosisSchema.enum('treasury_freeze_state', [
  'active',
  'frozen',
]);

export const treasuryReconciliationStateEnum = knomosisSchema.enum(
  'treasury_reconciliation_state',
  ['synced', 'pending', 'divergent'],
);

export const paymentTargetTypeEnum = knomosisSchema.enum('payment_target_type', [
  'treasury_deposit',
  'bounty_contribution',
]);

/** The ten §22.2 payment-intent execution states (WS-M.3.1a/b). */
export const paymentExecutionStateEnum = knomosisSchema.enum('payment_execution_state', [
  'created',
  'preflighted',
  'quoted',
  'signed',
  'submitted',
  'pending',
  'finalized',
  'disputed',
  'abandoned',
  'failed',
]);

export const paymentJurisdictionStateEnum = knomosisSchema.enum('payment_jurisdiction_state', [
  'allowed',
  'restricted',
  'blocked',
]);

export const paymentComplianceStateEnum = knomosisSchema.enum('payment_compliance_state', [
  'pending',
  'cleared',
  'flagged',
  'blocked',
]);

export const governanceChallengeTypeEnum = knomosisSchema.enum('governance_challenge_type', [
  'coi',
  'fraud',
  'capture',
  'legal',
  'evidence_defect',
]);

export const governanceChallengeRecordStateEnum = knomosisSchema.enum(
  'governance_challenge_record_state',
  ['open', 'upheld', 'dismissed', 'escalated'],
);

export const treasurySnapshotResultEnum = knomosisSchema.enum('treasury_snapshot_result', [
  'synced',
  'explained',
  'divergent',
]);

// ---------------------------------------------------------------------------
// RoomGovernanceProfile (WS-M.1.1a).  `governance_mode` stays the SSOT on the
// `public.rooms` row (written only through the WS-L.4.1g transition gate); the
// profile carries everything else (§22.2) keyed by the soft room id.
// ---------------------------------------------------------------------------

export const roomGovernanceProfiles = knomosisSchema.table('room_governance_profile', {
  roomId: uuid('room_id').primaryKey(), // soft ref (isolation)
  lawPackId: uuid('law_pack_id').references(() => roomLawPacks.lawPackId, {
    onDelete: 'set null',
  }),
  charterVersionId: uuid('charter_version_id').references(
    () => governanceCharterVersions.charterVersionId,
    { onDelete: 'set null' },
  ),
  treasuryId: uuid('treasury_id').references(() => roomTreasuries.treasuryId, {
    onDelete: 'set null',
  }),
  /** §22.2 policy refs — `{ lawPackId, section }` derived at law-pack adoption. */
  quorumPolicyRef: jsonb('quorum_policy_ref'),
  thresholdPolicyRef: jsonb('threshold_policy_ref'),
  timelockPolicyRef: jsonb('timelock_policy_ref'),
  freezeState: treasuryFreezeStateEnum('freeze_state').notNull().default('active'),
  /** Safe, non-leaking status text — never investigative detail (§29.7). */
  freezeReason: text('freeze_reason'),
  pauseFlags: jsonb('pause_flags')
    .notNull()
    .default(sql`'{"deposits":false,"proposals":false,"executions":false}'::jsonb`),
  updatedAt: instant('updated_at').notNull().defaultNow(),
});
export type RoomGovernanceProfileRow = typeof roomGovernanceProfiles.$inferSelect;

// ---------------------------------------------------------------------------
// Charter versions (WS-M.1.2a) — immutable, hash-committed (append-only
// trigger in the migration).
// ---------------------------------------------------------------------------

export const governanceCharterVersions = knomosisSchema.table(
  'governance_charter_version',
  {
    charterVersionId: uuid('charter_version_id').primaryKey().defaultRandom(),
    roomId: uuid('room_id').notNull(), // soft ref
    version: integer('version').notNull(),
    /** The eight required plain-language sections (charterSectionsSchema). */
    sections: jsonb('sections').notNull(),
    /** 0x-prefixed SHA-256 over the canonical sections (WS-M.1.2a). */
    contentHash: text('content_hash').notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => users.userId, {
      onDelete: 'set null',
    }),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('charter_version_room_version_uq').on(t.roomId, t.version)],
);
export type GovernanceCharterVersionRow = typeof governanceCharterVersions.$inferSelect;

// ---------------------------------------------------------------------------
// RoomTreasury (WS-M.2.1a) — the REAL-asset treasury (the simulated one lives
// in `sim_treasury`, deliberately separate).
// ---------------------------------------------------------------------------

export const roomTreasuries = knomosisSchema.table(
  'room_treasury',
  {
    treasuryId: uuid('treasury_id').primaryKey().defaultRandom(),
    roomId: uuid('room_id').notNull(), // soft ref; unique below (one per room)
    deploymentId: uuid('deployment_id')
      .notNull()
      .references(() => knomosisDeployments.deploymentId, { onDelete: 'restrict' }),
    /** The room's number on the ledger; its treasury is account 2^63 + room.
     *  The service checks the ledger's steward of it (WS-M.2.1b). */
    ledgerRoom: bigint('ledger_room', { mode: 'bigint' }).notNull(),
    acceptedAssets: jsonb('accepted_assets').notNull(), // string[]
    /** Latest RECONCILED balances (asset → minor-unit string); never live. */
    balanceSnapshot: jsonb('balance_snapshot'),
    balancesReconciledAt: instant('balances_reconciled_at'),
    /** depositLimitsSchema: per-user/per-room/per-deposit + period. */
    depositLimits: jsonb('deposit_limits').notNull(),
    freezeState: treasuryFreezeStateEnum('freeze_state').notNull().default('active'),
    freezeReason: text('freeze_reason'),
    /** True when the freeze is a room-scope CASCADE (migration 0085): the
     *  structural marker room unfreezes clear by — never reason-text equality. */
    freezeCascade: boolean('freeze_cascaded').notNull().default(false),
    pauseFlags: jsonb('pause_flags')
      .notNull()
      .default(sql`'{"deposits":false,"proposals":false,"executions":false}'::jsonb`),
    reconciliationState: treasuryReconciliationStateEnum('reconciliation_state')
      .notNull()
      .default('pending'),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('room_treasury_room_uq').on(t.roomId),
    uniqueIndex('room_treasury_ledger_room_uq').on(t.deploymentId, t.ledgerRoom),
    check('room_treasury_ledger_room_check', sql`${t.ledgerRoom} >= 0`),
  ],
);
export type RoomTreasuryRow = typeof roomTreasuries.$inferSelect;

// ---------------------------------------------------------------------------
// PaymentIntent (WS-M.3.1a) — 13-state lifecycle, fail-closed compliance.
// ---------------------------------------------------------------------------

export const paymentIntents = knomosisSchema.table(
  'payment_intent',
  {
    paymentIntentId: uuid('payment_intent_id').primaryKey().defaultRandom(),
    // Nullable + set-null: the intent is room financial history and must survive
    // the actor's account erasure (the WS-L data-rights purge nulls it).
    userId: uuid('user_id').references(() => users.userId, { onDelete: 'set null' }),
    roomId: uuid('room_id').notNull(), // soft ref
    treasuryId: uuid('treasury_id')
      .notNull()
      .references(() => roomTreasuries.treasuryId, { onDelete: 'restrict' }),
    targetType: paymentTargetTypeEnum('target_type').notNull(),
    /** Soft target ref (treasury or bounty). */
    targetId: uuid('target_id').notNull(),
    asset: text('asset').notNull(),
    amount: numeric('amount', { precision: 78, scale: 0 }).notNull(),
    /** Fail-closed defaults: an intent that skips preflight cannot proceed. */
    jurisdictionState: paymentJurisdictionStateEnum('jurisdiction_state')
      .notNull()
      .default('blocked'),
    complianceState: paymentComplianceStateEnum('compliance_state').notNull().default('pending'),
    executionState: paymentExecutionStateEnum('execution_state').notNull().default('created'),
    retryCount: integer('retry_count').notNull().default(0),
    quoteRef: jsonb('quote_ref'),
    /** The WS-L action record once signed + submitted (intra-context FK). */
    actionRecordId: uuid('action_record_id').references(
      () => knomosisActionRecords.actionRecordId,
      { onDelete: 'set null' },
    ),
    /** Soft ref to the knomosis receipt once finalized. */
    receiptId: uuid('receipt_id'),
    idempotencyKey: uuid('idempotency_key').notNull(),
    expiresAt: instant('expires_at').notNull(),
    createdAt: instant('created_at').notNull().defaultNow(),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [
    // Idempotency scope (user, room, key) — WS-M.3.1c.  The key row is written
    // in the same transaction as the intent (the unique index IS the record).
    uniqueIndex('payment_intent_idem_uq').on(t.userId, t.roomId, t.idempotencyKey),
    // ONE intent per WS-L action record (0087): the attach race's loser hits
    // this instead of double-settling a single transfer.
    uniqueIndex('payment_intent_action_uq')
      .on(t.actionRecordId)
      .where(sql`${t.actionRecordId} IS NOT NULL`),
    index('payment_intent_room_idx').on(t.roomId, t.createdAt),
    index('payment_intent_state_idx').on(t.executionState, t.expiresAt),
    index('payment_intent_treasury_idx').on(t.treasuryId, t.targetType),
  ],
);
export type PaymentIntentRow = typeof paymentIntents.$inferSelect;

// ---------------------------------------------------------------------------
// ActionBudget (WS-M.3.2a; §17.7) — capacity units, NEVER transferable, and
// structurally invisible to ranking (no path out of this schema).
// ---------------------------------------------------------------------------

export const actionBudgets = knomosisSchema.table(
  'action_budget',
  {
    budgetId: uuid('budget_id').primaryKey().defaultRandom(),
    roomId: uuid('room_id').notNull(), // soft ref
    /** `user:<uuid>` or `workflow:<name>` — the budget subject. */
    actorKey: text('actor_key').notNull(),
    availableUnits: bigint('available_units', { mode: 'number' }).notNull().default(0),
    lastRefillAt: instant('last_refill_at').notNull().defaultNow(),
    /** Abuse-team imposed limits/freezes (documented policy, WS-M.3.2a). */
    rateLimitState: jsonb('rate_limit_state'),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('action_budget_actor_uq').on(t.roomId, t.actorKey)],
);
export type ActionBudgetRow = typeof actionBudgets.$inferSelect;

// ---------------------------------------------------------------------------
// The ledger's voters, as Licio asked for them (GL.7).
// ---------------------------------------------------------------------------

export const roomVoters = knomosisSchema.table(
  'room_voter',
  {
    voterId: uuid('voter_id').primaryKey().defaultRandom(),
    roomId: uuid('room_id').notNull(), // soft ref
    /** Null once the account is erased: the registrar still takes the role back. */
    userId: uuid('user_id').references(() => users.userId, { onDelete: 'set null' }),
    walletAccountId: uuid('wallet_account_id').references(() => walletAccounts.walletAccountId, {
      onDelete: 'set null',
    }),
    /** The wallet's account on the ledger. */
    actorId: text('actor_id').notNull(),
    /** Does the member ask to be a voter? */
    wanted: boolean('wanted').notNull(),
    /** Is the account one, by the ledger's last word? */
    member: boolean('member').notNull().default(false),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('room_voter_actor_uq').on(t.roomId, t.actorId),
    // One member, one vote: one wallet each.
    uniqueIndex('room_voter_user_uq').on(t.roomId, t.userId).where(sql`${t.wanted}`),
  ],
);
export type RoomVoterRow = typeof roomVoters.$inferSelect;

// ---------------------------------------------------------------------------
// Deals and juries: what the ledger does not hold.
// ---------------------------------------------------------------------------

/** What each side of a held grant writes for the jurors.  Until its offer names
 *  one, a side can have several versions. */
export const dealFiles = knomosisSchema.table(
  'deal_file',
  {
    proposalId: uuid('proposal_id')
      .notNull()
      .references(() => governanceProposals.proposalId, { onDelete: 'cascade' }),
    side: text('side').$type<'payer' | 'payee'>().notNull(),
    /** Null once the account is erased, and the text with it. */
    authorUserId: uuid('author_user_id').references(() => users.userId, { onDelete: 'set null' }),
    body: text('body').notNull(),
    /** What the side's offer on the ledger names. */
    fileHash: text('file_hash').notNull(),
    /** Shortened by a machine for the jurors. */
    summary: text('summary'),
    /** Has the offer been made?  The file is fixed from then on. */
    filed: boolean('filed').notNull().default(false),
    updatedAt: instant('updated_at').notNull().defaultNow(),
    /** One short answer to the other side's file, before the jurors are drawn. */
    reply: text('reply'),
    /** Who wrote the reply: the side's account can have changed hands since the file.
     *  Null once that person's account is erased, and the reply empty. */
    replyAuthorUserId: uuid('reply_author_user_id').references(() => users.userId, {
      onDelete: 'set null',
    }),
    /** What the side offered, in minor units, once a jury was drawn. */
    offer: numeric('offer', { precision: 78, scale: 0 }),
    /** Did the jurors pick that offer in the end?  Null until a jury has decided. */
    picked: boolean('picked'),
  },
  (t) => [
    primaryKey({ name: 'deal_file_pk', columns: [t.proposalId, t.side, t.fileHash] }),
    uniqueIndex('deal_file_filed_uq').on(t.proposalId, t.side).where(sql`${t.filed}`),
    check('deal_file_side_check', sql`${t.side} IN ('payer', 'payee')`),
  ],
);
export type DealFileRow = typeof dealFiles.$inferSelect;

/** The people Licio's registrar keeps in a deployment's pool of jurors. */
export const jurors = knomosisSchema.table(
  'juror',
  {
    jurorId: uuid('juror_id').primaryKey().defaultRandom(),
    deploymentId: uuid('deployment_id').notNull(),
    /** Null once the account is erased: the registrar still ends the place. */
    userId: uuid('user_id').references(() => users.userId, { onDelete: 'set null' }),
    walletAccountId: uuid('wallet_account_id').references(() => walletAccounts.walletAccountId, {
      onDelete: 'set null',
    }),
    /** The wallet's account on the ledger. */
    actorId: text('actor_id').notNull(),
    /** Does the person ask to be a juror? */
    wanted: boolean('wanted').notNull(),
    /** The place in the pool the registrar asked for; the ledger knows whose it is. */
    place: text('place'),
    /** The open cases this juror was told of. */
    toldOf: jsonb('told_of').$type<string[]>().notNull().default([]),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('juror_actor_uq').on(t.deploymentId, t.actorId),
    // One person, one place.
    uniqueIndex('juror_user_uq').on(t.deploymentId, t.userId).where(sql`${t.wanted}`),
  ],
);
export type JurorRow = typeof jurors.$inferSelect;

const SIDES = sql`('payer', 'payee')`;

/** The cases that jurors practise on: written ones, and disputes that are over. */
export const practiceCases = knomosisSchema.table(
  'practice_case',
  {
    caseId: uuid('case_id').primaryKey(),
    /** The held grant it was made from; null when it was written. */
    proposalId: uuid('proposal_id').references(() => governanceProposals.proposalId, {
      onDelete: 'cascade',
    }),
    title: text('title').notNull(),
    agreed: text('agreed').notNull(),
    payerSays: text('payer_says').notNull(),
    payeeSays: text('payee_says').notNull(),
    asset: text('asset').notNull(),
    amount: numeric('amount', { precision: 78, scale: 0 }).notNull(),
    payerOffer: numeric('payer_offer', { precision: 78, scale: 0 }).notNull(),
    payeeOffer: numeric('payee_offer', { precision: 78, scale: 0 }).notNull(),
    /** What the real jury picked. */
    ruled: text('ruled').$type<'payer' | 'payee'>(),
    /** What the jurors who practised on it agree on. */
    answer: text('answer').$type<'payer' | 'payee' | 'unclear'>(),
    /** Its text cannot be shown, or no longer. */
    withheld: boolean('withheld').notNull().default(false),
    createdAt: instant('created_at').notNull().defaultNow(),
    settledAt: instant('settled_at'),
  },
  (t) => [
    uniqueIndex('practice_case_proposal_uq')
      .on(t.proposalId)
      .where(sql`${t.proposalId} IS NOT NULL`),
    check('practice_case_ruled_check', sql`${t.ruled} IN ${SIDES}`),
    check('practice_case_answer_check', sql`${t.answer} IN ('payer', 'payee', 'unclear')`),
    check('practice_case_settled_check', sql`(${t.answer} IS NULL) = (${t.settledAt} IS NULL)`),
  ],
);
export type PracticeCaseRow = typeof practiceCases.$inferSelect;

/** Who was asked which practice case, and what they said. */
export const practiceAnswers = knomosisSchema.table(
  'practice_answer',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.userId, { onDelete: 'cascade' }),
    caseId: uuid('case_id')
      .notNull()
      .references(() => practiceCases.caseId, { onDelete: 'cascade' }),
    /** The duty day it was asked on; null before the person joined. */
    week: integer('week'),
    askedAt: instant('asked_at').notNull().defaultNow(),
    choice: text('choice').$type<'payer' | 'payee'>(),
    answeredAt: instant('answered_at'),
  },
  (t) => [
    // A written case can be asked again on a later duty day.
    unique('practice_answer_uq').on(t.userId, t.caseId, t.week).nullsNotDistinct(),
    index('practice_answer_case_idx').on(t.caseId, t.answeredAt),
    index('practice_answer_week_idx').on(t.week).where(sql`${t.week} IS NOT NULL`),
    check('practice_answer_choice_check', sql`${t.choice} IN ${SIDES}`),
    check('practice_answer_answered_check', sql`(${t.choice} IS NULL) = (${t.answeredAt} IS NULL)`),
  ],
);
export type PracticeAnswerRow = typeof practiceAnswers.$inferSelect;

/** Why a juror voted as they did, for each choice they drafted a vote for. */
export const jurorOpinions = knomosisSchema.table(
  'juror_opinion',
  {
    proposalId: uuid('proposal_id')
      .notNull()
      .references(() => governanceProposals.proposalId, { onDelete: 'cascade' }),
    onAppeal: boolean('on_appeal').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.userId, { onDelete: 'cascade' }),
    choice: text('choice').$type<'payer' | 'payee'>().notNull(),
    reasons: text('reasons').notNull(),
    /** Does the ledger have the vote? */
    cast: boolean('cast').notNull().default(false),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: 'juror_opinion_pk',
      columns: [t.proposalId, t.onAppeal, t.userId, t.choice],
    }),
    index('juror_opinion_user_idx').on(t.userId),
    check('juror_opinion_choice_check', sql`${t.choice} IN ${SIDES}`),
  ],
);
export type JurorOpinionRow = typeof jurorOpinions.$inferSelect;

/** Who was drawn for which dispute, also if they never voted. */
export const jurorDraws = knomosisSchema.table(
  'juror_draw',
  {
    proposalId: uuid('proposal_id')
      .notNull()
      .references(() => governanceProposals.proposalId, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.userId, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ name: 'juror_draw_pk', columns: [t.proposalId, t.userId] }),
    index('juror_draw_user_idx').on(t.userId),
  ],
);
export type JurorDrawRow = typeof jurorDraws.$inferSelect;

/** What became of each juror.  Rows are only added. */
export const jurorEvents = knomosisSchema.table(
  'juror_event',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.userId, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    kind: text('kind').$type<JurorEventKind>().notNull(),
    week: integer('week'),
    note: text('note'),
    /** The person at Licio who decided it. */
    byUserId: uuid('by_user_id').references(() => users.userId, { onDelete: 'set null' }),
    at: instant('at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'juror_event_pk', columns: [t.userId, t.seq] }),
    uniqueIndex('juror_event_week_uq').on(t.userId, t.week).where(sql`${t.week} IS NOT NULL`),
    index('juror_event_at_idx').on(t.at),
    check(
      'juror_event_kind_check',
      sql`${t.kind} IN (${sql.raw(JUROR_EVENT_KINDS.map((kind) => `'${kind}'`).join(', '))})`,
    ),
    check(
      'juror_event_week_check',
      sql`(${t.week} IS NOT NULL) = (${t.kind} IN ('done', 'missed'))`,
    ),
  ],
);
export type JurorEventRow = typeof jurorEvents.$inferSelect;

// ---------------------------------------------------------------------------
// GovernanceChallenge (WS-M.4.3a).
// ---------------------------------------------------------------------------

export const governanceChallenges = knomosisSchema.table(
  'governance_challenge',
  {
    challengeId: uuid('challenge_id').primaryKey().defaultRandom(),
    proposalId: uuid('proposal_id')
      .notNull()
      .references(() => governanceProposals.proposalId, { onDelete: 'cascade' }),
    challengerUserId: uuid('challenger_user_id').references(() => users.userId, {
      onDelete: 'set null',
    }),
    challengeType: governanceChallengeTypeEnum('challenge_type').notNull(),
    description: text('description').notNull(),
    evidenceRefs: jsonb('evidence_refs').notNull(), // string[]
    state: governanceChallengeRecordStateEnum('state').notNull().default('open'),
    resolutionNote: text('resolution_note'),
    resolvedByUserId: uuid('resolved_by_user_id').references(() => users.userId, {
      onDelete: 'set null',
    }),
    createdAt: instant('created_at').notNull().defaultNow(),
    resolvedAt: instant('resolved_at'),
  },
  (t) => [index('governance_challenge_proposal_idx').on(t.proposalId, t.state)],
);
export type GovernanceChallengeRow = typeof governanceChallenges.$inferSelect;

// ---------------------------------------------------------------------------
// TreasuryReconciliationSnapshot (WS-M.5.2a) — zero-or-explained, immutable
// (append-only trigger in the migration).
// ---------------------------------------------------------------------------

export const treasuryReconciliationSnapshots = knomosisSchema.table(
  'treasury_reconciliation_snapshot',
  {
    snapshotId: uuid('snapshot_id').primaryKey().defaultRandom(),
    treasuryId: uuid('treasury_id')
      .notNull()
      .references(() => roomTreasuries.treasuryId, { onDelete: 'cascade' }),
    asset: text('asset').notNull(),
    productLedgerBalance: numeric('product_ledger_balance', { precision: 78, scale: 0 }).notNull(),
    receiptsBalance: numeric('receipts_balance', { precision: 78, scale: 0 }).notNull(),
    onchainObservedBalance: numeric('onchain_observed_balance', {
      precision: 78,
      scale: 0,
    }).notNull(),
    /** Max pairwise absolute difference. */
    gap: numeric('gap', { precision: 78, scale: 0 }).notNull(),
    /** Non-null REQUIRED when result = 'explained' (CHECK in the migration). */
    explanation: jsonb('explanation'),
    result: treasurySnapshotResultEnum('result').notNull(),
    observedAt: instant('observed_at').notNull().defaultNow(),
  },
  (t) => [index('treasury_snapshot_treasury_idx').on(t.treasuryId, t.observedAt)],
);
export type TreasuryReconciliationSnapshotRow = typeof treasuryReconciliationSnapshots.$inferSelect;

// ---------------------------------------------------------------------------
// Readiness attestations (WS-M.1.2d/e): the steward's safety-override
// acknowledgment and the platform-recorded external audit.
// ---------------------------------------------------------------------------

export const roomReadinessAttestations = knomosisSchema.table(
  'room_readiness_attestation',
  {
    roomId: uuid('room_id').notNull(), // soft ref
    /** ReadinessRequirement id ('safety_override_acknowledged' | 'external_audit_passed'). */
    item: text('item').notNull(),
    attestedByUserId: uuid('attested_by_user_id').references(() => users.userId, {
      onDelete: 'set null',
    }),
    note: text('note').notNull(),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.roomId, t.item] })],
);
export type RoomReadinessAttestationRow = typeof roomReadinessAttestations.$inferSelect;
