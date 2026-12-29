// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.3.2a/b/c — action submission, the §23.5 state machine, and replay.
// Submission requires a valid, unexpired, SINGLE-USE preflight token whose bound
// typed-data hash equals the recomputed hash of the submitted payload (no
// substitution), and an idempotency key (duplicates return the original result
// without re-processing).  What stops a replay is the signer's nonce: the ledger
// applies one action per nonce, and `knomosis_action_ledger_nonce_uq` holds one
// live action here per nonce.
//
// The gateway answers with the ledger's verdict: acceptance advances the record
// to `accepted`, with the entry the action has in the ledger's log.  Everybody
// sees it from then on, and L1 can still take it back for some minutes, so
// `finalized` comes from the final events (ingest.ts), which also decide an
// action whose verdict never arrived.  An OUTAGE leaves the record `submitted`
// for the scheduler, which forwards the same bytes again, and so does an entry
// that L1 took back: the nonce makes that safe however far an attempt got.

import { decCompare } from '@licio/governance';
import type {
  KnomosisReasonCode,
  KnomosisSignedActionType,
  LedgerUnsignedAction,
  SubmissionState,
} from '@licio/shared';
import {
  featureCellForAction,
  isDealStep,
  isFundTransfer,
  isKnomosisSignedActionType,
  isRoomActionType,
  parseLedgerAction,
  REAL_FUNDS_ENVIRONMENTS,
  reviewSubjectForAction,
  screeningTargetsFor,
} from '@licio/shared';
import type { AuditStore } from '../identity/audit.js';
import type { EphemeralStore } from '../identity/ephemeral-store.js';
import type { KnomosisRuntimeConfig } from './config.js';
import type { KnomosisGateway } from './gateway.js';
import { movedAmount } from './moved-amount.js';
import { pinnedDeployment } from './pin.js';
import {
  type CompliancePort,
  type RoomLedgerPort,
  type RoomTreasuryPort,
  roomActionObjection,
  worstSanctionsVerdict,
} from './ports.js';
import {
  buildHumanSummary,
  buildLedgerPayload,
  buildPreflightBinding,
  CAP_CATEGORY,
  consumePreflightToken,
  type LawPackPort,
  modePermits,
  type PreflightTokenBinding,
  peekPreflightToken,
  preflightBindingMismatch,
  type RoomGovernancePort,
  reviewRefFor,
  roomScope,
  worksWhenFrozen,
} from './preflight.js';
import { ledgerSignatureBytes, ledgerSignatureFailure } from './signatures.js';
import type {
  FinancialWalletStore,
  KnomosisActionRecordEntity,
  KnomosisActionStore,
  WalletActorMappingStore,
} from './stores.js';
import { resolveWalletRiskState } from './wallet-risk-resolve.js';

// ---------------------------------------------------------------------------
// The §23.5 state machine (WS-L.3.2b).  Invalid transitions are rejected and
// logged; `finalized` and `failed` are terminal.
// ---------------------------------------------------------------------------

export const VALID_SUBMISSION_TRANSITIONS: Readonly<
  Record<SubmissionState, readonly SubmissionState[]>
> = {
  // The pre-submit reservation: it advances to `submitted` once every submit
  // gate passes, or `failed` when a gate rejects / the reservation is swept
  // (WS-L.3.2a).  It is NEVER forwarded and NEVER reconciled.
  reserving: ['submitted', 'failed'],
  // An event can be the first news of an action: the log is read by its own
  // loop, and a lost verdict leaves the record `submitted`.
  submitted: ['accepted', 'finalized', 'failed'],
  // Back to `submitted` when L1 took its entry out of the log.
  accepted: ['submitted', 'finalized', 'failed'],
  finalized: [],
  failed: [],
};

export function canTransitionSubmissionState(from: SubmissionState, to: SubmissionState): boolean {
  return VALID_SUBMISSION_TRANSITIONS[from].includes(to);
}

export interface SubmissionDeps {
  actions: KnomosisActionStore;
  /** Wallet store — RE-CHECKED at submit (ownership/active/risk) because the
   *  preflight gates can go stale in the minutes before submit (WS-L.3.2a). */
  wallets: FinancialWalletStore;
  /** Room governance port — the MUTABLE governance_mode + role_permission gates
   *  are RE-RUN at submit (a room can freeze / a role be revoked during the token
   *  TTL) so a high-impact action never forwards on stale authorization. */
  rooms: RoomGovernancePort;
  /** Where the room's money is: half of what the signature covers. */
  roomTreasuries: RoomTreasuryPort;
  /** The room's own actions: re-run at submit, like every gate that can change
   *  while the preflight token lives. */
  roomLedger: RoomLedgerPort;
  /** Compliance seam — the §23.5 step-7/7b/8 sanctions/jurisdiction/fraud gates
   *  are RE-RUN at submit (a recipient can be sanctioned, a region blocked, or a
   *  fraud signal flip during the token TTL) so a stale token never forwards on a
   *  compliance decision that has since changed (WS-L.3.2a). */
  compliance: CompliancePort;
  /** §19.1-safe region resolver for the jurisdiction re-check (self-declared
   *  account locale region — never an address). */
  regionForUser: (userId: string) => Promise<string | null>;
  /** WS-U law-pack seam — the MUTABLE per-action treasury cap is RE-RUN at submit
   *  (a room can lower/remove the grant/bounty cap during the token TTL) so a
   *  preflighted spend cannot forward over the new cap (WS-L.3.2a re-runs step 5). */
  lawPacks: LawPackPort;
  /** Which ledger account each wallet signs for — recorded once a submission
   *  has proven it, and read by the standing views (WS-L.3.6a). */
  actorMappings: WalletActorMappingStore;
  gateway: () => KnomosisGateway | null;
  ephemeral: EphemeralStore;
  audit: AuditStore;
  config: () => KnomosisRuntimeConfig;
  now: () => number;
  uuid: () => string;
  log: (event: string, meta: Record<string, unknown>) => void;
}

