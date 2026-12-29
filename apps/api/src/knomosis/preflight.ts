// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.3.1a/b/c — the preflight validation pipeline.  Ordered, short-circuit:
// action_type → governance_mode → signature → role_permission → caps →
// sanctions → fraud_risk.  Every failure carries a typed reason code + the
// failing step; a pass mints a single-use, TTL'd preflight token that binds the
// EXACT typed-data hash the submission endpoint must present (anti-TOCTOU), and
// pairs the plain-language summary with the machine payload by hash (§23.5).
//
// The wallet signs the LEDGER's own action, so the signature step rebuilds that
// action from Licio's message and then asks the ledger what only it knows:
// which account the wallet is, and the one nonce that account may use next.
//
// Fail-closed everywhere: an action the ledger does not carry, an unknown
// deployment, a room with no treasury, an unreachable ledger, an unknown
// jurisdiction (in a real-funds environment), or unavailable screening (real
// funds) all REJECT.

import { createHash, randomBytes } from 'node:crypto';
import { decCompare, isValidDecimal, type TreasuryBounds } from '@licio/governance';
import {
  featureCellForAction,
  formatMinorUnits,
  type GovernanceMode,
  isDealStep,
  isFundTransfer,
  isKnomosisSignedActionType,
  isRoomActionType,
  KNOMOSIS_ASSET_DECIMALS,
  KNOMOSIS_SIGNED_ACTIONS,
  type KnomosisEnvironment,
  type KnomosisPreflightResponse,
  type KnomosisReasonCode,
  type KnomosisSignedActionType,
  type LedgerActionMessage,
  type LedgerUnsignedAction,
  ledgerTreasuryAccount,
  type PreflightStep,
  parseLedgerAction,
  REAL_FUNDS_ENVIRONMENTS,
  reviewSubjectForAction,
  screeningTargetsFor,
} from '@licio/shared';
import type { AuditStore } from '../identity/audit.js';
import type { EphemeralStore } from '../identity/ephemeral-store.js';
import { hashFinancialWalletAddress } from '../identity/siwe.js';
import type { KnomosisRuntimeConfig } from './config.js';
import type { KnomosisGateway } from './gateway.js';
import { movedAmount } from './moved-amount.js';
import { ledgerBinding, type PinnedDeployment, pinnedDeployment } from './pin.js';
import {
  type CompliancePort,
  type RoomLedgerPort,
  type RoomTreasuryPort,
  roomActionObjection,
  worstSanctionsVerdict,
} from './ports.js';
import { ledgerPayload, ledgerSignatureFailure } from './signatures.js';
import type { FinancialWalletStore } from './stores.js';
import { resolveWalletRiskState } from './wallet-risk-resolve.js';

/** Room facts the pipeline needs (wired to the forum service at boot). */
export interface RoomGovernancePort {
  roomGovernance(roomId: string): Promise<{ mode: GovernanceMode; name: string } | null>;
  isMember(roomId: string, userId: string): Promise<boolean>;
  isSteward(roomId: string, userId: string): Promise<boolean>;
  /** WS-Q §16.1 content bar: may this user VIEW the room's content?  Public
   *  rooms → everyone; private rooms → active members/stewards only.  Delegates
   *  to the forum's `roomContentVisibleToUser` so the governance read surfaces
   *  cannot drift from the single canonical visibility rule. */
  contentVisibleToUser(roomId: string, userId: string): Promise<boolean>;
}

/** WS-U law-pack seam: the room's treasury bounds (null ⇒ no caps configured). */
export interface LawPackPort {
  treasuryBounds(roomId: string): Promise<TreasuryBounds | null>;
}

export interface PreflightDeps {
  wallets: FinancialWalletStore;
  rooms: RoomGovernancePort;
  lawPacks: LawPackPort;
  roomTreasuries: RoomTreasuryPort;
  roomLedger: RoomLedgerPort;
  gateway: () => KnomosisGateway | null;
  compliance: CompliancePort;
  ephemeral: EphemeralStore;
  audit: AuditStore;
  masterSecret: string;
  config: () => KnomosisRuntimeConfig;
  now: () => number;
  log: (event: string, meta: Record<string, unknown>) => void;
  regionForUser: (userId: string) => Promise<string | null>;
}

