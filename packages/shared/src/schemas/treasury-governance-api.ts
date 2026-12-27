// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M treasury-and-governance wire contracts (SPEC §22.2, §23.4;
// docs/planning/14-treasury-and-governance.md).  The real-asset surface that
// composes with the shipped WS-L.4 simulation contracts in `knomosis-api.ts`:
// governance profiles, versioned charters, law-pack registration/validation,
// room treasuries + deposits, the 13-state payment-intent lifecycle, the
// proposals a room votes on in the Knomosis ledger and their challenges, the
// registration of voters, action budgets, freeze/pause, reconciliation
// snapshots, and the accounting export.  Monetary amounts are integer minor-unit strings (never
// floats); every response is zod-validated on BOTH sides of the wire.
//
// This file is also the CANONICAL home of the WS-M state vocabularies —
// `@licio/governance` (which depends on this package) imports them for its
// pure transition tables, so the wire and the domain can never drift.

import { z } from 'zod';
import { LEDGER_VOTE_CHOICES } from '../knomosis/ledger-action.js';
import { LEDGER_TREASURY_BASE } from '../knomosis/ledger-binding.js';
import {
  dealStepSchema,
  hexAddressSchema,
  roomActionTypeSchema,
  uint64StringSchema,
} from '../knomosis/typed-data.js';
import { isoTimestampSchema, uuidSchema } from './common.js';
import {
  governanceTabResponseSchema,
  hash32Schema,
  minorUnitAmountSchema,
  PROPOSAL_CHALLENGE_STATES,
  positiveMinorUnitAmountSchema,
  READINESS_REQUIREMENTS,
} from './knomosis-api.js';

// ---------------------------------------------------------------------------
// Canonical WS-M state vocabularies (consumed by @licio/governance lifecycle).
// ---------------------------------------------------------------------------

/** Where a payment stands with compliance review. */
export const paymentComplianceStateSchema = z.enum(['pending', 'cleared', 'flagged', 'blocked']);

/** The ten §22.2 payment-intent execution states (WS-M.3.1a/b). */
export const PAYMENT_INTENT_STATES = [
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
] as const;
export type PaymentIntentState = (typeof PAYMENT_INTENT_STATES)[number];
export const paymentIntentStateSchema = z.enum(PAYMENT_INTENT_STATES);
/** States a payment rests in: nothing but its user's retry of a failed one moves it
 *  on.  A dispute is a review of a final payment, not a payment in flight. */
export const PAYMENT_INTENT_RESTING_STATES = [
  'finalized',
  'abandoned',
  'failed',
  'disputed',
] as const satisfies readonly PaymentIntentState[];

/** §22.2 payment targets: money paid IN.  A payout is a proposal's. */
export const PAYMENT_TARGET_TYPES = ['treasury_deposit', 'bounty_contribution'] as const;
export type PaymentTargetType = (typeof PAYMENT_TARGET_TYPES)[number];
export const paymentTargetTypeSchema = z.enum(PAYMENT_TARGET_TYPES);

/** WS-M.4.3a challenge taxonomy. */
export const PROPOSAL_CHALLENGE_TYPES = [
  'coi',
  'fraud',
  'capture',
  'legal',
  'evidence_defect',
] as const;
export type ProposalChallengeType = (typeof PROPOSAL_CHALLENGE_TYPES)[number];
export const proposalChallengeTypeSchema = z.enum(PROPOSAL_CHALLENGE_TYPES);

/** Per-challenge lifecycle states (the proposal-level column adds 'none'). */
export const CHALLENGE_RECORD_STATES = ['open', 'upheld', 'dismissed', 'escalated'] as const;
export type ProposalChallengeState = (typeof CHALLENGE_RECORD_STATES)[number];
export const proposalChallengeStateSchema = z.enum(CHALLENGE_RECORD_STATES);

/** WS-M.2.4a freeze trigger sources (authorization differs per source). */
export const TREASURY_FREEZE_SOURCES = [
  'automated_monitoring',
  'platform_security',
  'legal',
  'trust_safety',
  'steward',
] as const;
export type TreasuryFreezeSource = (typeof TREASURY_FREEZE_SOURCES)[number];

/** Reconciliation snapshot results (WS-M.5.2a — zero-or-explained). */
export const RECONCILIATION_SNAPSHOT_RESULTS = ['synced', 'explained', 'divergent'] as const;
export type ReconciliationSnapshotResult = (typeof RECONCILIATION_SNAPSHOT_RESULTS)[number];