export interface SubmitActionInput {
  userId: string;
  preflightToken: string;
  idempotencyKey: string;
  actionType: string;
  /** The WS-M intent this action settles — the same attempt the preflight
   *  named, so the re-check lands on the same review. */
  paymentIntentId?: string | undefined;
  roomId: string;
  deploymentId: string;
  walletAccountId: string;
  typedDataMessage: Record<string, string>;
  signature: string;
}

export type SubmitActionOutcome =
  | {
      ok: true;
      actionRecordId: string;
      submissionState: SubmissionState;
      reasonCode: KnomosisReasonCode | null;
      humanMessage: string | null;
      /** True when this answered an earlier submission; the body was not looked at. */
      replayed: boolean;
    }
  | { ok: false; status: 400 | 401 | 409 | 503; code: KnomosisReasonCode; message: string };

/** WS-L.3.2a — submit a preflighted, signed action to the gateway. */
/**
 * Does the token permit THIS submission?  Delegates to the shared total
 * comparison — the token's promise is defined in one place, so a field added to
 * the binding is checked here without touching this file.
 */
function bindingMismatch(
  binding: PreflightTokenBinding,
  input: SubmitActionInput,
  typedDataHash: string,
): string | null {
  return preflightBindingMismatch(
    binding,
    buildPreflightBinding({
      userId: input.userId,
      actionType: input.actionType as KnomosisSignedActionType,
      roomId: input.roomId,
      deploymentId: input.deploymentId,
      walletAccountId: input.walletAccountId,
      typedDataHash,
      paymentIntentId: input.paymentIntentId,
    }),
  );
}

/** The replay answer for an action that already exists. */
function replayOf(record: KnomosisActionRecordEntity): SubmitActionOutcome {
  return {
    ok: true,
    actionRecordId: record.actionRecordId,
    submissionState: record.submissionState,
    reasonCode: null,
    humanMessage: null,
    replayed: true,
  };
}

/**
 * Replay an existing action — UNLESS it is still `reserving`.  A `reserving` row
 * never forwarded: it is inserted before the post-reservation gates and only
 * advances to `submitted` once they all pass, and the retry sweep is
 * submitted-only, so it will never reach the gateway (a crashed prior attempt),
 * or it is a concurrent in-flight attempt that has not advanced yet.  Presenting
 * it as an ok replay lets the deposit flow bind a never-forwarded reservation to
 * the intent (`attachIntentSubmission` rejects only failed ones), settling it
 * against a transfer that never happened and stranding it on the stale-reservation
 * sweep.  Return a RETRYABLE error instead: a fresh attempt (or the sweep
 * reclaiming this row to `failed`) makes progress, and attach also refuses a
 * `reserving` action (defense in depth).
 */
function replayOrRetry(record: KnomosisActionRecordEntity): SubmitActionOutcome {
  if (record.submissionState === 'reserving') {
    return {
      ok: false,
      status: 503,
      code: 'GATEWAY_UNAVAILABLE',
      message: 'A previous submission is still in progress; please retry.',
    };
  }
  return replayOf(record);
}

/**
 * Has this submission ALREADY been made?  Both scopes the reservation's uniques
 * enforce, asked in one place so they cannot drift apart:
 *
 *   • `(actor, idempotency_key)` — the caller's own earlier attempt;
 *   • the payment intent — an earlier attempt of the caller's under another key.
 *
 * The intent lookup trusts `input.paymentIntentId` because the ROUTE authorizes
 * the claim before calling us (owner, room, asset, amount, target) — the same
 * trust this function's caller already places in it when it writes the column
 * and names the fraud review ref.  Nothing here is authorization.
 */
async function alreadySubmitted(
  deps: SubmissionDeps,
  input: SubmitActionInput,
): Promise<KnomosisActionRecordEntity | null> {
  const own = await deps.actions.getByIdempotencyKey(input.userId, input.idempotencyKey);
  if (own !== null) return own;
  if (input.paymentIntentId === undefined) return null;
  return await deps.actions.getByPaymentIntentId(input.paymentIntentId);
}

