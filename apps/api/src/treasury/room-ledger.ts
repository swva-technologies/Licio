// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A room on the ledger (GL.7): the messages its members sign, and those of the
// sides and jurors of its held grants, and what the actions change in Licio once
// the ledger has them.
//
// `draftRoomAction` writes the whole message for one action or says why it may
// not be taken now.  Preflight and submission call it again and accept only the
// message it would still write, but for the limits, which are the signer's.  So
// every check below holds when the action is sent.  What the ledger itself
// refuses is not repeated here, except where the member would otherwise sign for
// nothing.

import { createHash } from 'node:crypto';
import { PAYOUT_CATEGORY } from '@licio/governance';
import {
  isDealStep,
  type KnomosisReasonCode,
  LEDGER_TREASURY_BASE,
  type ProductionProposalState,
  type ProposalType,
  type RoomActionType,
} from '@licio/shared';
import { z } from 'zod';
import { gatewayProposalSchema } from '../knomosis/gateway-schemas.js';
import { type PinnedDeployment, pinnedDeployment } from '../knomosis/pin.js';
import type { RoomActionDraft, RoomLedgerPort } from '../knomosis/ports.js';
import { modePermits } from '../knomosis/preflight.js';
import { canonicalText, type LedgerEffect, plain } from '../knomosis/room-events.js';
import type { GovernanceProposalRecord } from '../knomosis/stores.js';
import { isUniqueViolation } from '../lib/pg-errors.js';
import { appendChainedAudit } from './audit-chain.js';
import { applyDealEvent, type DealDeps, draftDealStep, isDealEvent, notifySides } from './deals.js';
import { activeLawPack } from './law-packs.js';
import { adoptLedgerCharter, type LedgerCharter, ledgerCharterOf } from './ledger-charter.js';
import { ledgerAccountOf, ledgerEffectOf } from './ledger-effect.js';
import { payableAt, payoutObjection } from './payout-limits.js';
import { takenBy } from './payouts-made.js';
import {
  assertGovernanceWritable,
  type GovernanceOperation,
  type TreasuryGovernanceError,
} from './profile.js';
import { isConflicted, PENDING_STATES, proposalStanding } from './proposal-standing.js';
import {
  challengeStateOf,
  deterministicProposalId,
  newLedgerNumber,
  type ProposalDeps,
} from './proposals.js';
import type { RoomVoterStore, TreasuryRecord } from './stores.js';

export interface RoomLedgerDeps extends ProposalDeps, DealDeps {
  voters: RoomVoterStore;
}

type DraftInput = Parameters<RoomLedgerPort['draft']>[0];
type Fields = Record<string, string>;
type Refusal = Extract<RoomActionDraft, { ok: false }>;
type Built = Refusal | { ok: true; fields: Fields };

const refuse = (code: KnomosisReasonCode, message: string): Refusal => ({
  ok: false,
  code,
  message,
});

const LEDGER_AWAY = refuse('GATEWAY_UNAVAILABLE', 'The Knomosis ledger is not available.');

/** A treasury error as a reason code of the signing flow. */
function refusalOf(error: TreasuryGovernanceError): Refusal {
  if (error.status === 503) return refuse('GATEWAY_UNAVAILABLE', error.message);
  const codes: Partial<Record<string, KnomosisReasonCode>> = {
    governance_frozen: 'GOVERNANCE_FROZEN',
    treasury_frozen: 'GOVERNANCE_FROZEN',
    ledger_account_missing: 'LEDGER_ACCOUNT_MISSING',
    no_cap_configured: 'CAP_EXCEEDED',
    per_action_cap_exceeded: 'CAP_EXCEEDED',
    per_window_cap_exceeded: 'CAP_EXCEEDED',
    insufficient_funds: 'CAP_EXCEEDED',
  };
  return refuse(codes[error.code] ?? 'POLICY_CONFLICT', error.message);
}