/** Treasury-level reconciliation states on the dashboard row. */
export const TREASURY_RECONCILIATION_STATES = ['synced', 'pending', 'divergent'] as const;

// ---------------------------------------------------------------------------
// Room governance profile (WS-M.1.1a).
// ---------------------------------------------------------------------------

export const pauseFlagsSchema = z
  .object({
    deposits: z.boolean(),
    proposals: z.boolean(),
    executions: z.boolean(),
  })
  .strict();
export type PauseFlags = z.infer<typeof pauseFlagsSchema>;

export const roomGovernanceProfileSchema = z
  .object({
    room_id: uuidSchema,
    /** The room-row SSOT mode, projected for one-read convenience. */
    governance_mode: z.string().min(1).max(32),
    law_pack_id: uuidSchema.nullable(),
    charter_version_id: uuidSchema.nullable(),
    treasury_id: uuidSchema.nullable(),
    freeze_state: z.enum(['active', 'frozen']),
    /** Safe, non-leaking status text (never investigative detail — §29.7). */
    freeze_reason: z.string().max(500).nullable(),
    pause_flags: pauseFlagsSchema,
    updated_at: isoTimestampSchema,
  })
  .strict();
export type RoomGovernanceProfile = z.infer<typeof roomGovernanceProfileSchema>;

export const roomGovernanceProfileResponseSchema = z
  .object({ profile: roomGovernanceProfileSchema })
  .strict();
export type RoomGovernanceProfileResponse = z.infer<typeof roomGovernanceProfileResponseSchema>;

// ---------------------------------------------------------------------------
// Charter versions (WS-M.1.2a) — plain-language, sectioned, hash-committed.
// ---------------------------------------------------------------------------

/** The required charter sections (WS-M.1.2a + the §16.5 additions: the safety
 *  override acknowledgment and the appeals path to the platform legal floor). */
export const CHARTER_SECTIONS = [
  'purpose',
  'decision_making',
  'fund_management',
  'member_rights',
  'dispute_resolution',
  'amendment_process',
  'safety_override_acknowledgment',
  'appeals_path',
] as const;
export type CharterSection = (typeof CHARTER_SECTIONS)[number];

const charterSectionTextSchema = z.string().trim().min(20).max(10_000);

export const charterSectionsSchema = z
  .object({
    purpose: charterSectionTextSchema,
    decision_making: charterSectionTextSchema,
    fund_management: charterSectionTextSchema,
    member_rights: charterSectionTextSchema,
    dispute_resolution: charterSectionTextSchema,
    amendment_process: charterSectionTextSchema,
    safety_override_acknowledgment: charterSectionTextSchema,
    appeals_path: charterSectionTextSchema,
  })
  .strict();
export type CharterSections = z.infer<typeof charterSectionsSchema>;

export const charterCreateRequestSchema = z.object({ sections: charterSectionsSchema }).strict();
export type CharterCreateRequest = z.infer<typeof charterCreateRequestSchema>;

export const charterVersionSchema = z
  .object({
    charter_version_id: uuidSchema,
    room_id: uuidSchema,
    version: z.number().int().min(1),
    sections: charterSectionsSchema,
    /** SHA-256 of the canonical sections (integrity commitment, WS-M.1.2a). */
    content_hash: hash32Schema,
    created_by_user_id: uuidSchema.nullable(),
    created_at: isoTimestampSchema,
  })
  .strict();
export type CharterVersion = z.infer<typeof charterVersionSchema>;

export const charterHistoryResponseSchema = z
  .object({ versions: z.array(charterVersionSchema).max(100) })
  .strict();

// ---------------------------------------------------------------------------
// Law-pack registration + validation (WS-M.1.3a-d).
// ---------------------------------------------------------------------------

export const lawPackProblemSchema = z
  .object({ path: z.string().min(1).max(200), problem: z.string().min(1).max(500) })
  .strict();
export type LawPackProblemWire = z.infer<typeof lawPackProblemSchema>;

export const lawPackRegisterRequestSchema = z
  .object({
    /** The bundle document (validated server-side via @licio/governance). */
    document: z.record(z.string(), z.unknown()),
    /** The fixture corpus proving the pack's behavior (WS-M.1.3c). */
    fixtures: z.record(z.string(), z.unknown()).nullable(),
  })
  .strict();