export interface PreflightRequestInput {
  userId: string;
  actionType: string;
  /** The WS-M intent this action settles (see the wire schema); its review
   *  and this one are the same attempt. */
  paymentIntentId?: string | undefined;
  roomId: string;
  deploymentId: string;
  walletAccountId: string;
  typedDataMessage: Record<string, string>;
  signature: string;
}

const PREFLIGHT_TOKEN_PREFIX = 'knomosis:preflight:';

/**
 * What a pass token PROMISES about the submission it permits (WS-L.3.1c/3.2a).
 *
 * Every field here is minted by `buildPreflightBinding` and compared by
 * `preflightBindingMismatch`, which walks EVERY key — so a field added to this
 * type is bound and checked by construction.  It used to be two hand-written
 * lists (a literal at mint, an `if` chain at submit), and the moment a new input
 * arrived that decided a compliance verdict — the claimed `payment_intent_id` —
 * it was added to the flow and forgotten by both.  Submit could then swap or
 * drop the intent the preflight was cleared under, and re-run the fraud check
 * against a different review.
 */
export interface PreflightTokenBinding {
  userId: string;
  actionType: KnomosisSignedActionType;
  roomId: string;
  deploymentId: string;
  walletAccountId: string;
  typedDataHash: string;
  /** The intent this action settles; null ⇔ none claimed.  It decides the
   *  fraud review ref, so submit must name the SAME one. */
  paymentIntentId: string | null;
}

/** The ONE constructor: mint and normalization both go through it. */
export function buildPreflightBinding(input: {
  userId: string;
  actionType: KnomosisSignedActionType;
  roomId: string;
  deploymentId: string;
  walletAccountId: string;
  typedDataHash: string;
  paymentIntentId?: string | null | undefined;
}): PreflightTokenBinding {
  return {
    userId: input.userId,
    actionType: input.actionType,
    roomId: input.roomId,
    deploymentId: input.deploymentId,
    walletAccountId: input.walletAccountId,
    typedDataHash: input.typedDataHash,
    paymentIntentId: input.paymentIntentId ?? null,
  };
}

/**
 * Does this binding describe that submission?  TOTAL over the binding's keys —
 * there is no list to keep in step, so a field cannot be bound and left
 * unchecked.  Returns the human message for the first disagreement, or null.
 */
export function preflightBindingMismatch(
  bound: PreflightTokenBinding,
  actual: PreflightTokenBinding,
): string | null {
  for (const key of Object.keys(bound) as (keyof PreflightTokenBinding)[]) {
    if (bound[key] === actual[key]) continue;
    return key === 'typedDataHash'
      ? 'The submitted payload differs from the preflighted action.'
      : 'The submission does not match the preflighted action.';
  }
  return null;
}

/** Governance modes permitted to submit REAL signed actions, per deployment
 *  environment (simulated/ordinary rooms never reach the gateway). */
export const MODE_ENVIRONMENTS: Readonly<
  Partial<Record<GovernanceMode, readonly KnomosisEnvironment[]>>
> = {
  testnet: ['local', 'testnet'],
  capped_production: ['capped_production'],
  mature_production: ['mature_production'],
};

/** What a frozen room does not stop.  Cancelling is what stops a payout its members
 *  have passed.  A deal's money has left the room, and its times run on: a side or
 *  a juror kept from acting would lose by it. */
export const worksWhenFrozen = (actionType: KnomosisSignedActionType): boolean =>
  actionType === 'proposal_cancel' || isDealStep(actionType);

/** May a room in this mode send this action to that ledger? */
export const modePermits = (
  mode: GovernanceMode,
  actionType: KnomosisSignedActionType,
  environment: KnomosisEnvironment,
): boolean =>
  mode === 'frozen'
    ? worksWhenFrozen(actionType)
    : (MODE_ENVIRONMENTS[mode]?.includes(environment) ?? false);