/** The effect an opening or an enactment is about. */
const EFFECT_KIND: Readonly<Partial<Record<RoomActionType, LedgerEffect['kind']>>> = {
  payout_proposal: 'payout',
  grant_payout: 'payout',
  deal_proposal: 'deal',
  deal_opening: 'deal',
  charter_proposal: 'charter',
  charter_update: 'charter',
  officers_proposal: 'officers',
  steward_rotation: 'officers',
};
const OPENS: ReadonlySet<RoomActionType> = new Set([
  'payout_proposal',
  'deal_proposal',
  'charter_proposal',
  'officers_proposal',
]);

/** Why an action cannot be taken in a state that is not its own. */
const STATE_REASON: Readonly<Record<ProductionProposalState, string>> = {
  deliberating: 'The room is still discussing this proposal.',
  ready: 'The vote on this proposal has not been opened yet.',
  unavailable: 'The Knomosis ledger is not available.',
  voting: 'The vote on this proposal is running.',
  rejected: 'This proposal did not pass.',
  waiting: 'The time for challenges is still running.',
  enactable: 'This proposal has passed and can be enacted.',
  lapsed: 'This proposal was not enacted in time.',
  enacted: 'This proposal has been enacted.',
  cancelled: 'This proposal was cancelled.',
};
const wrongState = (state: ProductionProposalState): Refusal =>
  state === 'unavailable' ? LEDGER_AWAY : refuse('POLICY_CONFLICT', STATE_REASON[state]);

export async function draftRoomAction(
  deps: RoomLedgerDeps,
  input: DraftInput,
): Promise<RoomActionDraft> {
  const { roomId, userId, actionType } = input;
  if (!isDealStep(actionType)) {
    if (!(await deps.rooms.isMember(roomId, userId))) {
      return refuse('ROLE_INSUFFICIENT', 'This action requires room membership.');
    }
    const ineligible = await deps.governanceEligibility(userId);
    if (ineligible !== null) return refuse('ROLE_INSUFFICIENT', ineligible.message);
  }
  const deployment = pinnedDeployment(input.deploymentId);
  if (deployment?.status !== 'active') {
    return refuse('DEPLOYMENT_UNKNOWN', 'Unknown or inactive deployment.');
  }
  const mode = await deps.roomMode.currentMode(roomId);
  if (mode === null || !modePermits(mode, actionType, deployment.environment)) {
    return refuse('GOVERNANCE_MODE_INVALID', 'This room does not vote on this ledger.');
  }
  const signer = await ledgerAccountOf(deps.gateway(), input.actor);
  if (!signer.ok) return refusalOf(signer);
  const { actorId, nextNonce } = signer.account;
  const limits = await deps.gateway()?.getLimits();
  if (limits?.kind !== 'ok') return LEDGER_AWAY;
  const { maxCharge, lastTurn } = limits.value;
  let built: Built;
  if (isDealStep(actionType)) built = await draftDealStep(deps, actionType, input, actorId);
  else if (actionType === 'room_open') built = await openRoom(deps, input, deployment, actorId);
  else built = await onProposal(deps, input, actorId);
  if (!built.ok) return built;
  return {
    ok: true,
    message: {
      ...built.fields,
      roomId,
      actor: input.actor,
      signer: actorId,
      nonce: nextNonce,
      maxCharge,
      lastTurn,
      deploymentId: input.deploymentId,
    },
  };
}

const charterFields = (charter: LedgerCharter): Fields => {
  const { charterRule, payoutRule } = charter;
  return {
    charterHash: charter.charterHash,
    exitAddress: charter.exitAddress,
    charterQuorumBps: `${charterRule.quorumBps}`,
    charterThresholdBps: `${charterRule.thresholdBps}`,
    charterMinApprovals: `${charterRule.minApprovals}`,
    charterWindow: `${charterRule.window}`,
    charterDelay: `${charterRule.delay}`,
    charterGrace: `${charterRule.grace}`,
    payoutQuorumBps: `${payoutRule.quorumBps}`,
    payoutThresholdBps: `${payoutRule.thresholdBps}`,
    payoutMinApprovals: `${payoutRule.minApprovals}`,
    payoutWindow: `${payoutRule.window}`,
    payoutDelay: `${payoutRule.delay}`,
    payoutGrace: `${payoutRule.grace}`,
  };
};

