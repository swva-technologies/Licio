// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M.4 / GL.7 — the proposals of a room with real money.  The vote is on the
// Knomosis ledger (`room-ledger.ts`); what Licio does itself is here:
//
//   create    — the checks a proposal passes before the room discusses it: who
//               may open its type, the law pack's allowlist, the WS-M.1.2d
//               prohibited targets, the spending caps and the balance, the
//               recipient's sanctions screen and the action budget.  What it
//               would do on the ledger is worked out now and stored with it.
//   challenge — WS-M.4.3a: typed challenges between the vote and the enactment.
//               Licio offers no enactment while one is unresolved, and an upheld
//               one asks the steward to cancel the proposal on the ledger.

import { createHash, randomBytes } from 'node:crypto';
import { LEDGER_TURN_SECONDS, type LedgerVoteRule, PAYOUT_CATEGORY } from '@licio/governance';
import {
  charterSectionsSchema,
  type GovernanceMode,
  type ProductionProposalCreate,
  type ProposalType,
  REAL_FUNDS_ENVIRONMENTS,
} from '@licio/shared';
import { pinnedDeployment } from '../knomosis/pin.js';
import type { CompliancePort } from '../knomosis/ports.js';
import type { RoomGovernancePort } from '../knomosis/preflight.js';
import type { RoomModePort } from '../knomosis/readiness.js';
import { plain } from '../knomosis/room-events.js';
import type { FinancialWalletStore, GovernanceProposalRecord } from '../knomosis/stores.js';
import { isUniqueViolation } from '../lib/pg-errors.js';
import { appendChainedAudit } from './audit-chain.js';
import {
  chargeRoomActionBudget,
  NO_BUDGET_RULES,
  PROPOSAL_SUBMISSION,
  refundActionBudget,
} from './budgets.js';
import { readabilityProblems } from './charter.js';
import { activeLawPack, lawPackRealAssetFailure } from './law-packs.js';
import { type LedgerEffectDeps, ledgerEffectOf } from './ledger-effect.js';
import { ledgerAway, type PayoutLimitDeps, payoutObjection } from './payout-limits.js';
import { assertGovernanceWritable, type TreasuryGovernanceError, tgErr } from './profile.js';
import { classifyProposalTarget } from './prohibited-targets.js';
import { ownsWallet, proposalStanding } from './proposal-standing.js';
import type { ActionBudgetStore, ChallengeRecord, ChallengeStore, TreasuryUnit } from './stores.js';

export interface ProposalDeps extends LedgerEffectDeps, PayoutLimitDeps {
  challenges: ChallengeStore;
  budgets: ActionBudgetStore;
  wallets: FinancialWalletStore;
  rooms: RoomGovernancePort;
  roomMode: RoomModePort;
  compliance: CompliancePort;
  masterSecret: string;
  /**
   * WS-K.2.2a §24.5 advisory pass over a newly published proposal.
   *
   * A PORT, not an import: WS-M must not depend on WS-K (the advisory is
   * decision-support for stewards, and the treasury domain has to stay
   * runnable — and testable — with no AI wired at all). Optional for the same
   * reason; absent means no advisory, never a failure.
   *
   * Advisory by construction: it returns nothing the proposal lifecycle reads.
   * The §24.5 capabilities are permitted only as advice a steward may edit or
   * ignore, so a port that could influence the outcome would be the prohibited
   * shape rather than the permitted one.
   */
  governanceAdvisor?: (input: {
    proposalRef: string;
    roomId: string;
    proposerRef: string;
    recipientRef: string | null;
    fields: Record<string, string>;
    text: string;
  }) => Promise<void>;
}

/** Real-asset modes, where a room votes on the ledger (the others use WS-L.4). */
export const PRODUCTION_MODES: ReadonlySet<GovernanceMode> = new Set([
  'testnet',
  'capped_production',
  'mature_production',
]);

/** Proposal types only the elected steward (or platform) may open. */
const STEWARD_ONLY_TYPES: ReadonlySet<ProposalType> = new Set([
  'law_pack_upgrade',
  'treasury_policy_update',
  'steward_rotation',
]);

/** Deterministic proposal id from the client idempotency scope, so a replayed
 *  create maps to the SAME row (the primary key is the idempotency record). */