/** The law-pack cap a payment comes under.  A payout's caps are checked when its
 *  vote is opened (`treasury/room-ledger.ts`). */
export const CAP_CATEGORY: Readonly<Partial<Record<KnomosisSignedActionType, string>>> = {
  bounty_contribution: 'bounty',
};

/** The one attempt a compliance review of this action is about: the proposal that
 *  a payout is, or the payment intent a deposit settles.  The steps of a held
 *  grant are payments of their own, and so is each juror's vote. */
export const reviewRefFor = (
  actionType: KnomosisSignedActionType,
  message: Readonly<Record<string, string>>,
  paymentIntentId: string | undefined,
): string | null => {
  if (!isRoomActionType(actionType)) return paymentIntentId ?? null;
  const proposalId = message['proposalId'] ?? null;
  if (proposalId === null || !isDealStep(actionType)) return proposalId;
  const vote = actionType === 'deal_ballot' ? [message['onAppeal'], message['seat']] : [];
  return [proposalId, actionType, ...vote].join('/');
};

/** Who acts where, for {@link roomActionObjection}. */
export const roomScope = (input: { roomId: string; userId: string; deploymentId: string }) => ({
  roomId: input.roomId,
  userId: input.userId,
  deploymentId: input.deploymentId,
});

function fail(
  step: PreflightStep,
  code: KnomosisReasonCode,
  message: string,
  input: PreflightRequestInput,
  nowIso: string,
): KnomosisPreflightResponse {
  return {
    result: 'fail',
    reason_code: code,
    human_message: message,
    failed_step: step,
    action_type: input.actionType,
    room_id: input.roomId,
    timestamp: nowIso,
  };
}

// Minor-unit precision per SUPPORTED asset now lives in `@licio/shared`
// (`KNOMOSIS_ASSET_DECIMALS`) so the client deposit entry and this server-side
// summary can never scale the same asset differently.  An asset NOT listed
// there has no validated precision, so its amount is shown as RAW minor units
// rather than mis-scaled at a guessed 6 decimals (WS-L.3.1a).
export { KNOMOSIS_ASSET_DECIMALS } from '@licio/shared';

/** Deterministic plain-language summary the §23.5 hash pairing covers. */
export function buildHumanSummary(
  actionType: KnomosisSignedActionType,
  roomName: string,
  message: Record<string, string>,
): string {
  const { actionName } = KNOMOSIS_SIGNED_ACTIONS[actionType];
  const amount = message['amount'];
  const asset = message['asset'];
  const decimals = asset !== undefined ? KNOMOSIS_ASSET_DECIMALS[asset] : undefined;
  const amountPart =
    amount !== undefined && asset !== undefined
      ? decimals !== undefined
        ? ` of ${formatMinorUnits(amount, decimals)} ${asset}`
        : ` of ${amount} ${asset} (minor units)`
      : '';
  return `${actionName}${amountPart} in room "${roomName}" (account ${message['signer'] ?? '?'}, nonce ${message['nonce'] ?? '?'})`;
}

/** sha-256 pairing of the human summary to the machine payload (§23.5). */
export function pairSummaryToPayload(summary: string, typedDataHash: string): string {
  return `0x${createHash('sha256').update(`${typedDataHash}\n${summary}`, 'utf8').digest('hex')}`;
}

/**
 * Rebuild the ledger action a message stands for, in this room's treasury.
 * Null when the room has no treasury on the deployment, or the message is
 * malformed or names another treasury.  Opening a room comes before its
 * treasury, so there the room is the one the message names.
 */
export async function buildLedgerPayload(
  deps: { roomTreasuries: RoomTreasuryPort },
  deployment: PinnedDeployment,
  roomId: string,
  actionType: KnomosisSignedActionType,
  message: Record<string, string>,
): Promise<{ ledger: LedgerActionMessage; typedDataHash: `0x${string}` } | null> {
  if (message['roomId'] !== roomId || message['deploymentId'] !== deployment.deployment_id) {
    return null;
  }
  try {
    let account: string;
    if (actionType === 'room_open') {
      account = ledgerTreasuryAccount(message['ledgerRoom'] ?? '');
    } else {
      const treasury = await deps.roomTreasuries.treasuryFor(roomId, deployment.deployment_id);
      if (treasury === null) return null;
      if ((message['treasuryId'] ?? treasury.treasuryId) !== treasury.treasuryId) return null;
      account = treasury.account;
    }
    return ledgerPayload(actionType, message, ledgerBinding(deployment, account));
  } catch {
    return null;
  }
}