/** The room's number on a ledger.  It follows from the room, so that opening it
 *  again after a lost answer finds the one that was opened. */
function ledgerRoomNumber(roomId: string, deploymentId: string, attempt: number): string {
  const digest = createHash('sha256').update(`${roomId}\n${deploymentId}\n${attempt}`).digest();
  return (digest.readBigUInt64BE() % LEDGER_TREASURY_BASE).toString();
}

/** Numbers tried before giving up; somebody would have to take each on purpose. */
const ROOM_ATTEMPTS = 8;

async function openRoom(
  deps: RoomLedgerDeps,
  input: DraftInput,
  deployment: PinnedDeployment,
  steward: string,
): Promise<Built> {
  const { roomId } = input;
  const frozen = await assertGovernanceWritable(deps, roomId, 'configuration');
  if (frozen !== null) return refusalOf(frozen);
  if (!(await deps.rooms.isSteward(roomId, input.userId))) {
    return refuse('ROLE_INSUFFICIENT', 'Only the room’s steward opens it on the ledger.');
  }
  if ((await deps.treasuries.getByRoom(roomId)) !== null) {
    return refuse('POLICY_CONFLICT', 'This room is already open on the ledger.');
  }
  if (input.exitAddress === null) {
    return refuse('PAYLOAD_MISMATCH', 'Name the address the money goes to if the ledger stops.');
  }
  const charter = await ledgerCharterOf(deps, roomId, input.exitAddress);
  if (charter === null) {
    return refuse('POLICY_CONFLICT', 'The room needs a charter and a law pack first.');
  }
  const registrar = await deps.registrar.account();
  const gateway = deps.gateway();
  if (registrar === null || gateway === null) return LEDGER_AWAY;
  for (let attempt = 0; attempt < ROOM_ATTEMPTS; attempt += 1) {
    const number = ledgerRoomNumber(roomId, deployment.deployment_id, attempt);
    const taken = await gateway.getRoom(number);
    if (taken.kind === 'unavailable') return LEDGER_AWAY;
    if (taken.kind === 'missing') {
      return {
        ok: true,
        fields: { ledgerRoom: number, registrar, steward, ...charterFields(charter) },
      };
    }
    const { value: room } = taken;
    if (room.steward === steward && room.registrar === registrar) {
      return refuse('POLICY_CONFLICT', `You have opened it already, as ledger room ${number}.`);
    }
  }
  return refuse('POLICY_CONFLICT', 'No free number was found for this room.');
}

async function onProposal(
  deps: RoomLedgerDeps,
  input: DraftInput,
  account: string,
): Promise<Built> {
  const { roomId, actionType } = input;
  const treasury = await deps.treasuries.getByRoom(roomId);
  if (treasury?.deploymentId !== input.deploymentId) {
    return refuse('GOVERNANCE_MODE_INVALID', 'The room is not open on this ledger.');
  }
  const proposal =
    input.proposalId === null ? null : await deps.proposals.getById(input.proposalId);
  if (proposal === null || proposal.roomId !== roomId || proposal.simulationMode) {
    return refuse('PAYLOAD_MISMATCH', 'There is no such proposal in this room.');
  }
  const effect = proposal.ledgerEffect ?? {};
  const kind = EFFECT_KIND[actionType];
  if (kind !== undefined && effect['kind'] !== kind) {
    return refuse('PAYLOAD_MISMATCH', 'This proposal does something else.');
  }
  const { state } = await proposalStanding(deps, proposal);
  const refusal = await proposalObjection(deps, input, { treasury, proposal, state, account });
  if (refusal !== null) return refusal;
  const fields: Fields = {
    proposalId: proposal.proposalId,
    ledgerProposal: proposal.ledgerNumber ?? '',
  };
  if (actionType === 'proposal_vote')
    return { ok: true, fields: { ...fields, choice: input.choice ?? '' } };
  if (kind !== undefined) Object.assign(fields, effectFields(proposal));
  return { ok: true, fields };
}