export type LawPackRegisterRequest = z.infer<typeof lawPackRegisterRequestSchema>;

export const lawPackRegisterResponseSchema = z
  .object({
    law_pack_id: uuidSchema,
    version: z.string().min(1).max(64),
    /** Server-computed SHA-256 over the canonical bundle (WS-M.1.3a). */
    hash_commitment: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type LawPackRegisterResponse = z.infer<typeof lawPackRegisterResponseSchema>;

export const lawPackValidationResponseSchema = z
  .object({
    structural_problems: z.array(lawPackProblemSchema).max(256),
    real_asset_problems: z.array(lawPackProblemSchema).max(256),
    fixture_failures: z
      .array(
        z
          .object({
            label: z.string().min(1).max(200),
            expected: z.string().min(1).max(200),
            actual: z.string().min(1).max(500),
          })
          .strict(),
      )
      .max(512),
    coverage_problems: z.array(lawPackProblemSchema).max(256),
  })
  .strict();
export type LawPackValidationResponse = z.infer<typeof lawPackValidationResponseSchema>;

export const lawPackVersionSummarySchema = z
  .object({
    law_pack_id: uuidSchema,
    version: z.string().min(1).max(64),
    hash_commitment: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
    supersedes_law_pack_id: uuidSchema.nullable(),
    audit_state: z.enum(['draft', 'reviewed', 'audited']),
    published: z.boolean(),
    created_at: isoTimestampSchema,
  })
  .strict();
export type LawPackVersionSummary = z.infer<typeof lawPackVersionSummarySchema>;

export const lawPackHistoryResponseSchema = z
  .object({ versions: z.array(lawPackVersionSummarySchema).max(200) })
  .strict();

// ---------------------------------------------------------------------------
// Room treasury (WS-M.2.1a) + deposits (WS-M.2.2a-c).
// ---------------------------------------------------------------------------

export const depositLimitsSchema = z
  .object({
    /** Max per user per rolling period (minor units). */
    per_user_per_period: positiveMinorUnitAmountSchema,
    /** Max total deposits per room per rolling period. */
    per_room_per_period: positiveMinorUnitAmountSchema,
    /** Max single deposit. */
    per_deposit_max: positiveMinorUnitAmountSchema,
    period_seconds: z.number().int().min(3_600).max(31_536_000),
  })
  .strict();
export type DepositLimits = z.infer<typeof depositLimitsSchema>;

/** A room number: below 2^63, because the account above it is its treasury. */
const ledgerRoomSchema = uint64StringSchema.refine((room) => BigInt(room) < LEDGER_TREASURY_BASE, {
  message: 'exceeds the ledger room ceiling (2^63-1)',
});

export const treasuryCreateRequestSchema = z
  .object({
    deployment_id: uuidSchema,
    /** The room's number on the ledger.  The caller must be that ledger
     *  room's steward, and no two rooms share one (WS-M.2.1b). */
    ledger_room: ledgerRoomSchema,
    accepted_assets: z.array(z.string().min(1).max(32)).min(1).max(16),
    deposit_limits: depositLimitsSchema,
  })
  .strict();
export type TreasuryCreateRequest = z.infer<typeof treasuryCreateRequestSchema>;

export const treasuryBalanceSchema = z
  .object({ asset: z.string().min(1).max(32), amount: minorUnitAmountSchema })
  .strict();

export const roomTreasurySchema = z
  .object({
    treasury_id: uuidSchema,
    room_id: uuidSchema,
    deployment_id: uuidSchema,
    /** The ledger account that holds the room's money. */
    treasury_account: uint64StringSchema,
    accepted_assets: z.array(z.string().min(1).max(32)).max(16),
    /** Balances from the LAST RECONCILED snapshot — never live (WS-M.2.2c). */
    balances: z.array(treasuryBalanceSchema).max(16),
    balances_reconciled_at: isoTimestampSchema.nullable(),
    deposit_limits: depositLimitsSchema,
    freeze_state: z.enum(['active', 'frozen']),
    freeze_reason: z.string().max(500).nullable(),
    pause_flags: pauseFlagsSchema,
    reconciliation_state: z.enum(TREASURY_RECONCILIATION_STATES),
    created_at: isoTimestampSchema,
  })
  .strict();
export type RoomTreasuryWire = z.infer<typeof roomTreasurySchema>;

export const treasuryDashboardResponseSchema = z
  .object({ treasury: roomTreasurySchema.nullable() })
  .strict();

/** Production deposit intent creation (rides the WS-L preflight + submit). */
export const treasuryDepositRequestSchema = z
  .object({
    asset: z.string().min(1).max(32),
    amount: positiveMinorUnitAmountSchema,
    idempotency_key: uuidSchema,
  })
  .strict();
export type TreasuryDepositRequest = z.infer<typeof treasuryDepositRequestSchema>;

// ---------------------------------------------------------------------------
// Payment intents (WS-M.3.1a-d).
// ---------------------------------------------------------------------------

export const paymentIntentSchema = z
  .object({
    payment_intent_id: uuidSchema,
    /** Null once the owner exercised right-to-erasure — the record is never
     *  re-attributed to whoever happens to read it. */
    user_id: uuidSchema.nullable(),
    room_id: uuidSchema,
    target_type: paymentTargetTypeSchema,
    /** The treasury, or the bounty proposal. */
    target_id: uuidSchema,
    asset: z.string().min(1).max(32),
    amount: positiveMinorUnitAmountSchema,
    jurisdiction_state: z.enum(['allowed', 'restricted', 'blocked']),
    compliance_state: paymentComplianceStateSchema,
    execution_state: paymentIntentStateSchema,
    /** Retries consumed against the bounded retry budget (WS-M.3.1b).  Also
     *  derives the WS-L action idempotency key for the CURRENT attempt: the
     *  intent id when 0, `<intentId>:r<retryCount>` after a retry — a fresh
     *  attempt must never dedup onto a prior attempt's terminal action. */
    retry_count: z.number().int().min(0),
    /** The WS-L action record once submitted (null pre-submission). */
    action_record_id: uuidSchema.nullable(),
    receipt_id: uuidSchema.nullable(),
    expires_at: isoTimestampSchema,
    created_at: isoTimestampSchema,
    updated_at: isoTimestampSchema,
  })
  .strict();
export type PaymentIntentWire = z.infer<typeof paymentIntentSchema>;

export const paymentIntentCreateRequestSchema = z
  .object({
    target_type: paymentTargetTypeSchema,
    target_id: uuidSchema,
    asset: z.string().min(1).max(32),
    amount: positiveMinorUnitAmountSchema,
    /** Client idempotency key, scoped (user, room) with a TTL (WS-M.3.1c). */
    idempotency_key: uuidSchema,
  })
  .strict();
export type PaymentIntentCreateRequest = z.infer<typeof paymentIntentCreateRequestSchema>;

/**
 * The single-intent response ENVELOPE.
 *
 * Exported because the web client validates this exact shape at its TanStack
 * Query boundary; spelling it inline there left the wire contract in two
 * places, so a change to the envelope would update the server while the client
 * went on validating the old shape — and a zod boundary that describes an
 * obsolete contract fails closed on correct data.
 */
export const paymentIntentResponseSchema = z.object({ intent: paymentIntentSchema }).strict();

// ---------------------------------------------------------------------------
// Production proposals (WS-M.4, GL.7).  Licio holds the text, the disclosures
// and the challenges; the vote itself is on the Knomosis ledger, and what is
// here of it is what the ledger said when it was asked.
// ---------------------------------------------------------------------------

export const productionProposalCreateSchema = z
  .object({
    proposal_type: z.string().min(1).max(64),
    title: z.string().trim().min(1).max(200),
    plain_language_summary: z.string().trim().min(1).max(2_000),
    /** Spend fields (null for non-spend proposals). */
    category: z.string().min(1).max(64).nullable(),
    requested_amount: positiveMinorUnitAmountSchema.nullable(),
    asset: z.string().min(1).max(32).nullable(),
    /** The wallet that is paid; it needs an account on the ledger. */
    recipient_ref: hexAddressSchema.nullable(),
    /** COI disclosures — required (non-empty) for every spend proposal. */
    conflict_disclosures: z.string().trim().max(2_000).nullable(),
    risk_assessment: z.string().trim().min(1).max(2_000),
    requested_action: z.record(z.string(), z.unknown()),
    expected_deliverable: z.string().trim().min(1).max(1_000),
    idempotency_key: uuidSchema,
  })
  .strict();
export type ProductionProposalCreate = z.infer<typeof productionProposalCreateSchema>;

/**
 * Where a production proposal stands.  `deliberating`: not open for voting yet.
 * `ready`: a registered voter may open the vote on the ledger.  `unavailable`:
 * the ledger could not be asked.  The rest are the ledger's own states
 * (`ledgerVoteStanding`).
 */
export const PRODUCTION_PROPOSAL_STATES = [
  'deliberating',
  'ready',
  'unavailable',
  'voting',
  'rejected',
  'waiting',
  'enactable',
  'lapsed',
  'enacted',
  'cancelled',
] as const;
export type ProductionProposalState = (typeof PRODUCTION_PROPOSAL_STATES)[number];

const ledgerCountSchema = z.string().regex(/^\d{1,20}$/);

/** The vote as the ledger holds it.  Its times are the ledger's turns turned
 *  into clock time, so they are close and not exact. */
export const ledgerVoteWireSchema = z
  .object({
    approve: ledgerCountSchema,
    reject: ledgerCountSchema,
    abstain: ledgerCountSchema,
    /** The voters registered when the vote was opened. */
    electorate: ledgerCountSchema,
    quorum_bps: ledgerCountSchema,
    threshold_bps: ledgerCountSchema,
    min_approvals: ledgerCountSchema,
    /** Whether it would pass with these counts. */
    passing: z.boolean(),
    /** Whether some of this is only minutes old, so that L1 can still take it
     *  out of the ledger. */
    confirming: z.boolean(),
    voting_ends_at: isoTimestampSchema,
    enactable_from: isoTimestampSchema,
    enactable_until: isoTimestampSchema,
  })
  .strict();
export type LedgerVoteWire = z.infer<typeof ledgerVoteWireSchema>;

/** The governance TAB bundle, production-aware (PR #144 review): real-asset
 *  rooms carry their active PRODUCTION proposals in a separate list — the sim
 *  projection's `SIM-*` asset contract cannot hold a USDC spend row, and
 *  mixing shapes in one array would force every client into shape-sniffing.
 *  Exactly one of the two lists is non-empty per mode. */
export const productionProposalSchema = z
  .object({
    proposal_id: uuidSchema,
    room_id: uuidSchema,
    proposer_user_id: uuidSchema.nullable(),
    proposal_type: z.string().min(1).max(64),
    title: z.string().min(1).max(200),
    plain_language_summary: z.string().min(1).max(2_000),
    category: z.string().min(1).max(64).nullable(),
    requested_amount: minorUnitAmountSchema.nullable(),
    asset: z.string().min(1).max(32).nullable(),
    recipient_ref: hexAddressSchema.nullable(),
    conflict_disclosures: z.string().max(2_000).nullable(),
    risk_assessment: z.string().min(1).max(2_000),
    requested_action: z.record(z.string(), z.unknown()),
    expected_deliverable: z.string().min(1).max(1_000),
    /** The law-pack version PINNED at publication (WS-M.1.3d). */
    law_pack_version_id: uuidSchema.nullable(),
    /** Whether the money is held until the work is delivered. */
    held: z.boolean(),
    /** Opened on the ledger by someone who did not go through Licio, so none of
     *  Licio's checks were made and no text came with it. */
    opened_elsewhere: z.boolean(),
    state: z.enum(PRODUCTION_PROPOSAL_STATES),
    vote: ledgerVoteWireSchema.nullable(),
    challenge_state: z.enum(PROPOSAL_CHALLENGE_STATES),
    deliberation_ends_at: isoTimestampSchema.nullable(),
    /** Whether the reader is the proposer or is paid by it, and so is offered
     *  no ballot. */
    viewer_conflicted: z.boolean(),
    created_at: isoTimestampSchema,
    enacted_at: isoTimestampSchema.nullable(),
  })
  .strict();
export type ProductionProposal = z.infer<typeof productionProposalSchema>;

export const productionProposalResponseSchema = z
  .object({ proposal: productionProposalSchema })
  .strict();
/** The mode-aware governance tab bundle (PR #144 review): extends the WS-L.4
 *  tab with the room's PRODUCTION proposals.  Exactly one of
 *  `active_proposals` (sim) / `active_production_proposals` is non-empty. */
export const governanceTabWithProductionSchema = governanceTabResponseSchema.extend({
  active_production_proposals: z.array(productionProposalSchema).max(50),
});
export type GovernanceTabWithProduction = z.infer<typeof governanceTabWithProductionSchema>;

/** What opening a proposal takes out of the reader's action budget in this room,
 *  shown before they do it (§17.7).  A budget is capacity, never status. */
export const proposalBudgetSchema = z
  .object({ cost: z.number().int().min(1), available_units: z.number().int().min(0) })
  .strict();
export type ProposalBudget = z.infer<typeof proposalBudgetSchema>;

export const productionProposalListResponseSchema = z
  .object({
    proposals: z.array(productionProposalSchema).max(100),
    /** Null when opening a proposal is free here. */
    proposal_budget: proposalBudgetSchema.nullable(),
  })
  .strict();

/**
 * What a member asks Licio to write for their wallet to sign: opening the room
 * on the ledger, or a step in a proposal's life.  The server answers with the
 * WHOLE message, and checks the signed one against it again, so the choices here
 * are the only ones that are the member's.
 */
export const roomActionDraftRequestSchema = z
  .object({
    /** The steps of a deal have a route of their own: its sides need not be
     *  members. */
    action_type: roomActionTypeSchema.exclude(dealStepSchema.options),
    deployment_id: uuidSchema,
    /** The wallet that will sign. */
    actor: hexAddressSchema,
    /** Every action except `room_open` is about a proposal. */
    proposal_id: uuidSchema.nullable(),
    /** The ballot, for `proposal_vote`. */
    choice: z.enum(LEDGER_VOTE_CHOICES).nullable(),
    /** For `room_open`: where the room's money goes if the ledger stops. */
    exit_address: hexAddressSchema.nullable(),
  })
  .strict();
export type RoomActionDraftRequest = z.infer<typeof roomActionDraftRequestSchema>;

export const roomActionDraftResponseSchema = z
  .object({ message: z.record(z.string(), z.string()) })
  .strict();
export type RoomActionDraftResponse = z.infer<typeof roomActionDraftResponseSchema>;

/** A member's place on the ledger's public list of voters (GL.7). */
export const voterRegistrationSchema = z
  .object({
    /** `registering` and `leaving` until the ledger has the change. */
    state: z.enum(['none', 'registering', 'registered', 'leaving']),
    /** Why the law pack does not admit this member now, or null if it does. */
    ineligible_reason: z.string().min(1).max(500).nullable(),
  })
  .strict();
export type VoterRegistration = z.infer<typeof voterRegistrationSchema>;

export const voterRegistrationResponseSchema = z
  .object({ registration: voterRegistrationSchema })
  .strict();

export const voterRegisterRequestSchema = z
  .object({
    /** The wallet whose ledger account votes. */
    wallet_account_id: uuidSchema,
    actor: hexAddressSchema,
    /** The member was told that the list and every ballot are public for good. */
    accepts_public_record: z.literal(true),
  })
  .strict();
export type VoterRegisterRequest = z.infer<typeof voterRegisterRequestSchema>;

export const proposalChallengeRequestSchema = z
  .object({
    challenge_type: proposalChallengeTypeSchema,
    description: z.string().trim().min(20).max(4_000),
    /** Opaque evidence references (URLs / contribution ids) — never raw files. */
    evidence_refs: z.array(z.string().min(1).max(500)).max(16),
  })
  .strict();
export type ProposalChallengeRequest = z.infer<typeof proposalChallengeRequestSchema>;

export const proposalChallengeSchema = z
  .object({
    challenge_id: uuidSchema,
    proposal_id: uuidSchema,
    challenger_user_id: uuidSchema.nullable(),
    challenge_type: proposalChallengeTypeSchema,
    description: z.string().min(1).max(4_000),
    evidence_refs: z.array(z.string().min(1).max(500)).max(16),
    state: proposalChallengeStateSchema,
    resolution_note: z.string().max(2_000).nullable(),
    created_at: isoTimestampSchema,
    resolved_at: isoTimestampSchema.nullable(),
  })
  .strict();
export type ProposalChallengeWire = z.infer<typeof proposalChallengeSchema>;

export const challengeResolveRequestSchema = z
  .object({
    resolution: z.enum(['upheld', 'dismissed', 'escalated']),
    resolution_note: z.string().trim().min(1).max(2_000),
  })
  .strict();
export type ChallengeResolveRequest = z.infer<typeof challengeResolveRequestSchema>;

// ---------------------------------------------------------------------------
// Freeze / pause (WS-M.2.4a/b) + readiness attestations (WS-M.1.2d/e).
// ---------------------------------------------------------------------------

export const treasuryFreezeRequestSchema = z
  .object({
    action: z.enum(['freeze', 'unfreeze']),
    scope: z.enum(['treasury', 'room']),
    source: z.enum(TREASURY_FREEZE_SOURCES),
    /** Capped at the READ schemas' 500 (profile/dashboard `freeze_reason`) —
     *  a longer stored reason would fail every subsequent response parse. */
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type TreasuryFreezeRequest = z.infer<typeof treasuryFreezeRequestSchema>;

export const treasuryPauseRequestSchema = z
  .object({
    /** Partial: only the named scopes change (WS-M.2.4b granular pause). */
    deposits: z.boolean().optional(),
    proposals: z.boolean().optional(),
    executions: z.boolean().optional(),
    reason: z.string().trim().min(1).max(1_000),
  })
  .strict();
export type TreasuryPauseRequest = z.infer<typeof treasuryPauseRequestSchema>;

/** Attestable readiness items: the steward's safety-override acknowledgment
 *  (WS-M.1.2d) and the platform-recorded external audit (WS-M.1.2e). */
export const readinessAttestationRequestSchema = z
  .object({
    item: z.enum(['safety_override_acknowledged', 'external_audit_passed']),
    note: z.string().trim().min(1).max(2_000),
  })
  .strict();
export type ReadinessAttestationRequest = z.infer<typeof readinessAttestationRequestSchema>;

// ---------------------------------------------------------------------------
// Reconciliation snapshots (WS-M.5.2a) + accounting export (WS-M.5.2b).
// ---------------------------------------------------------------------------

export const treasuryReconciliationSnapshotSchema = z
  .object({
    snapshot_id: uuidSchema,
    treasury_id: uuidSchema,
    asset: z.string().min(1).max(32),
    product_ledger_balance: minorUnitAmountSchema,
    receipts_balance: minorUnitAmountSchema,
    onchain_observed_balance: minorUnitAmountSchema,
    /** Max pairwise absolute difference (minor units). */
    gap: minorUnitAmountSchema,
    /** Required (non-null) whenever the result is `explained`. */
    explanation: z.record(z.string(), z.unknown()).nullable(),
    result: z.enum(RECONCILIATION_SNAPSHOT_RESULTS),
    observed_at: isoTimestampSchema,
  })
  .strict();
export type TreasuryReconciliationSnapshot = z.infer<typeof treasuryReconciliationSnapshotSchema>;

export const accountingExportRowSchema = z
  .object({
    event_kind: z.enum(['deposit', 'disbursement', 'return', 'fee']),
    receipt_id: uuidSchema.nullable(),
    tx_hash: z.string().max(66).nullable(),
    asset: z.string().min(1).max(32),
    amount: minorUnitAmountSchema,
    /** USD equivalent AT EVENT TIME from the recorded quote (never live). */
    usd_equivalent_at_event: z.string().max(40).nullable(),
    category: z.string().min(1).max(64).nullable(),
    reconciliation_result: z.enum(RECONCILIATION_SNAPSHOT_RESULTS),
    occurred_at: isoTimestampSchema,
  })
  .strict();
export type AccountingExportRow = z.infer<typeof accountingExportRowSchema>;

export const accountingExportResponseSchema = z
  .object({
    treasury_id: uuidSchema,
    period_start: isoTimestampSchema,
    period_end: isoTimestampSchema,
    /** Versioned export schema (WS-M.5.2b — stable + documented). */
    export_schema_version: z.literal(1),
    rows: z.array(accountingExportRowSchema).max(10_000),
    /** Divergent/unreconciled events are flagged separately, never silent. */
    excluded_unreconciled: z.number().int().min(0),
  })
  .strict();
export type AccountingExportResponse = z.infer<typeof accountingExportResponseSchema>;

// ---------------------------------------------------------------------------
// Readiness attestation records (read side).
// ---------------------------------------------------------------------------

export const readinessAttestationSchema = z
  .object({
    room_id: uuidSchema,
    item: z.enum(READINESS_REQUIREMENTS),
    attested_by_user_id: uuidSchema.nullable(),
    note: z.string().max(2_000),
    created_at: isoTimestampSchema,
  })
  .strict();
export type ReadinessAttestation = z.infer<typeof readinessAttestationSchema>;