/** The ledger action that somebody who can see the room is about to sign there; null
 *  when there is none. */
export async function actionToCheck(
  deps: Pick<PreflightDeps, 'rooms' | 'roomTreasuries'>,
  input: Pick<
    PreflightRequestInput,
    'userId' | 'actionType' | 'roomId' | 'deploymentId' | 'typedDataMessage'
  >,
): Promise<LedgerUnsignedAction | null> {
  const { actionType, deploymentId, roomId, userId } = input;
  const deployment = pinnedDeployment(deploymentId);
  if (!isKnomosisSignedActionType(actionType) || deployment?.status !== 'active') return null;
  // The sides and the jurors of a deal need not be members.
  if (!isDealStep(actionType) && !(await deps.rooms.isMember(roomId, userId))) return null;
  const payload = await buildLedgerPayload(
    deps,
    deployment,
    roomId,
    actionType,
    input.typedDataMessage,
  );
  return payload === null ? null : parseLedgerAction(payload.ledger);
}

/** What the ledger says against a deposit: its signer must be the actor's account
 *  and its nonce that account's next.  Null when it says nothing. */
async function ledgerObjection(
  gateway: KnomosisGateway | null,
  message: Record<string, string>,
): Promise<{ code: KnomosisReasonCode; message: string } | null> {
  const unavailable = {
    code: 'GATEWAY_UNAVAILABLE' as const,
    message: 'The Knomosis ledger is not available.',
  };
  if (gateway === null) return unavailable;
  const account = await gateway.getAccountByAddress(message['actor'] ?? '');
  if (account.kind === 'unavailable') return unavailable;
  if (account.kind === 'missing') {
    return {
      code: 'LEDGER_ACCOUNT_MISSING',
      message: 'This wallet has no account on the ledger yet.',
    };
  }
  // An account can have replaced its key: the address then still finds it, but
  // no longer signs for it.
  const { actorId, signerAddress, nextNonce } = account.value;
  if (
    actorId !== message['signer'] ||
    signerAddress?.toLowerCase() !== message['actor']?.toLowerCase()
  ) {
    return {
      code: 'SIGNATURE_INVALID',
      message: 'The signing wallet does not sign for that ledger account.',
    };
  }
  if (nextNonce !== message['nonce']) {
    return {
      code: 'NONCE_REUSED',
      message: 'The account’s nonce has moved on; review and sign again.',
    };
  }
  return null;
}