/** A proposal's effect, as the message's fields. */
function effectFields(proposal: GovernanceProposalRecord): Fields {
  const effect = effectSchema.parse(proposal.ledgerEffect);
  switch (effect.kind) {
    case 'charter':
      return charterFields(effect.charter);
    case 'officers':
      return { registrar: effect.registrar, steward: effect.steward };
    case 'payout':
      return paidFields(proposal, effect.recipient, effect.amount);
    case 'deal': {
      const { agreement, agent, pool, fallbackShare, contestBefore, minJurorPay, ...paid } =
        effect.terms;
      return {
        ...paidFields(proposal, paid.payee, paid.amount),
        agreement,
        agent,
        pool,
        fallbackShare: `${fallbackShare}`,
        contestBefore: `${contestBefore}`,
        minJurorPay: `${minJurorPay}`,
      };
    }
  }
}

const paidFields = (
  { asset, recipientRef }: GovernanceProposalRecord,
  account: string,
  amount: bigint,
): Fields => ({
  asset: asset ?? '',
  amount: `${amount}`,
  recipient: recipientRef ?? '',
  recipientAccount: account,
});

interface OnProposal {
  treasury: TreasuryRecord;
  proposal: GovernanceProposalRecord;
  state: ProductionProposalState;
  account: string;
}

async function proposalObjection(
  deps: RoomLedgerDeps,
  input: DraftInput,
  on: OnProposal,
): Promise<Refusal | null> {
  const { state, proposal, account } = on;
  const paused = async (operation: GovernanceOperation) => {
    const error = await assertGovernanceWritable(deps, input.roomId, operation);
    return error && refusalOf(error);
  };
  if (input.actionType === 'proposal_cancel') {
    // Not behind the freeze: it is what stops the money when something is wrong.
    if (!PENDING_STATES.has(state)) return wrongState(state);
    if (proposal.ledgerEffect?.['kind'] === 'officers') {
      return refuse('POLICY_CONFLICT', 'The steward cannot cancel a vote on the officers.');
    }
    const room = await deps.gateway()?.getRoom(on.treasury.ledgerRoom);
    if (room?.kind !== 'ok') return LEDGER_AWAY;
    return room.value.steward === account
      ? null
      : refuse('ROLE_INSUFFICIENT', 'Only the room’s steward on the ledger can cancel.');
  }
  if (OPENS.has(input.actionType)) {
    if (state !== 'ready') return wrongState(state);
    return (
      (await paused('proposals')) ??
      (await voterObjection(deps, input, account)) ??
      (await openingObjection(deps, on))
    );
  }
  if (input.actionType === 'proposal_vote') {
    if (state !== 'voting') return wrongState(state);
    if (input.choice === null) return refuse('PAYLOAD_MISMATCH', 'Choose how to vote.');
    const refusal = (await paused('voting')) ?? (await voterObjection(deps, input, account));
    if (refusal !== null) return refusal;
    return (await isConflicted(deps, proposal, input.userId))
      ? refuse('ROLE_INSUFFICIENT', 'You have a conflict of interest in this proposal.')
      : null;
  }
  if (state !== 'enactable') return wrongState(state);
  const challenges = await deps.challenges.listByProposal(proposal.proposalId);
  if (!['none', 'dismissed'].includes(challengeStateOf(challenges))) {
    return refuse('POLICY_CONFLICT', 'A challenge blocks this proposal.');
  }
  return paused('executions');
}