export async function submitAction(
  deps: SubmissionDeps,
  input: SubmitActionInput,
): Promise<SubmitActionOutcome> {
  const nowIso = new Date(deps.now()).toISOString();

  // An ALREADY-MADE submission replays here, BEFORE any gate below.  Those
  // gates decide whether a NEW action may be minted, and this one exists: its
  // signature may have expired since, its wallet gone inactive, its cap been
  // lowered, its compliance verdict flipped — and every one of those would
  // reject the recovery of an action that is already on chain, leaving the
  // caller no way to learn the id their intent must attach to.  It used to be
  // caught only by the insert conflict, which is past all of them.
  const existing = await alreadySubmitted(deps, input);
  if (existing !== null) return replayOrRetry(existing);

  // The gateway must be configured BEFORE any state is consumed (fail closed,
  // nothing burned on an unconfigured deployment).
  const gateway = deps.gateway();
  if (gateway === null) {
    return {
      ok: false,
      status: 503,
      code: 'GATEWAY_UNAVAILABLE',
      message: 'The Knomosis gateway is not available.',
    };
  }

  // Validate the deployment + compute the typed-data hash — PURE reads, nothing
  // consumed yet.  Mirror preflight's ACTIVE-status gate (WS-L.3.1b): reject a
  // deployment that has been frozen/retired (e.g. removed from the pin file) since
  // the still-alive preflight token was minted, not just a missing one — otherwise
  // submit could forward an action on a deployment an operator has taken out of
  // service (WS-L.3.2a).
  const deployment = pinnedDeployment(input.deploymentId);
  if (deployment?.status !== 'active') {
    return {
      ok: false,
      status: 409,
      code: 'DEPLOYMENT_UNKNOWN',
      message: 'Unknown or inactive deployment.',
    };
  }
  const { actionType, typedDataMessage: message } = input;
  const payload = isKnomosisSignedActionType(actionType)
    ? await buildLedgerPayload(deps, deployment, input.roomId, actionType, message)
    : null;
  if (!isKnomosisSignedActionType(actionType) || payload === null) {
    return {
      ok: false,
      status: 400,
      code: 'PAYLOAD_MISMATCH',
      message: 'The submitted payload is malformed.',
    };
  }
  const { ledger, typedDataHash } = payload;

  // ---- PRE-RESERVATION GATES (pure, idempotent reads) -----------------------
  // Everything that does NOT consume a single-use token is validated BEFORE the
  // reservation insert, so (a) a rejected request NEVER persists a row — in
  // particular a row whose `actorWalletAccountId` FK points at a wallet the
  // submitter does not own (which would otherwise block the victim's financial
  // purge, WS-L.3.2a), and (b) a concurrent duplicate re-runs the same
  // deterministic checks harmlessly.  Only the single-use preflight token is
  // consumed AFTER the reservation (see below).

  // RE-CHECK the WALLET at submit BEFORE reserving: preflight's ownership/active/
  // risk gates can go stale, and — critically — the reserved row's FK must never
  // point at a wallet the submitter does not own.  A wallet that is missing, owned
  // by another account, or no longer active fails HERE, before any row exists
  // (WS-L.3.2a mirrors the WS-L.3.1b gates).
  const wallet = await deps.wallets.getById(input.walletAccountId);
  if (wallet === null || wallet.userId !== input.userId || wallet.unlinkState !== 'active') {
    return {
      ok: false,
      status: 409,
      code: 'WALLET_NOT_ACTIVE',
      message: 'The selected wallet is not active.',
    };
  }
  // RE-ASSESS the WS-N risk seam for a FUND-TRANSFER at submit: the stored risk can
  // go stale during the preflight-token TTL, and a wallet that escalated to `high`
  // on a new signal after preflight must not forward.  An `unavailable` engine leaves
  // the stored state (fail closed); non-fund governance signatures trust the
  // preflight-refreshed state (WS-L.3.2a / 2.5c-1).
  let riskState = wallet.riskState;
  if (isFundTransfer(actionType)) {
    // The shared read-through (thread-Y): escalations apply, but an absence-of-
    // signal `normal` never lifts a still-unscreened `pending` wallet, and an
    // `unavailable` engine leaves the stored state in place.
    ({ state: riskState } = await resolveWalletRiskState(deps, {
      walletAccountId: wallet.walletAccountId,
      userId: input.userId,
      riskState,
    }));
  }
  if (riskState === 'high' || (riskState === 'pending' && isFundTransfer(actionType))) {
    return {
      ok: false,
      status: 409,
      code: 'RISK_BLOCKED',
      message: 'This wallet is currently restricted from this financial action.',
    };
  }
  // BIND the wallet to the deployment's chain (mirrors the WS-L.3.1b preflight gate).
  if (wallet.chainId !== deployment.chain_id) {
    return {
      ok: false,
      status: 409,
      code: 'WALLET_CHAIN_MISMATCH',
      message: 'The selected wallet is linked on a different chain than this deployment.',
    };
  }

  // RE-RUN the MUTABLE governance gates (room mode + role) BEFORE reserving: a
  // room can be FROZEN or a mode changed, and a membership or an officer's seat
  // lost, during the token TTL — a high-impact action must not reserve/forward on
  // the stale preflight authorization (WS-L.3.2a re-runs
  // WS-L.3.1a steps 2 + 4).
  const room = await deps.rooms.roomGovernance(input.roomId);
  if (room === null || (room.mode === 'frozen' && !worksWhenFrozen(actionType))) {
    return {
      ok: false,
      status: 409,
      code: 'GOVERNANCE_FROZEN',
      message: 'This room’s governance is frozen or unavailable.',
    };
  }
  if (!modePermits(room.mode, actionType, deployment.environment)) {
    return {
      ok: false,
      status: 409,
      code: 'GOVERNANCE_MODE_INVALID',
      message: 'This room’s governance mode no longer permits real actions on this deployment.',
    };
  }
  if (!isDealStep(actionType) && !(await deps.rooms.isMember(input.roomId, input.userId))) {
    return {
      ok: false,
      status: 409,
      code: 'ROLE_INSUFFICIENT',
      message: 'This action requires room membership.',
    };
  }
  const objection = isRoomActionType(actionType)
    ? await roomActionObjection(deps.roomLedger, actionType, roomScope(input), message)
    : null;
  if (objection !== null) return { ok: false, status: 409, ...objection };

  // RE-RUN the §23.5 step-5 LAW-PACK CAP gate at submit for spend actions: a room
  // can LOWER or REMOVE the bounty per-action cap during the preflight-token
  // TTL, so a previously-preflighted `bounty_contribution` must not
  // forward over the NEW cap (WS-L.3.2a re-runs WS-L.3.1a step 5).
  const capCategory = CAP_CATEGORY[actionType];
  if (capCategory !== undefined) {
    const bounds = await deps.lawPacks.treasuryBounds(input.roomId);
    const amount = message['amount'];
    const cap = bounds?.caps.find((c) => c.category === capCategory);
    if (
      bounds === null ||
      cap === undefined ||
      amount === undefined ||
      decCompare(amount, cap.perActionMax) > 0
    ) {
      return {
        ok: false,
        status: 409,
        code: 'CAP_EXCEEDED',
        message: 'The amount exceeds this room’s per-action cap.',
      };
    }
  }

  // The compliance re-checks below MUTATE state: `screenAddress` opens a
  // sanctions case, `fraudRisk` reserves a velocity check and opens a
  // high-value review.  The token proving this submission was preflighted is
  // not consumed until after the reservation (a single-use consumable must not
  // burn on a submission that leaves no record), which is far too late to stand
  // between a bogus token and those side effects: an authorized member could
  // sign an arbitrary payload, submit it with a junk token, and pollute the
  // review queue and burn velocity budget on a request that was always going to
  // fail the gate.
  //
  // So the token is PEEKED here — a read, nothing consumed — and a token that
  // cannot permit this submission SKIPS the re-checks.  It does not reject
  // here: the flow must still reach the token gate below, which fails the
  // RESERVED record so the failure is audited and a retry replays it rather
  // than re-processing.  Skipping is safe because the peek can only be wrong in
  // one direction: `take` reads the same value the `get` did, so a peek that
  // says "no" guarantees the gate says "no" (the reverse — a token that lapses
  // or is used between the two — is exactly what the gate is for).
  const peeked = await peekPreflightToken(deps.ephemeral, input.preflightToken);
  const tokenPermitsThis =
    peeked !== null && bindingMismatch(peeked, input, typedDataHash) === null;

  // RE-RUN the §23.5 step-6/6b/7 COMPLIANCE gates at submit: sanctions can be
  // listed, a region blocked, or a fraud signal flip during the preflight-token
  // TTL, so a stale token must NOT forward on a compliance decision that has since
  // changed (WS-L.3.2a re-runs WS-L.3.1b steps 6/6b/7).  Real-funds environments
  // fail closed on unavailable screening / unknown jurisdiction.
  const realFunds = REAL_FUNDS_ENVIRONMENTS.has(deployment.environment);
  if (isFundTransfer(actionType) && tokenPermitsThis) {
    // BOTH counterparties — the same rule the preflight applies, from the same
    // helper (a payout's actor was screened nowhere but at link).
    const sanctions = await worstSanctionsVerdict(
      deps.compliance,
      screeningTargetsFor(message),
      input.deploymentId,
    );
    if (sanctions === 'blocked') {
      return {
        ok: false,
        status: 409,
        code: 'SANCTIONS_BLOCKED',
        message: 'This action cannot be completed.',
      };
    }
    if (sanctions === 'unavailable' && realFunds) {
      return {
        ok: false,
        status: 409,
        code: 'JURISDICTION_UNKNOWN',
        message: 'Compliance screening is unavailable; real-fund actions are paused.',
      };
    }
  }
  // The rest of the compliance re-check rides the same peek: `fraudRisk`
  // reserves velocity and can open a review, so a bogus token must not reach it
  // either.  (`jurisdiction` is a pure read, but there is nothing to learn from
  // asking it about a submission that cannot proceed.)
  if (tokenPermitsThis) {
    const region = await deps.regionForUser(input.userId);
    const jurisdiction = await deps.compliance.jurisdiction({
      userId: input.userId,
      region,
      // The SAME cell mapping preflight used.  A region-wide verdict here would
      // undo the point of the re-check: a token minted before a policy change
      // that disables `governance` while payments stay enabled would still see
      // `allowed` and forward the prohibited signature (WS-N.1.1c).
      // The cell this action exercises ON THIS DEPLOYMENT — the same
      // environment-aware derivation the preflight used, from the same SSOT.
      featureCell: featureCellForAction(actionType, deployment.environment),
      // …and the same asset gate: a region can bar an asset between preflight
      // and submit, which is exactly what this re-check exists to catch.
      asset: message['asset'] ?? null,
    });
    if (jurisdiction === 'blocked') {
      return {
        ok: false,
        status: 409,
        code: 'JURISDICTION_BLOCKED',
        message: 'This feature is not available in your region.',
      };
    }
    if (jurisdiction === 'unknown' && realFunds) {
      return {
        ok: false,
        status: 409,
        code: 'JURISDICTION_UNKNOWN',
        message: 'Your region could not be verified; real-fund actions are unavailable.',
      };
    }
    const fraud = await deps.compliance.fraudRisk({
      userId: input.userId,
      actionType,
      amountMinorUnits: movedAmount(actionType, message),
      // ONLY an intent-backed transfer or a proposal names a review attempt.  A
      // direct one passes NO ref (the same choice the preflight makes), so its
      // high-value case is day-bucketed and NEVER honors a clearance — a direct
      // high-value transfer cannot be cleared-and-reused for an unlimited stream;
      // it must go through a payment intent to be reviewable.
      reviewRef: reviewRefFor(actionType, message, input.paymentIntentId),
      // The same subject the WS-M intent leg derives, from the same cell: a
      // room-treasury payout is the ROOM's review, a pay-in is the payer's.
      // Classifying it differently here would split one transfer's review in two.
      reviewSubject: reviewSubjectForAction(actionType, {
        userId: input.userId,
        roomId: input.roomId,
      }),
    });
    if (fraud === 'blocked' || (fraud === 'unavailable' && realFunds)) {
      return {
        ok: false,
        status: 409,
        code: 'FRAUD_RISK',
        message: 'This action was flagged by risk checks.',
      };
    }
    // Mirrors preflight step 7: `elevated` = manual review required.  An
    // intent-backed transfer waits for its intent's review; a DIRECT one has no
    // clearable per-attempt review, so it is refused with guidance to use a
    // payment intent.  The re-check exists precisely because this verdict can flip
    // during the token TTL — a high-value case opened after preflight must bite.
    if (fraud === 'elevated' && isFundTransfer(actionType)) {
      return {
        ok: false,
        status: 409,
        code: 'FRAUD_RISK',
        message:
          actionType === 'treasury_deposit' && input.paymentIntentId === undefined
            ? 'High-value transfers must go through a payment intent so the amount can be reviewed.'
            : 'This action is held for compliance review before it can proceed.',
      };
    }
  }

  // ---- RESERVE (state `reserving`) ------------------------------------------
  // RESERVE the idempotency key by inserting the action record BEFORE consuming
  // the single-use preflight token.  A concurrent duplicate loses the
  // `(user, idempotency_key)` unique insert and REPLAYS the winner instead of
  // burning a token and returning PREFLIGHT_EXPIRED to the loser
  // (WS-L.3.2a).  The record starts `reserving` — a NON-retryable, non-reconciled
  // state — and advances to `submitted` ONLY after every single-use gate passes
  // (below).  A gate failure marks it `failed`; a process crash mid-validation
  // leaves it `reserving`, which the retry sweep (submitted-only) never forwards,
  // so an unverified action can never reach the gateway (WS-L.3.2a).
  const record: KnomosisActionRecordEntity = {
    actionRecordId: deps.uuid(),
    deploymentId: input.deploymentId,
    actionType,
    roomId: input.roomId,
    actorWalletAccountId: input.walletAccountId,
    actorUserId: input.userId,
    payloadHash: typedDataHash,
    typedDataHash,
    signedAction: { message, signature: input.signature, ledger },
    // The SAME deterministic summary the preflight showed + hashed (same function,
    // same room name source), persisted so the receipt written later pairs against
    // what the user saw and signed (WS-L.3.4c / O2).
    preflightSummary: buildHumanSummary(actionType, room.name, message),
    submissionState: 'reserving',
    ledgerSeq: null,
    failureReason: null,
    indexedEventRef: null,
    reconciliationState: 'pending',
    idempotencyKey: input.idempotencyKey,
    // The intent this action settles.  It carries the `knomosis_action_intent_uq`
    // partial unique (migration 0089): ONE action per intent, so a second
    // reservation for the same intent loses the insert below and replays the
    // winner instead of forwarding a second fund movement the intent's ledger
    // could never account for.
    paymentIntentId: input.paymentIntentId ?? null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  try {
    await deps.actions.insert(record);
  } catch (error) {
    // Whichever unique refused us, the answer is the same: replay the action
    // that won.  Same lookup as the early one above — a racing writer that
    // landed between them is exactly what this catch is for.  This is the
    // CONCURRENT path: the winner was created in THIS same window and is
    // forwarding now (it may be momentarily `reserving`), so the loser REPLAYS it
    // — `replayOf`, not `replayOrRetry`, keeps the "exactly one replay" invariant
    // (attach still refuses a `reserving` action, so nothing binds a dead one).
    const winner = await alreadySubmitted(deps, input);
    if (winner !== null) return replayOf(winner);
    // Not a duplicate of THIS submission: another live action of the same
    // account was signed over the same nonce, and the ledger can apply only one.
    const { signer, nonce } = parseLedgerAction(ledger);
    const [holder] = await deps.actions.listByLedgerNonce(
      input.deploymentId,
      signer.toString(),
      nonce.toString(),
    );
    if (holder !== undefined && holder.submissionState !== 'failed') {
      return {
        ok: false,
        status: 409,
        code: 'NONCE_REUSED',
        message:
          'Another action of this account is still being applied; wait for it, then sign again.',
      };
    }
    throw error; // a different failure — propagate
  }

  /** Mark the RESERVED record `failed` and return the typed error. */
  const failReserved = async (
    status: 400 | 401 | 409 | 503,
    code: KnomosisReasonCode,
    message: string,
    reason: string,
  ): Promise<SubmitActionOutcome> => {
    await applyTransition(deps, record, 'failed', reason);
    return { ok: false, status, code, message };
  };

  // ---- POST-RESERVATION GATES (single-use consumables) ----------------------
  // Single-use preflight token; its binding must match this submission exactly.
  const binding = await consumePreflightToken(deps.ephemeral, input.preflightToken);
  if (binding === null) {
    return failReserved(
      401,
      'PREFLIGHT_EXPIRED',
      'The preflight token is missing, expired, or already used.',
      'preflight token missing/expired/used',
    );
  }
  // The SAME comparison the peek above made — one definition, so the advisory
  // gate and the authoritative one can never disagree about what this token
  // permits.  Re-run against the CONSUMED binding: only `take` is atomic.
  const mismatch = bindingMismatch(binding, input, typedDataHash);
  if (mismatch !== null) {
    return failReserved(409, 'PAYLOAD_MISMATCH', mismatch, 'preflight binding mismatch');
  }

  // RE-VERIFY the signature: the token binds only the typed-data HASH, so the
  // bytes beside it could have been swapped since preflight for ones the ledger
  // refuses (WS-L.3.2a).
  const failure = await ledgerSignatureFailure(
    typedDataHash,
    input.signature,
    message['actor'] ?? '',
  );
  if (failure !== null) {
    return failReserved(
      400,
      'SIGNATURE_INVALID',
      'The submitted signature failed verification.',
      `signature ${failure}`,
    );
  }

  // The check above ran before this opening was on record, so two payouts opened
  // at the same moment could each have passed it alone.  Both are on record by
  // now, so of any two at least one sees the other here.
  if (actionType === 'payout_proposal' || actionType === 'deal_proposal') {
    const crowded = await roomActionObjection(
      deps.roomLedger,
      actionType,
      roomScope(input),
      message,
    );
    if (crowded !== null) return failReserved(409, crowded.code, crowded.message, crowded.message);
  }

  await deps.audit.append({
    actorUserId: input.userId,
    eventType: 'knomosis_action_submit',
    targetRef: record.actionRecordId,
    context: { setting: actionType },
  });

  // The token proved the wallet signs for this account (preflight asked the
  // ledger), so the standing views may read it from here on.  Written BEFORE the
  // promotion: from there on the scheduler can finish the action without this
  // request, and a replay never comes back here.  An upsert: an account whose
  // key was replaced leaves its old wallet to a new account.
  await deps.actorMappings.put({
    walletAccountId: input.walletAccountId,
    deploymentId: input.deploymentId,
    actorId: `${ledger.message['signer']}`,
    createdAt: nowIso,
  });

  // ALL gates passed — promote the reservation to `submitted` (the retryable,
  // reconciled state) BEFORE forwarding.  If the CAS loses (a stale-reservation
  // sweep or another writer advanced the row concurrently — near-impossible given
  // the generous stale threshold), DO NOT forward: the reservation went terminal,
  // so surface an EXPIRED and let the caller re-submit (WS-L.3.2a).
  const submitted = await applyTransition(deps, record, 'submitted', null);
  if (submitted === null) {
    deps.log('knomosis.action.reserve_superseded', {
      action_record_id: record.actionRecordId,
      from: record.submissionState,
    });
    return {
      ok: false,
      status: 409,
      code: 'EXPIRED',
      message: 'The submission expired before it could be forwarded; re-submit.',
    };
  }

  const outcome = await forwardToGateway(deps, gateway, submitted, 'first');
  return {
    ok: true,
    actionRecordId: record.actionRecordId,
    submissionState: outcome.state,
    reasonCode: outcome.reasonCode,
    humanMessage: outcome.humanMessage,
    replayed: false,
  };
}

/**
 * Forward one record to the gateway and apply the verdict.
 *
 * An `again` attempt follows one whose verdict was lost, or whose entry L1 took
 * back.  Its nonce can then be spent by the action itself, so `nonce_spent` says
 * nothing yet: the final event with that nonce does (ingest.ts), and it is still
 * to come, because a nonce was unspent when the preflight token was issued and
 * the token lives for a shorter time than an entry needs to become final.
 */
export async function forwardToGateway(
  deps: Pick<SubmissionDeps, 'actions' | 'now' | 'log'>,
  gateway: KnomosisGateway,
  record: KnomosisActionRecordEntity,
  attempt: 'first' | 'again',
): Promise<{
  state: SubmissionState;
  reasonCode: KnomosisReasonCode | null;
  humanMessage: string | null;
}> {
  const action = parseLedgerAction(record.signedAction.ledger);
  const result = await gateway.submitAction({
    signedAction: { ...action, signature: ledgerSignatureBytes(record.signedAction.signature) },
    // The gateway idempotency key derives from the record identity, never the
    // nonce alone (contract note: nonce-only keys collide across actors).
    idempotencyKey: record.actionRecordId,
  });
  if (result.kind === 'accepted') {
    await applyTransition(deps, { ...record, ledgerSeq: result.seq }, 'accepted', null);
    return { state: 'accepted', reasonCode: null, humanMessage: null };
  }
  if (
    result.kind === 'unavailable' ||
    (attempt === 'again' && (result.kind === 'nonce_spent' || result.kind === 'mismatch'))
  ) {
    deps.log('knomosis.gateway.no_verdict', { ...result });
    return {
      state: 'submitted',
      reasonCode: 'GATEWAY_UNAVAILABLE',
      humanMessage: 'The gateway is temporarily unavailable; the action will be retried.',
    };
  }
  // FAIL CLOSED (never optimistic).
  if (result.kind === 'mismatch') {
    await applyTransition(deps, record, 'failed', `gateway mismatch: ${result.detail}`);
    return {
      state: 'failed',
      reasonCode: 'GATEWAY_UNAVAILABLE',
      humanMessage: 'The gateway did not accept the request; the action was not executed.',
    };
  }
  const reason = result.kind === 'nonce_spent' ? 'its nonce is spent' : result.reason;
  await applyTransition(deps, record, 'failed', `gateway declined: ${reason}`);
  if (reason === 'PastLimits') {
    return {
      state: 'failed',
      reasonCode: 'EXPIRED',
      humanMessage:
        'The action ran past the limits you signed: its price rose, or its time ran out. Nothing was changed. Review it and sign again.',
    };
  }
  return {
    state: 'failed',
    reasonCode: 'POLICY_CONFLICT',
    humanMessage: await whyDeclined(gateway, action),
  };
}

/** A refusal in the ledger's own words: what it asks of the action that does not
 *  hold.  A declined action changed nothing, so it can be asked about again. */
async function whyDeclined(
  gateway: KnomosisGateway,
  action: LedgerUnsignedAction,
): Promise<string> {
  const said = 'The ledger declined this action, and nothing was changed.';
  const asked = await gateway.checkAction(action);
  if (asked.kind !== 'ok') return said;
  const unmet = asked.value.conditions.filter((condition) => !condition.holds);
  return unmet.length === 0
    ? `${said} It would take it now: review it and sign again.`
    : [said, ...unmet.map(({ text }) => text)].join(' ').slice(0, 1_000);
}

/** Apply a state transition, enforcing the §23.5 machine (WS-L.3.2b). */
export async function applyTransition(
  deps: Pick<SubmissionDeps, 'actions' | 'now' | 'log'>,
  record: KnomosisActionRecordEntity,
  to: SubmissionState,
  failureReason: string | null,
): Promise<KnomosisActionRecordEntity | null> {
  if (!canTransitionSubmissionState(record.submissionState, to)) {
    deps.log('knomosis.action.invalid_transition', {
      action_record_id: record.actionRecordId,
      from: record.submissionState,
      to,
    });
    return null;
  }
  // COMPARE-AND-SET on the stored `from` state: if a concurrent writer (event
  // ingestion racing the gateway verdict) already advanced the row past
  // `record.submissionState`, the CAS matches nothing and we DO NOT clobber the
  // newer state (WS-L.3.2b).
  const updated = await deps.actions.updateIfState(record.actionRecordId, record.submissionState, {
    submissionState: to,
    ledgerSeq: record.ledgerSeq,
    failureReason: failureReason ?? record.failureReason,
    indexedEventRef: record.indexedEventRef,
    updatedAt: new Date(deps.now()).toISOString(),
  });
  if (updated === null) {
    deps.log('knomosis.action.stale_transition', {
      action_record_id: record.actionRecordId,
      from: record.submissionState,
      to,
    });
  }
  return updated;
}

/** Scheduler sweep: every final entry up to `finalSeq` has been read, so an
 *  action that was accepted at or before it and is not finalized has lost its
 *  place in the log.  It goes back to `submitted`, and is sent again. */
export async function reopenTakenBack(
  deps: Pick<SubmissionDeps, 'actions' | 'now' | 'log'>,
  deploymentId: string,
  finalSeq: string,
  limit = 50,
): Promise<number> {
  let reopened = 0;
  for (const record of await deps.actions.listAcceptedUpTo(deploymentId, finalSeq, limit)) {
    if (await applyTransition(deps, { ...record, ledgerSeq: null }, 'submitted', null)) {
      deps.log('knomosis.action.taken_back', { action_record_id: record.actionRecordId });
      reopened += 1;
    }
  }
  return reopened;
}

/** Scheduler sweep: forward `submitted` records again, after a gateway outage or
 *  when L1 took their entry back. */
export async function resubmitPendingActions(
  deps: Pick<SubmissionDeps, 'actions' | 'now' | 'log'> & {
    gateway: () => KnomosisGateway | null;
    /** WS-L.3.5c: skip forwarding a record whose submission is paused — the
     *  crypto flag is off, or the `action_submission` OR the action-type-specific
     *  (treasury_execution / governance_voting) kill switch is engaged for its
     *  room.  Absent ⇒ never paused (the retry default). */
    submissionPaused?: (
      roomId: string,
      actionType: KnomosisSignedActionType,
      actorUserId: string,
    ) => Promise<boolean>;
  },
  deploymentId: string,
  limit = 50,
): Promise<number> {
  const gateway = deps.gateway();
  if (gateway === null) return 0;
  const pending = await deps.actions.listSubmittedRetryable(deploymentId, limit);
  let forwarded = 0;
  for (const listed of pending) {
    // Every one listed goes to the back of the queue, sent or not, so the next
    // sweep starts with the others.  One that has moved on needs no retry.
    const record = await deps.actions.updateIfState(listed.actionRecordId, 'submitted', {
      submissionState: 'submitted',
      ledgerSeq: listed.ledgerSeq,
      failureReason: listed.failureReason,
      indexedEventRef: listed.indexedEventRef,
      updatedAt: new Date(deps.now()).toISOString(),
    });
    if (record === null) continue;
    // An incident pause must stop the SCHEDULER's retries too, not just the HTTP
    // submit route — including the ACTION-TYPE-specific switch (a treasury_execution
    // pause must stop a payout resubmit even if action_submission is off).
    if (
      deps.submissionPaused &&
      (await deps.submissionPaused(record.roomId, record.actionType, record.actorUserId))
    )
      continue;
    await forwardToGateway(deps, gateway, record, 'again');
    forwarded += 1;
  }
  return forwarded;
}

/**
 * Scheduler sweep: FAIL reservations abandoned before their submit gates
 * completed — a process crash (or thrown dependency) between the reservation
 * insert and the `reserving → submitted` promotion leaves a `reserving` row that
 * is never forwarded and never reconciled, but would otherwise pin its
 * idempotency key and keep the wallet's unlink blocked (WS-L.3.2a).  The CAS
 * transition makes the sweep race-safe against a slow-but-live submit: whichever
 * of the sweep (→ failed) or the submit (→ submitted) wins, the loser's CAS
 * matches nothing.  `staleAfterMs` is set well beyond any submit's wall-clock so
 * a live submission is never swept.  `deploymentId === null` sweeps EVERY
 * deployment (active AND frozen/retired): a reservation on a since-retired
 * deployment is dropped from the scheduler's active loop yet still pins the
 * wallet's unlink, so it must still be failed (WS-L.3.2a).
 */
export async function failStaleReservations(
  deps: Pick<SubmissionDeps, 'actions' | 'now' | 'log'>,
  deploymentId: string | null,
  staleAfterMs: number,
  limit = 50,
): Promise<number> {
  const cutoff = new Date(deps.now() - staleAfterMs).toISOString();
  const stale =
    deploymentId === null
      ? await deps.actions.listAllReservingOlderThan(cutoff, limit)
      : await deps.actions.listReservingOlderThan(deploymentId, cutoff, limit);
  let failed = 0;
  for (const record of stale) {
    const updated = await applyTransition(
      deps,
      record,
      'failed',
      'reservation abandoned before submit validation completed',
    );
    if (updated !== null) failed += 1;
  }
  return failed;
}

export type { KnomosisSignedActionType };