/** Run the WS-L.3.1a/b pipeline; on pass mint the single-use token (3.1c). */
export async function runPreflight(
  deps: PreflightDeps,
  input: PreflightRequestInput,
): Promise<KnomosisPreflightResponse> {
  const nowMs = deps.now();
  const nowIso = new Date(nowMs).toISOString();
  const config = deps.config();

  const audited = async (
    response: KnomosisPreflightResponse,
  ): Promise<KnomosisPreflightResponse> => {
    await deps.audit.append({
      actorUserId: input.userId,
      eventType: 'knomosis_preflight',
      targetRef: input.roomId,
      context: {
        setting: input.actionType,
        new_value: response.result === 'pass' ? 'pass' : response.reason_code,
      },
    });
    return response;
  };

  // 1. action_type — one the ledger carries (fail-closed).
  const { actionType } = input;
  if (!isKnomosisSignedActionType(actionType)) {
    return audited(
      fail(
        'action_type',
        'ACTION_TYPE_UNKNOWN',
        'This action type is not supported.',
        input,
        nowIso,
      ),
    );
  }

  // 2. governance_mode — the room's mode must permit real signed actions and
  //    match the deployment's environment; frozen rejects everything.
  const room = await deps.rooms.roomGovernance(input.roomId);
  if (room === null) {
    return audited(
      fail('governance_mode', 'GOVERNANCE_MODE_INVALID', 'Unknown room.', input, nowIso),
    );
  }
  if (room.mode === 'frozen' && !worksWhenFrozen(actionType)) {
    return audited(
      fail(
        'governance_mode',
        'GOVERNANCE_FROZEN',
        'This room’s governance is frozen; no actions can be submitted.',
        input,
        nowIso,
      ),
    );
  }
  const deployment = pinnedDeployment(input.deploymentId);
  if (deployment?.status !== 'active') {
    return audited(
      fail(
        'governance_mode',
        'DEPLOYMENT_UNKNOWN',
        'Unknown or inactive deployment.',
        input,
        nowIso,
      ),
    );
  }
  if (!modePermits(room.mode, actionType, deployment.environment)) {
    return audited(
      fail(
        'governance_mode',
        'GOVERNANCE_MODE_INVALID',
        'This room’s governance mode does not permit real signed actions on this deployment.',
        input,
        nowIso,
      ),
    );
  }

  // 3. signature — wallet ownership, the ledger action the message stands for,
  //    its ECDSA signature, actor↔wallet binding, and the ledger account + nonce.
  const wallet = await deps.wallets.getById(input.walletAccountId);
  if (wallet === null || wallet.userId !== input.userId || wallet.unlinkState !== 'active') {
    return audited(
      fail('signature', 'WALLET_NOT_ACTIVE', 'The selected wallet is not active.', input, nowIso),
    );
  }
  // BIND the selected wallet to the deployment's chain (WS-L.3.1b).  Wallets are
  // chain-scoped (the SIWE link records `chainId`), and the deployment's bridge
  // serves one L1.
  if (wallet.chainId !== deployment.chain_id) {
    return audited(
      fail(
        'signature',
        'WALLET_CHAIN_MISMATCH',
        'The selected wallet is linked on a different chain than this deployment.',
        input,
        nowIso,
      ),
    );
  }
  // READ-THROUGH the WS-N risk seam BEFORE trusting the stored state.  ALWAYS for a
  // still-`pending` wallet (a newly-linked wallet is `pending` until its first
  // assessment; the only other refresh path — GET /wallets/:id/risk-state — is not
  // mounted by the wallet UI, so a wallet the engine would clear would otherwise be
  // PERMANENTLY unable to move funds).  ALSO for a FUND-TRANSFER action on a
  // non-pending wallet: a wallet stored `normal`/`elevated` may have since escalated
  // to `high` on a new signal, and NO scheduler or submit gate re-checks it, so an
  // unrefreshed transfer could forward against a stale clearance.  An `unavailable`
  // engine leaves the stored state in place (fail closed); a resolved assessment
  // persists the concrete state (WS-L.2.5c-1/3.1b).
  let riskState = wallet.riskState;
  if (riskState === 'pending' || isFundTransfer(actionType)) {
    // The shared read-through (thread-Y): escalations apply, but an absence-of-
    // signal `normal` never lifts a still-unscreened `pending` wallet — that is
    // recorded only by a link-time `clear` — and an `unavailable` engine leaves
    // the stored state in place.
    ({ state: riskState } = await resolveWalletRiskState(deps, {
      walletAccountId: wallet.walletAccountId,
      userId: input.userId,
      riskState,
    }));
  }
  if (riskState === 'high') {
    return audited(
      fail(
        'signature',
        'RISK_BLOCKED',
        'This wallet is currently restricted from financial actions.',
        input,
        nowIso,
      ),
    );
  }
  // A wallet that is STILL `pending` after the refresh (the engine could not clear
  // it) may not move funds: fund-transfer actions REJECT until an assessment
  // resolves the risk to a concrete state (non-fund governance signatures are
  // unaffected).
  if (riskState === 'pending' && isFundTransfer(actionType)) {
    return audited(
      fail(
        'signature',
        'RISK_BLOCKED',
        'This wallet must complete a risk assessment before it can move funds.',
        input,
        nowIso,
      ),
    );
  }
  const message = input.typedDataMessage;
  const payload = await buildLedgerPayload(deps, deployment, input.roomId, actionType, message);
  if (payload === null) {
    return audited(
      fail(
        'signature',
        'DOMAIN_MISMATCH',
        'The signed payload does not describe an action in this room’s treasury.',
        input,
        nowIso,
      ),
    );
  }
  const actorLower = (message['actor'] ?? '').toLowerCase();
  // The signer must BE the selected linked wallet (financial-domain HMAC match).
  if (hashFinancialWalletAddress(deps.masterSecret, actorLower) !== wallet.addressHashHex) {
    return audited(
      fail(
        'signature',
        'SIGNATURE_INVALID',
        'The signing wallet does not match the selected linked wallet.',
        input,
        nowIso,
      ),
    );
  }
  if ((await ledgerSignatureFailure(payload.typedDataHash, input.signature, actorLower)) !== null) {
    return audited(
      fail('signature', 'SIGNATURE_INVALID', 'The signature failed verification.', input, nowIso),
    );
  }

  // 4. role_permission — a member, and for the room's own actions whatever the
  //    room, the proposal and the member's place in it allow now.  The sides and
  //    the jurors of a deal need not be members: the ledger says who they are.
  if (!isDealStep(actionType) && !(await deps.rooms.isMember(input.roomId, input.userId))) {
    return audited(
      fail(
        'role_permission',
        'ROLE_INSUFFICIENT',
        'This action requires room membership.',
        input,
        nowIso,
      ),
    );
  }
  const objection = isRoomActionType(actionType)
    ? await roomActionObjection(deps.roomLedger, actionType, roomScope(input), message)
    : await ledgerObjection(deps.gateway(), message);
  if (objection !== null) {
    return audited(fail('role_permission', objection.code, objection.message, input, nowIso));
  }

  // 5. caps — law-pack per-action caps for spend actions (exact decimal math).
  const capCategory = CAP_CATEGORY[actionType];
  if (capCategory !== undefined) {
    const bounds = await deps.lawPacks.treasuryBounds(input.roomId);
    const amount = message['amount'];
    if (bounds === null) {
      return audited(
        fail('caps', 'CAP_EXCEEDED', 'No spend policy is configured for this room.', input, nowIso),
      );
    }
    const cap = bounds.caps.find((c) => c.category === capCategory);
    // A malformed amount (the wire schema permits any string) is rejected here
    // rather than thrown into a 500 by `decCompare` — it can never be under a cap.
    if (
      !cap ||
      amount === undefined ||
      !isValidDecimal(amount) ||
      decCompare(amount, cap.perActionMax) > 0
    ) {
      return audited(
        fail(
          'caps',
          'CAP_EXCEEDED',
          'The amount exceeds this room’s per-action cap.',
          input,
          nowIso,
        ),
      );
    }
  }

  // 6. sanctions + jurisdiction (WS-L.3.1b) — for fund transfers.  Real-funds
  //    environments fail closed on unavailable screening/unknown jurisdiction.
  const realFunds = REAL_FUNDS_ENVIRONMENTS.has(deployment.environment);
  if (isFundTransfer(actionType)) {
    // BOTH counterparties: the payer who authorizes the movement and the payee
    // who receives it.  Screening `recipient ?? actor` left a payout's actor
    // unscreened at every action — its only screen was at link, so an outage
    // there was permanent.
    const sanctions = await worstSanctionsVerdict(
      deps.compliance,
      screeningTargetsFor({ ...message, actor: actorLower }),
      input.deploymentId,
    );
    if (sanctions === 'blocked') {
      return audited(
        fail('sanctions', 'SANCTIONS_BLOCKED', 'This action cannot be completed.', input, nowIso),
      );
    }
    /* c8 ignore start -- real-funds path: unreachable until a
       capped_production/mature_production deployment is pinned (WS-L.1.1b-1,
       a launch-blocking gate).  The decision is exercised the moment such a
       deployment exists; on testnet/local it is deliberately dead. */
    if (sanctions === 'unavailable' && realFunds) {
      return audited(
        fail(
          'sanctions',
          'JURISDICTION_UNKNOWN',
          'Compliance screening is unavailable; real-fund actions are paused.',
          input,
          nowIso,
        ),
      );
    }
    /* c8 ignore stop */
  }

  // 6b. jurisdiction (WS-L.3.1b) — applies to EVERY real signed action, not just
  //     fund transfers: an unknown/blocked jurisdiction means "no crypto features"
  //     per the WS-N port contract, so a ballot must be gated on region eligibility
  //     too.
  const region = await deps.regionForUser(input.userId);
  const jurisdiction = await deps.compliance.jurisdiction({
    userId: input.userId,
    region,
    // The action's own policy cell: a region may permit payments and prohibit
    // governance (or the reverse), and the verdict must answer for the cell
    // this signature exercises — not for the region in aggregate.
    // The cell this action exercises ON THIS DEPLOYMENT.  Environment-aware:
    // a region that enables `testnet_transactions` and leaves the real-funds
    // cells disabled — the ordinary posture before production approval — would
    // otherwise be told `blocked` for a testnet action its own cell permits.
    featureCell: featureCellForAction(actionType, deployment.environment),
    // …and its asset, which `asset_flags` bars independently of the cell (a
    // region can allow payments and still prohibit one asset).  The
    // governance signatures move nothing, so they name no asset.
    asset: message['asset'] ?? null,
  });
  if (jurisdiction === 'blocked') {
    return audited(
      fail(
        'sanctions',
        'JURISDICTION_BLOCKED',
        'This feature is not available in your region.',
        input,
        nowIso,
      ),
    );
  }
  /* c8 ignore start -- real-funds path (see the sanctions block above): dead
     on testnet/local; live once a capped/mature deployment is pinned. */
  if (jurisdiction === 'unknown' && realFunds) {
    return audited(
      fail(
        'sanctions',
        'JURISDICTION_UNKNOWN',
        'Your region could not be verified; real-fund actions are unavailable.',
        input,
        nowIso,
      ),
    );
  }
  /* c8 ignore stop */

  // 7. fraud_risk (WS-L.3.1b) — velocity/pattern signals via the WS-N seam.
  const fraud = await deps.compliance.fraudRisk({
    userId: input.userId,
    actionType,
    amountMinorUnits: movedAmount(actionType, message),
    // ONLY an intent-backed transfer or a proposal names a review attempt (its
    // id — a genuine per-attempt id, single-use and reviewable).  A DIRECT transfer
    // passes NO ref: `fraudRisk` day-buckets a null-ref high-value case and
    // withholds the cleared-review exit (fail-closed), so a direct high-value
    // transfer stays held and can never be cleared-and-reused for an unlimited
    // stream of identical transfers.  A stable movement key would have let ONE
    // clearance cover every later identical transfer; the per-attempt hash would
    // have re-opened a case on each retry.  High-value transfers that need review
    // must go through a PAYMENT INTENT (whose id IS the durable per-attempt ref).
    reviewRef: reviewRefFor(actionType, message, input.paymentIntentId),
    // The same subject the WS-M intent leg derives, from the same cell: a
    // room-treasury payout is the ROOM's review, a pay-in is the payer's.
    // Classifying it differently here would split one transfer's review in two.
    reviewSubject: reviewSubjectForAction(actionType, {
      userId: input.userId,
      roomId: input.roomId,
    }),
  });
  if (fraud === 'blocked') {
    return audited(
      fail('fraud_risk', 'FRAUD_RISK', 'This action was flagged by risk checks.', input, nowIso),
    );
  }
  // `elevated` = manual review required (§17.10 high-value disbursements).  An
  // intent-backed transfer expresses that by HOLDING in the fraud queue, and a
  // reviewer clearing THAT intent's review lets the retry through.  A DIRECT
  // transfer has no clearable per-attempt review (its null ref is never cleared),
  // so it is refused with guidance to use a payment intent — never held on a
  // review it can never satisfy.
  if (fraud === 'elevated' && isFundTransfer(actionType)) {
    return audited(
      fail(
        'fraud_risk',
        'FRAUD_RISK',
        actionType === 'treasury_deposit' && input.paymentIntentId === undefined
          ? 'High-value transfers must go through a payment intent so the amount can be reviewed.'
          : 'This action is held for compliance review before it can proceed.',
        input,
        nowIso,
      ),
    );
  }
  /* c8 ignore start -- the fraud-unavailable arm is the real-funds path (dead
     until a capped/mature deployment is pinned; see the sanctions block). */
  if (fraud === 'unavailable' && realFunds) {
    return audited(
      fail('fraud_risk', 'FRAUD_RISK', 'This action was flagged by risk checks.', input, nowIso),
    );
  }
  /* c8 ignore stop */

  // PASS — mint the single-use token binding the exact typed-data hash.
  const token = randomBytes(24).toString('hex');
  const binding = buildPreflightBinding({
    userId: input.userId,
    actionType,
    roomId: input.roomId,
    deploymentId: input.deploymentId,
    walletAccountId: input.walletAccountId,
    typedDataHash: payload.typedDataHash,
    // The intent this preflight was cleared UNDER — the fraud check above used
    // it as the review ref, so the token may not permit a submit that names a
    // different one (or none).
    paymentIntentId: input.paymentIntentId,
  });
  await deps.ephemeral.set(
    `${PREFLIGHT_TOKEN_PREFIX}${token}`,
    JSON.stringify(binding),
    config.preflightTokenTtlMs,
  );

  const summary = buildHumanSummary(actionType, room.name, message);
  // WS-L.2.6e — flag an at/above-threshold amount as requiring a FRESH step-up.
  // Exact-decimal comparison (amounts are up to 78-digit minor-unit strings, so a
  // JS numeric/lexicographic compare would be wrong); non-amount actions are never
  // high-value.  The submit endpoint enforces the fresh assertion server-side.
  const preflightAmount = movedAmount(actionType, message);
  const highValueStepUpRequired =
    preflightAmount !== null &&
    isValidDecimal(preflightAmount) &&
    decCompare(preflightAmount, config.highValueThresholdMinorUnits) >= 0;
  const response: KnomosisPreflightResponse = {
    result: 'pass',
    action_type: actionType,
    room_id: input.roomId,
    preflight_token: token,
    expires_at: new Date(nowMs + config.preflightTokenTtlMs).toISOString(),
    typed_data_hash: payload.typedDataHash,
    summary_payload_hash: pairSummaryToPayload(summary, payload.typedDataHash),
    human_summary: summary,
    high_value_step_up_required: highValueStepUpRequired,
    timestamp: nowIso,
  };
  return audited(response);
}