/** Only a registered voter opens a vote or votes, and with that wallet. */
async function voterObjection(
  deps: RoomLedgerDeps,
  input: DraftInput,
  account: string,
): Promise<Refusal | null> {
  const voter = await deps.voters.getByUser(input.roomId, input.userId);
  if (voter?.wanted && voter.member && voter.actorId === account) return null;
  return refuse('ROLE_INSUFFICIENT', 'Register this wallet as a voter of the room first.');
}

/** The checks of the proposal's creation that time can have changed. */
async function openingObjection(
  deps: RoomLedgerDeps,
  { treasury, proposal }: OnProposal,
): Promise<Refusal | null> {
  const now = await ledgerEffectOf(deps, treasury, proposal);
  if (!now.ok) return refusalOf(now);
  if (canonicalText(now.effect) !== canonicalText(proposal.ledgerEffect)) {
    return refuse('POLICY_CONFLICT', 'The room has changed since; propose it again.');
  }
  const category = PAYOUT_CATEGORY[proposal.proposalType];
  if (category === undefined) return null;
  const active = await activeLawPack(deps, proposal.roomId);
  if (active === null) return refuse('POLICY_CONFLICT', 'The room has no law pack.');
  const room = await deps.gateway()?.getRoom(treasury.ledgerRoom);
  if (room?.kind !== 'ok') return LEDGER_AWAY;
  const objection = await payoutObjection(deps, treasury, active.pack, {
    proposalId: proposal.proposalId,
    category,
    asset: proposal.asset ?? '',
    amount: proposal.requestedAmount ?? '',
    taken: takenBy(now.effect),
    payableAt: payableAt(room.value.charter.payoutRule, deps.now()),
  });
  return objection && refusalOf(objection);
}

// ---------------------------------------------------------------------------
// The ledger's log
// ---------------------------------------------------------------------------

const integer = z.string().regex(/^\d+$/);
const effectSchema = gatewayProposalSchema.shape.effect;
const roleSetSchema = z.object({ room: integer, actor: integer, member: z.boolean() });
const proposalEventSchema = z.object({
  room: integer,
  proposal: integer,
  effect: effectSchema,
});

export async function applyRoomEvent(
  deps: RoomLedgerDeps,
  deploymentId: string,
  event: Parameters<RoomLedgerPort['onEvent']>[1],
): Promise<void> {
  if (event.type === 'roleSet') {
    const { room, actor, member } = roleSetSchema.parse(event.payload);
    const treasury = await deps.treasuries.getByLedgerRoom(deploymentId, room);
    if (treasury === null) return;
    await deps.voters.setMember(treasury.roomId, actor, member, new Date(deps.now()).toISOString());
    return;
  }
  if (isDealEvent(event.type)) return applyDealEvent(deps, deploymentId, event);
  const enacted = event.type === 'proposalEnacted';
  if (!enacted && event.type !== 'proposalOpened') return;
  const { room, proposal: number, effect } = proposalEventSchema.parse(event.payload);
  const treasury = await deps.treasuries.getByLedgerRoom(deploymentId, room);
  if (treasury === null) return;
  const row = await rowOf(deps, treasury, number, effect);
  if (!enacted) return;
  if (effect.kind === 'charter') {
    // What is in force now, not what this event says: the log can be read again
    // after a later charter.
    const current = await deps.gateway()?.getRoom(room);
    if (current?.kind !== 'ok') throw new Error('the ledger room could not be read');
    await adoptLedgerCharter(deps, treasury.roomId, current.value.charter.charterHash);
  }
  await deps.transact(async ({ proposals, governanceAudit }) => {
    if (!(await proposals.markEnacted(row.proposalId, new Date(deps.now()).toISOString()))) return;
    await appendChainedAudit(
      { ...deps, governanceAudit },
      {
        roomId: treasury.roomId,
        actionType: 'proposal_executed',
        actorUserId: null,
        details: { proposal_id: row.proposalId, effect: effect.kind },
        proposalId: row.proposalId,
        treasuryId: treasury.treasuryId,
      },
    );
  });
  if (effect.kind === 'deal') await notifySides(deps, effect.terms);
}