export function deterministicProposalId(roomId: string, userId: string, key: string): string {
  const digest = createHash('sha256').update(`${roomId}\n${userId}\n${key}`, 'utf8').digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40; // version 4 shape
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // RFC 4122 variant
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A number for a proposal in its ledger room.  Drawn at random: the ledger
 *  gives a number to whoever uses it first. */
export const newLedgerNumber = (): string => (randomBytes(8).readBigUInt64BE() >> 1n).toString();

/** The earliest a payout could be paid whose vote opens at `opensAt` under this
 *  rule, which is the one the ledger holds for the room.  The ledger counts
 *  whole turns and the one the vote opens in as the first of them, however late
 *  in it that is, so up to a turn less may pass. */
export function payableAt({ window, delay }: LedgerVoteRule, opensAt: number): number {
  return opensAt + Number(window + delay - 1n) * LEDGER_TURN_SECONDS * 1000;
}

// ---------------------------------------------------------------------------
// Create + publish (WS-M.4.1a/b/c + 4.2a)
// ---------------------------------------------------------------------------

export async function createProductionProposal(
  deps: ProposalDeps,
  input: { roomId: string; userId: string; create: ProductionProposalCreate },
): Promise<TreasuryGovernanceError | { ok: true; proposal: GovernanceProposalRecord }> {
  // AUTHORIZATION first (checked on every request, retry or not) — and BEFORE the
  // mint-only gates, so a non-member never learns a room is frozen/paused.
  if (!(await deps.rooms.isMember(input.roomId, input.userId))) {
    return tgErr(403, 'not_member', 'Only room members can open proposals.');
  }
  const proposalType = input.create.proposal_type as ProposalType;
  if (STEWARD_ONLY_TYPES.has(proposalType)) {
    if (!(await deps.rooms.isSteward(input.roomId, input.userId))) {
      return tgErr(403, 'steward_required', 'This proposal type requires a room steward.');
    }
  }

  // REPLAY before the mint-only gates.  The deterministic id from (room, user,
  // key) IS the idempotency record, so a lost-response retry must return the
  // stored proposal even if a freeze/pause landed or the law-pack changed since —
  // those gates decide whether a NEW proposal may be minted, and this one already
  // exists.  (The sibling `createPaymentIntent` puts idempotency first, same reason.)
  const proposalId = deterministicProposalId(
    input.roomId,
    input.userId,
    input.create.idempotency_key,
  );
  const existing = await deps.proposals.getById(proposalId);
  if (existing !== null) return { ok: true, proposal: existing };

  // GATES — may a NEW proposal be minted?
  const guard = await assertGovernanceWritable(deps, input.roomId, 'proposals');
  if (guard !== null) return guard;
  const mode = await deps.roomMode.currentMode(input.roomId);
  if (mode === null) return tgErr(404, 'not_found', 'Resource not found');
  if (!PRODUCTION_MODES.has(mode)) {
    return tgErr(
      409,
      'mode_invalid',
      'Production proposals require a real-asset governance mode (simulated rooms practice via the simulation surface).',
    );
  }
  // Its effect is an action in the room's ledger room, so there has to be one.
  const treasury = await deps.treasuries.getByRoom(input.roomId);
  if (treasury === null) {
    return tgErr(409, 'no_treasury', 'The room is not open on the ledger yet.');
  }
  // The room's ACTIVE law-pack is pinned onto the proposal (WS-M.1.3d).
  const active = await activeLawPack(deps, input.roomId);
  if (active === null) {
    return tgErr(409, 'no_law_pack', 'The room has no adopted law-pack.');
  }
  if (!active.pack.allowedProposalTypes.includes(proposalType)) {
    return tgErr(409, 'type_not_allowed', `"${proposalType}" is not allowed by the law-pack.`);
  }

  // Draft completeness (WS-M.4.1b): spend fields all-or-none, category coherent.
  const category = PAYOUT_CATEGORY[proposalType] ?? null;
  const { requested_amount: amount, asset, recipient_ref: recipient } = input.create;
  if (category !== null) {
    if (amount === null || asset === null || recipient === null) {
      return tgErr(400, 'draft_incomplete', 'Spend proposals need amount, asset, and recipient.');
    }
    if (!input.create.conflict_disclosures) {
      return tgErr(
        400,
        'coi_required',
        'Spend proposals require a conflict-of-interest disclosure.',
      );
    }
    if (input.create.category !== null && input.create.category !== category) {
      return tgErr(400, 'category_mismatch', `"${proposalType}" spends from "${category}".`);
    }
  } else if (amount !== null || asset !== null || recipient !== null) {
    return tgErr(400, 'draft_invalid', 'This proposal type carries no spend fields.');
  }

  // Prohibited-target classifier (WS-M.1.2d, fail-closed).
  const target = classifyProposalTarget(proposalType, input.create.requested_action);
  if (!target.allowed) return tgErr(422, target.code, target.reason);

  // A law-pack upgrade must target a PUBLISHED pack in THIS room: a missing/
  // foreign/unpublished id would deliberate, pass, and only then have
  // nothing to put in force — a wasted governance cycle in a real-asset room.
  if (proposalType === 'law_pack_upgrade' || proposalType === 'treasury_policy_update') {
    const targetPackId = input.create.requested_action['law_pack_id'];
    const targetRecord =
      typeof targetPackId === 'string' ? await deps.lawPacks.get(targetPackId) : null;
    if (
      targetRecord === null ||
      targetRecord.roomId !== input.roomId ||
      targetRecord.published !== true
    ) {
      return tgErr(
        400,
        'law_pack_target_invalid',
        'The upgrade must target a published law-pack of this room.',
      );
    }
    // The FULL real-asset bar including the live fixture re-run (W11): a
    // fixture-less target would deliberate, pass, and die at adoption.
    const targetFailure = lawPackRealAssetFailure(targetRecord);
    if (targetFailure !== null) return targetFailure;
  }

  // A charter update carries its FULL proposed sections: validate them at
  // publication so a malformed draft can never consume a deliberation/voting
  // cycle only to fail when it is adopted.
  if (proposalType === 'charter_update') {
    const sections = charterSectionsSchema.safeParse(input.create.requested_action['sections']);
    if (!sections.success) {
      return tgErr(
        400,
        'charter_sections_invalid',
        'A charter update must carry the complete valid sections.',
      );
    }
    const readability = readabilityProblems(sections.data);
    if (readability.length > 0) {
      return tgErr(400, 'charter_sections_invalid', readability[0] ?? 'Sections are unreadable.');
    }
  }

  // The members confirm the steward they elected, and that is whoever proposes:
  // a wallet of anybody else would hand them the room's veto.
  if (proposalType === 'steward_rotation') {
    const steward = String(input.create.requested_action['steward']);
    if (!(await ownsWallet(deps, input.userId, steward))) {
      return tgErr(403, 'wallet_not_active', 'The new steward must be a linked wallet of yours.');
    }
  }

  const nowMs = deps.now();
  const deliberationEnds = nowMs + deps.wsmProposalConfig().wsmDeliberationSeconds * 1000;
  // Spend preflight (WS-M.4.1c): the caps, the balance and the recipient.
  if (category !== null && amount !== null && asset !== null && recipient !== null) {
    const room = await deps.gateway()?.getRoom(treasury.ledgerRoom);
    if (room?.kind !== 'ok') return ledgerAway();
    const objection = await payoutObjection(deps, treasury, active.pack, {
      proposalId,
      category,
      asset,
      amount,
      payableAt: payableAt(room.value.charter.payoutRule, deliberationEnds),
    });
    if (objection !== null) return objection;
    const screen = await deps.compliance.screenAddress({
      addressLower: recipient.toLowerCase(),
      deploymentId: treasury.deploymentId,
    });
    if (screen === 'blocked') {
      return tgErr(422, 'sanctions_blocked', 'This proposal cannot be completed.');
    }
    const environment = pinnedDeployment(treasury.deploymentId)?.environment;
    const realFunds = environment === undefined || REAL_FUNDS_ENVIRONMENTS.has(environment);
    if (screen === 'unavailable' && realFunds) {
      return tgErr(503, 'screening_unavailable', 'Recipient screening is unavailable.');
    }
  }
  const effect = await ledgerEffectOf(deps, treasury, {
    roomId: input.roomId,
    proposalType,
    requestedAmount: amount,
    asset,
    recipientRef: recipient,
    requestedAction: input.create.requested_action,
  });
  if (!effect.ok) return effect;

  // Action budget (§17.7): charge AFTER every rejection-only check above (a
  // rejected draft must not silently burn the member's allowance, W15) and
  // BEFORE the insert side effect; free when unconfigured.  The only failure
  // past this point is the duplicate-insert race, which refunds below.
  const budget = await chargeRoomActionBudget(deps, {
    roomId: input.roomId,
    userId: input.userId,
    actionType: PROPOSAL_SUBMISSION,
    rules: active.pack.actionBudgetRules ?? NO_BUDGET_RULES,
  });
  if ('code' in budget) return budget;

  const record: GovernanceProposalRecord = {
    proposalId,
    roomId: input.roomId,
    proposerUserId: input.userId,
    proposalType,
    title: input.create.title,
    plainLanguageSummary: input.create.plain_language_summary,
    requestedAmount: amount,
    asset,
    recipientRef: recipient,
    conflictDisclosures: input.create.conflict_disclosures,
    riskAssessment: input.create.risk_assessment,
    requestedAction: input.create.requested_action,
    expectedDeliverable: input.create.expected_deliverable,
    preflightState: 'passed',
    votingState: 'deliberation',
    challengeState: 'none',
    executionState: 'not_executed',
    simulationMode: false,
    executableAfter: null,
    createdAt: new Date(nowMs).toISOString(),
    executedAt: null,
    executionClaimedAt: null,
    lawPackVersionId: active.record.lawPackId,
    deliberationEndsAt: new Date(deliberationEnds).toISOString(),
    ledgerNumber: newLedgerNumber(),
    ledgerEffect: plain(effect.effect),
  };
  try {
    await deps.transact(async (unit) => {
      await unit.proposals.insert(record);
      await appendChainedAudit(
        { ...deps, governanceAudit: unit.governanceAudit },
        {
          roomId: input.roomId,
          actionType: 'proposal_published',
          actorUserId: input.userId,
          details: {
            proposal_id: proposalId,
            proposal_type: proposalType,
            law_pack_version_id: active.record.lawPackId,
            category,
          },
          proposalId,
        },
      );
    });
  } catch (error) {
    // Two concurrent creates with the same idempotency key both passed the
    // read above; the primary key (the deterministic id IS the idempotency
    // record) makes the loser land here — return the winner's row instead of
    // surfacing a 500.  (The SQLSTATE rides the Drizzle cause chain — see
    // `isUniqueViolation`.)
    if (isUniqueViolation(error)) {
      const winner = await deps.proposals.getById(proposalId);
      if (winner !== null) {
        // The loser charged the action budget above but published nothing —
        // credit the charge back so a retry storm cannot drain the allowance
        // for one accepted proposal.
        await refundActionBudget(deps, {
          roomId: input.roomId,
          userId: input.userId,
          units: budget.charged,
          rules: active.pack.actionBudgetRules ?? NO_BUDGET_RULES,
        });
        return { ok: true, proposal: winner };
      }
    }
    throw error;
  }
  // §24.5 advisory pass, AFTER the audit entry and outside the success value.
  // A failure here must never unpublish a proposal that is already recorded —
  // advice is not a precondition of governance — so it is reported through
  // `alert` and the proposal stands.
  if (deps.governanceAdvisor !== undefined) {
    try {
      await deps.governanceAdvisor({
        proposalRef: proposalId,
        roomId: input.roomId,
        proposerRef: input.userId,
        // THE CANONICAL FIELD.  The production contract carries the recipient
        // in top-level `recipient_ref`, and an ordinary spend draft need not
        // repeat it inside `requested_action` — so reading the action alone
        // passed null for most proposals and the proposer-as-recipient check
        // never fired on the ones it exists for.
        // The advisor compares it with the proposer, so the proposer's own
        // wallet is given as the proposer.
        recipientRef:
          recipient !== null && (await ownsWallet(deps, input.userId, recipient))
            ? input.userId
            : recipient,
        fields: proposalAdvisoryFields(input.create),
        text: `${input.create.title}\n${input.create.plain_language_summary}`,
      });
    } catch (error) {
      deps.alert?.('governance.advisory.failed', {
        proposal_id: proposalId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { ok: true, proposal: record };
}

/**
 * The §24.5 "missing budget fields, citations, or unclear recipients" input:
 * the proposal's own fields, flattened to strings.
 *
 * `detectMissingFields` asks about `budget` / `recipient` / `citations` by
 * those names, so the mapping from this domain's field names to those three is
 * made here rather than left for each caller to guess.
 */
function proposalAdvisoryFields(create: ProductionProposalCreate): Record<string, string> {
  const action = create.requested_action;
  const asText = (value: unknown): string =>
    typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  return {
    budget: create.requested_amount ?? '',
    // Same field, same reason: reading the action alone reported the recipient
    // MISSING on every draft that carries it only at the top level.
    recipient: asText(create.recipient_ref ?? action['recipient']),
    citations: Array.isArray(action['citations'])
      ? action['citations'].map(asText).join(', ')
      : asText(action['citations']),
  };
}

// ---------------------------------------------------------------------------
// Challenges (WS-M.4.3a)
// ---------------------------------------------------------------------------

/** What a proposal's challenges come to: one that is dismissed clears no other. */
export function challengeStateOf(
  challenges: readonly ChallengeRecord[],
): GovernanceProposalRecord['challengeState'] {
  if (challenges.length === 0) return 'none';
  return (
    (['upheld', 'escalated', 'open'] as const).find((state) =>
      challenges.some((c) => c.state === state),
    ) ?? 'dismissed'
  );
}

/** Record a change of the proposal's challenges and what they come to now.
 *  The audit entry comes first: two changes in one room wait for each other
 *  there, so the second one counts what the first one did. */
async function recordChallenge(
  deps: ProposalDeps,
  unit: TreasuryUnit,
  entry: Parameters<typeof appendChainedAudit>[1] & { proposalId: string },
): Promise<void> {
  await appendChainedAudit({ ...deps, governanceAudit: unit.governanceAudit }, entry);
  const challenges = await unit.challenges.listByProposal(entry.proposalId);
  await unit.proposals.setChallengeState(entry.proposalId, challengeStateOf(challenges));
}

export async function fileChallenge(
  deps: ProposalDeps,
  input: {
    roomId: string;
    proposalId: string;
    userId: string;
    challengeType: ChallengeRecord['challengeType'];
    description: string;
    evidenceRefs: string[];
  },
): Promise<TreasuryGovernanceError | { ok: true; challenge: ChallengeRecord }> {
  const proposal = await deps.proposals.getById(input.proposalId);
  if (proposal === null || proposal.roomId !== input.roomId || proposal.simulationMode) {
    return tgErr(404, 'not_found', 'Resource not found');
  }
  // A frozen room's governance is paused wholesale — filing mutates proposal
  // state and creates a new execution blocker mid-review (W11).  Platform
  // review acts through the freeze/challenge-resolution surfaces regardless.
  const writable = await assertGovernanceWritable(deps, input.roomId, 'voting');
  if (writable !== null) return writable;
  if (!(await deps.rooms.isMember(input.roomId, input.userId))) {
    return tgErr(403, 'not_member', 'Only room members can file challenges.');
  }
  const nowIso = new Date(deps.now()).toISOString();
  // The time between the vote and the enactment is the challenge window; one
  // that is late but not yet enacted can still be challenged.
  const { state } = await proposalStanding(deps, proposal);
  if (state === 'unavailable') return ledgerAway();
  if (state !== 'waiting' && state !== 'enactable') {
    return tgErr(409, 'challenge_window_closed', 'The challenge window is not open.');
  }
  // ONE open challenge per (proposal, challenger) — without the cap a single
  // member could stack unresolved challenges and hold execution hostage
  // (each needs an independent steward/platform disposition) (sweep).
  const siblings = await deps.challenges.listByProposal(input.proposalId);
  if (siblings.some((c) => c.challengerUserId === input.userId && c.state === 'open')) {
    return tgErr(
      409,
      'challenge_already_open',
      'You already have an open challenge on this proposal.',
    );
  }
  const challenge: ChallengeRecord = {
    challengeId: deps.uuid(),
    proposalId: input.proposalId,
    challengerUserId: input.userId,
    challengeType: input.challengeType,
    description: input.description,
    evidenceRefs: input.evidenceRefs,
    state: 'open',
    resolutionNote: null,
    resolvedByUserId: null,
    createdAt: nowIso,
    resolvedAt: null,
  };
  await deps.transact(async (unit) => {
    await unit.challenges.insert(challenge);
    await recordChallenge(deps, unit, {
      roomId: input.roomId,
      actionType: 'challenge_filed',
      actorUserId: input.userId,
      details: {
        proposal_id: input.proposalId,
        challenge_id: challenge.challengeId,
        challenge_type: input.challengeType,
      },
      proposalId: input.proposalId,
    });
  });
  return { ok: true, challenge };
}

/** NOTE (sweep): deliberately OUTSIDE the writability guard — resolution is
 *  the REVIEW machinery itself (stewards/platform must be able to dispose of
 *  challenges while the room is frozen for that very review). */
export async function resolveChallenge(
  deps: ProposalDeps,
  input: {
    roomId: string;
    challengeId: string;
    resolution: 'upheld' | 'dismissed' | 'escalated';
    resolutionNote: string;
    actorUserId: string;
    isPlatformStaff: boolean;
  },
): Promise<TreasuryGovernanceError | { ok: true; challenge: ChallengeRecord }> {
  const challenge = await deps.challenges.getById(input.challengeId);
  if (challenge === null) return tgErr(404, 'not_found', 'Resource not found');
  const proposal = await deps.proposals.getById(challenge.proposalId);
  if (proposal === null || proposal.roomId !== input.roomId) {
    return tgErr(404, 'not_found', 'Resource not found');
  }
  // Legal/capture challenges reach PLATFORM actors (WS-M.4.3a): only platform
  // staff can give them a final disposition; stewards may escalate.
  const platformClass =
    challenge.challengeType === 'legal' || challenge.challengeType === 'capture';
  if (input.resolution === 'escalated') {
    // Escalation BLOCKS execution, so it is a steward/platform act too — any
    // member reaching this state at will would be a free execution veto.
    if (!input.isPlatformStaff) {
      const isSteward = await deps.rooms.isSteward(input.roomId, input.actorUserId);
      if (!isSteward) return tgErr(403, 'steward_required', 'Only stewards escalate challenges.');
    }
  } else {
    if (platformClass && !input.isPlatformStaff) {
      return tgErr(403, 'platform_review_required', 'This challenge class needs platform review.');
    }
    if (!platformClass && !input.isPlatformStaff) {
      const isSteward = await deps.rooms.isSteward(input.roomId, input.actorUserId);
      if (!isSteward) return tgErr(403, 'steward_required', 'Only stewards resolve challenges.');
      // A steward may not judge a challenge against their OWN proposal (COI).
      if (proposal.proposerUserId === input.actorUserId) {
        return tgErr(403, 'independent_review_required', 'An independent reviewer must decide.');
      }
    }
  }
  // A DISPOSED challenge is immutable: replaying a resolve against a
  // dismissed/upheld record would rewrite history (e.g. dismissed → upheld
  // after the proposal already executed).  Only open/escalated may resolve,
  // and escalation itself applies only to an open challenge.
  const from = challenge.state;
  if (from !== 'open' && from !== 'escalated') {
    return tgErr(409, 'already_resolved', 'This challenge already has a final disposition.');
  }
  if (input.resolution === 'escalated' && from !== 'open') {
    return tgErr(409, 'invalid_transition', 'Only an open challenge can escalate.');
  }
  const resolved = await deps.transact(async (unit) => {
    const moved = await unit.challenges.transition(input.challengeId, from, input.resolution, {
      note: input.resolutionNote,
      resolvedByUserId: input.actorUserId,
      resolvedAt: new Date(deps.now()).toISOString(),
    });
    if (moved === null) return null;
    await recordChallenge(deps, unit, {
      roomId: input.roomId,
      actionType: 'challenge_resolved',
      actorUserId: input.actorUserId,
      details: {
        proposal_id: proposal.proposalId,
        challenge_id: input.challengeId,
        resolution: input.resolution,
      },
      proposalId: proposal.proposalId,
    });
    return moved;
  });
  if (resolved === null) {
    return tgErr(409, 'invalid_transition', 'The challenge cannot move to that state.');
  }
  return { ok: true, challenge: resolved };
}