/** Consume (single-use) and parse a preflight token (WS-L.3.2a). */
export async function consumePreflightToken(
  ephemeral: EphemeralStore,
  token: string,
): Promise<PreflightTokenBinding | null> {
  const raw = await ephemeral.take(`${PREFLIGHT_TOKEN_PREFIX}${token}`);
  return parseBinding(raw);
}

/**
 * Read a preflight token WITHOUT consuming it (`get`, not `take`).
 *
 * The single-use consumption stays where it belongs — after the reservation, so
 * a token is never burned by a submission that left no record.  But that is
 * late: everything before it runs for a request that may be about to fail the
 * token gate, and some of it MUTATES compliance state.  This is the cheap
 * advisory check that stops those side effects; it is not the security
 * boundary, because a token can lapse or be used between the peek and the take
 * — `consumePreflightToken` remains the one that decides.
 */
export async function peekPreflightToken(
  ephemeral: EphemeralStore,
  token: string,
): Promise<PreflightTokenBinding | null> {
  const raw = await ephemeral.get(`${PREFLIGHT_TOKEN_PREFIX}${token}`);
  return parseBinding(raw);
}

function parseBinding(raw: string | null): PreflightTokenBinding | null {
  if (raw === null) return null;
  try {
    // Through the constructor, so a token minted before a field existed reads
    // back with that field's normalized default rather than `undefined`.
    return buildPreflightBinding(JSON.parse(raw) as PreflightTokenBinding);
  } catch {
    return null;
  }
}