/** Licio's row for a proposal of the ledger; one that somebody opened there
 *  without Licio gets a row that says so. */
async function rowOf(
  deps: RoomLedgerDeps,
  treasury: TreasuryRecord,
  number: string,
  effect: LedgerEffect,
): Promise<GovernanceProposalRecord> {
  const { roomId } = treasury;
  const known = await deps.proposals.getByLedgerNumber(roomId, number);
  if (known !== null) {
    if (canonicalText(known.ledgerEffect) === canonicalText(effect)) return known;
    // The number of a proposal that was not opened yet went to somebody else's.
    await deps.proposals.renumber(known.proposalId, number, newLedgerNumber());
  }
  const row = await outsideProposal(deps, treasury, number, effect);
  try {
    return await deps.proposals.insert(row);
  } catch (error) {
    const winner = isUniqueViolation(error) ? await deps.proposals.getById(row.proposalId) : null;
    if (winner === null) throw error;
    return winner;
  }
}

const OUTSIDE: Readonly<
  Record<LedgerEffect['kind'], { type: ProposalType; kind: string; title: string }>
> = {
  payout: { type: 'capped_grant', kind: 'grant', title: 'Payout opened on the ledger' },
  deal: { type: 'capped_grant', kind: 'grant', title: 'Held grant opened on the ledger' },
  charter: {
    type: 'charter_update',
    kind: 'charter_update',
    title: 'Charter change opened on the ledger',
  },
  officers: {
    type: 'steward_rotation',
    kind: 'steward_rotation',
    title: 'Change of officers opened on the ledger',
  },
};

async function outsideProposal(
  deps: RoomLedgerDeps,
  treasury: TreasuryRecord,
  number: string,
  effect: LedgerEffect,
): Promise<GovernanceProposalRecord> {
  const { type, kind, title } = OUTSIDE[effect.kind];
  let paid: Pick<GovernanceProposalRecord, 'requestedAmount' | 'asset' | 'recipientRef'> = {
    requestedAmount: null,
    asset: null,
    recipientRef: null,
  };
  if (effect.kind === 'payout' || effect.kind === 'deal') {
    const { resource, amount } = effect.kind === 'deal' ? effect.terms : effect;
    const payee = effect.kind === 'deal' ? effect.terms.payee : effect.recipient;
    const account = await deps.gateway()?.getAccount(payee);
    if (account === undefined || account.kind === 'unavailable') {
      throw new Error('the payee’s account could not be read');
    }
    const resources = pinnedDeployment(treasury.deploymentId)?.resources ?? {};
    const asset = Object.entries(resources).find(([, r]) => r === resource)?.[0];
    paid = {
      requestedAmount: `${amount}`,
      asset: asset ?? null,
      recipientRef: account.kind === 'ok' ? account.value.signerAddress : null,
    };
  }
  return {
    proposalId: deterministicProposalId(treasury.roomId, treasury.ledgerRoom, number),
    roomId: treasury.roomId,
    proposerUserId: null,
    proposalType: type,
    title,
    plainLanguageSummary:
      'Somebody opened this vote on the ledger without Licio, so there is no text for it here.',
    ...paid,
    conflictDisclosures: null,
    riskAssessment: 'None of Licio’s checks were made on it.',
    requestedAction: { kind },
    expectedDeliverable: 'Not stated.',
    preflightState: 'pending',
    votingState: 'deliberation',
    challengeState: 'none',
    executionState: 'not_executed',
    simulationMode: false,
    executableAfter: null,
    createdAt: new Date(deps.now()).toISOString(),
    executedAt: null,
    executionClaimedAt: null,
    lawPackVersionId: null,
    deliberationEndsAt: null,
    ledgerNumber: number,
    ledgerEffect: plain(effect),
  };
}
