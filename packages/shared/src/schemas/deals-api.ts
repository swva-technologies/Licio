// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The wire contracts of held grants and of the juries that settle a dispute about
// one (docs/planning/25-deals-and-juries.md).  The Knomosis ledger holds the money,
// the offers and the ballots; Licio adds the terms' text and each side's file.

import { z } from 'zod';
import { LEDGER_SIDES } from '../knomosis/ledger-action.js';
import { dealStepSchema, hexAddressSchema, uint64StringSchema } from '../knomosis/typed-data.js';
import { isoTimestampSchema, uuidSchema } from './common.js';
import { minorUnitAmountSchema } from './knomosis-api.js';

const ledgerSideSchema = z.enum(LEDGER_SIDES);

/** What a payout proposal adds, as `requested_action.held`, to have its money held
 *  until the work is delivered. */
export const heldGrantSchema = z
  .object({
    /** By when the work is delivered and checked: without an offer by then, the
     *  payee gets `fallback_share`. */
    deliver_by: isoTimestampSchema,
    fallback_share: minorUnitAmountSchema,
    /** What has to be true when it is delivered, so that anybody can check it. */
    checks: z.array(z.string().trim().min(1).max(200)).min(1).max(5),
  })
  .strict();
export type HeldGrant = z.infer<typeof heldGrantSchema>;

/**
 * Where a held grant stands.  `open`: the payee has not accepted it.  `running`:
 * accepted, and nobody has made an offer.  `answering`: one side has.  `drawing`:
 * both have, and L1 has not drawn the jurors yet.  `voting`: the jurors decide.
 * `ruled`: they have, and the side that lost can appeal.  `final`: it can be paid
 * out.
 */
export const DEAL_STAGES = [
  'unavailable',
  'unopened',
  'open',
  'running',
  'answering',
  'drawing',
  'voting',
  'ruled',
  'final',
  'closed',
] as const;
export type DealStage = (typeof DEAL_STAGES)[number];

/** Longest file a side can write for the jurors. */
export const DEAL_FILE_MAX_CHARS = 20_000;
/** Longest reply of a side to the other's file. */
export const DEAL_REPLY_MAX_CHARS = 1_000;
/** A juror gives reasons for a vote, about two sentences. */
export const REASONS_MIN_CHARS = 40;
export const REASONS_MAX_CHARS = 1_000;

const dealPaymentSchema = z
  .object({
    to_payer: minorUnitAmountSchema,
    to_payee: minorUnitAmountSchema,
    /** What is left of the bond, to who appealed. */
    to_appellant: minorUnitAmountSchema,
  })
  .strict();

const dealRulingSchema = z
  .object({
    winner: ledgerSideSchema.nullable(),
    for_payer: z.number().int().min(0),
    for_payee: z.number().int().min(0),
  })
  .strict();

/** Why a pool of jurors is weaker than it looks: `small`, few people; `young`, few
 *  have been in it long enough to be drawn; `private`, only Licio knows who they
 *  are. */
export const JURY_POOL_WARNINGS = ['small', 'young', 'private'] as const;

export const dealViewSchema = z
  .object({
    proposal_id: uuidSchema,
    room_id: uuidSchema,
    deployment_id: uuidSchema,
    /** The room treasury's account, which pays. */
    treasury_account: uint64StringSchema,
    title: z.string().min(1).max(200),
    plain_language_summary: z.string().min(1).max(2_000),
    expected_deliverable: z.string().min(1).max(1_000),
    checks: z.array(z.string()),
    asset: z.string().min(1).max(32),
    amount: minorUnitAmountSchema,
    fallback_share: minorUnitAmountSchema,
    contest_before: isoTimestampSchema.nullable(),
    stage: z.enum(DEAL_STAGES),
    /** Is this the appeal's jury, or its ruling? */
    on_appeal: z.boolean(),
    /** When the stage ends by itself. */
    stage_ends_at: isoTimestampSchema.nullable(),
    /** Whether some of this is only minutes old, so that L1 can still take it out. */
    confirming: z.boolean(),
    /** What the reader is in it; everybody else only reads. */
    viewer: z.enum(['payer', 'payee', 'juror']).nullable(),
    /** What the reader's wallet can sign now. */
    steps: z.array(dealStepSchema),
    offers: z
      .object({ payer: minorUnitAmountSchema.nullable(), payee: minorUnitAmountSchema.nullable() })
      .strict(),
    ruling: dealRulingSchema.nullable(),
    appeal: dealRulingSchema.nullable(),
    /** The reader decides the appeal, so is not shown what the first jury picked. */
    ruling_hidden: z.boolean(),
    /** Why the jurors voted as they did, once their jury has decided. */
    reasons: z.array(
      z.object({ on_appeal: z.boolean(), choice: ledgerSideSchema, text: z.string() }).strict(),
    ),
    /** Whether the reader's side can still answer the other's file. */
    can_reply: z.boolean(),
    /** What the payee pays in with an offer; the payer's went in with the grant. */
    deposit: minorUnitAmountSchema,
    juror_pay: minorUnitAmountSchema,
    bond: minorUnitAmountSchema,
    /** What closing it pays now: the final result, or what the reader's side gives
     *  the other when it ends the matter itself. */
    closing: dealPaymentSchema.nullable(),
    gives_up: dealPaymentSchema.nullable(),
    result: dealPaymentSchema.nullable(),
    /** What the sides wrote.  Each sees only its own until both have offered. */
    files: z
      .array(
        z
          .object({
            side: ledgerSideSchema,
            body: z.string().max(DEAL_FILE_MAX_CHARS),
            /** Shortened by a machine for the jurors, once there are any. */
            summary: z.string().max(2_000).nullable(),
            /** Whether the ledger has the offer that names it. */
            filed: z.boolean(),
            /** This side's short answer to the other's file. */
            reply: z.string().max(DEAL_REPLY_MAX_CHARS).nullable(),
          })
          .strict(),
      )
      .max(2),
    pool_warnings: z.array(z.enum(JURY_POOL_WARNINGS)),
  })
  .strict();
export type DealView = z.infer<typeof dealViewSchema>;
export const dealViewResponseSchema = z.object({ deal: dealViewSchema }).strict();

export const dealFileRequestSchema = z
  .object({ body: z.string().trim().min(1).max(DEAL_FILE_MAX_CHARS) })
  .strict();

export const dealReplyRequestSchema = z
  .object({ reply: z.string().trim().min(1).max(DEAL_REPLY_MAX_CHARS) })
  .strict();

export const dealStepDraftRequestSchema = z
  .object({
    action_type: dealStepSchema,
    /** The wallet that will sign. */
    actor: hexAddressSchema,
    /** For an offer: what the payee would get. */
    payee_share: minorUnitAmountSchema.nullable(),
    /** For a ballot: the side whose offer is better. */
    choice: ledgerSideSchema.nullable(),
    /** For a ballot: why.  Both sides read it once the jury has decided. */
    reasons: z.string().trim().min(REASONS_MIN_CHARS).max(REASONS_MAX_CHARS).nullable(),
  })
  .strict()
  .refine(
    (step) =>
      (step.action_type === 'deal_ballot') === (step.reasons !== null && step.choice !== null),
    { message: 'A ballot needs a choice and reasons, and nothing else has them.' },
  );
export type DealStepDraftRequest = z.infer<typeof dealStepDraftRequestSchema>;

/** What can become of a juror.  `passed`: may join.  `done`, `missed`: a duty day.
 *  `absent`: the place ended after two missed ones.  `points`, `bribery`: it ended
 *  for good, unless a person who was asked for a `review` has `cleared` it. */
export const JUROR_EVENT_KINDS = [
  'passed',
  'done',
  'missed',
  'absent',
  'points',
  'bribery',
  'review',
  'cleared',
  'upheld',
] as const;

export type JurorEventKind = (typeof JUROR_EVENT_KINDS)[number];

/** A clear answer to a case somebody decided, next to what they picked. */
const jurorResultSchema = z
  .object({ title: z.string(), choice: ledgerSideSchema, answer: ledgerSideSchema })
  .strict();
const barredSchema = z.enum(['points', 'bribery']).nullable();

/** What Licio asks of a juror, or of somebody who wants to be one. */
export const jurorServiceSchema = z
  .object({
    /** Whether the cases before joining are answered. */
    passed: z.boolean(),
    /** Why the place was ended for good. */
    barred: barredSchema,
    review: z.enum(['none', 'requested', 'upheld']),
    /** When somebody who got a case before joining wrong can try again. */
    retry_at: isoTimestampSchema.nullable(),
    points: z.number().int().min(0),
    warning_points: z.number().int().positive(),
    out_points: z.number().int().positive(),
    /** Duty days missed one after the other. */
    missed: z.number().int().min(0),
    /** The duty day that is open, or the next one. */
    day: z
      .object({ open: z.boolean(), opens_at: isoTimestampSchema, closes_at: isoTimestampSchema })
      .strict(),
    /** The practice cases that wait for an answer. */
    cases: z.array(
      z
        .object({
          case_id: uuidSchema,
          title: z.string(),
          agreed: z.string(),
          payer_says: z.string(),
          payee_says: z.string(),
          asset: z.string(),
          amount: minorUnitAmountSchema,
          payer_offer: minorUnitAmountSchema,
          payee_offer: minorUnitAmountSchema,
        })
        .strict(),
    ),
    results: z.array(jurorResultSchema),
  })
  .strict();
export type JurorService = z.infer<typeof jurorServiceSchema>;

export const practiceAnswerRequestSchema = z
  .object({ case_id: uuidSchema, choice: ledgerSideSchema })
  .strict();
export const jurorReviewRequestSchema = z
  .object({ statement: z.string().trim().min(1).max(2_000) })
  .strict();

/** What waits for a person at Licio who looks after the juries. */
export const juryOversightSchema = z
  .object({
    /** Jurors whose place was ended and who asked for a person to look at it. */
    reviews: z.array(
      z
        .object({
          user_id: uuidSchema,
          barred: barredSchema,
          ended_because: z.string().nullable(),
          statement: z.string(),
          asked_at: isoTimestampSchema,
          points: z.number().int().min(0),
          results: z.array(jurorResultSchema),
        })
        .strict(),
    ),
    /** Rulings that at least eleven of fifteen jurors who practised on the case
     *  disagree with. */
    doubtful: z.array(
      z
        .object({
          proposal_id: uuidSchema,
          title: z.string(),
          ruled: ledgerSideSchema,
          answer: ledgerSideSchema,
          settled_at: isoTimestampSchema,
          votes: z.array(
            z
              .object({
                user_id: uuidSchema,
                on_appeal: z.boolean(),
                choice: ledgerSideSchema,
                reasons: z.string(),
              })
              .strict(),
          ),
        })
        .strict(),
    ),
    /** Who did their duty days in the last quarter. */
    bonus: z.array(
      z
        .object({
          user_id: uuidSchema,
          ledger_account: uint64StringSchema.nullable(),
          duty_days: z.number().int().positive(),
        })
        .strict(),
    ),
    quarter: z.object({ from: isoTimestampSchema, to: isoTimestampSchema }).strict(),
  })
  .strict();
export type JuryOversight = z.infer<typeof juryOversightSchema>;

export const jurorDecisionRequestSchema = z
  .object({
    user_id: uuidSchema,
    decision: z.enum(['cleared', 'upheld', 'bribery']),
    note: z.string().trim().min(1).max(2_000),
  })
  .strict();
export type JurorDecisionRequest = z.infer<typeof jurorDecisionRequestSchema>;

/** Somebody's place among the jurors, and the cases they are drawn for. */
export const jurorStatusSchema = z
  .object({
    /** `joining` and `leaving` until the ledger has the change. */
    state: z.enum(['none', 'joining', 'juror', 'leaving']),
    /** From when the juror can be drawn. */
    drawn_from: isoTimestampSchema.nullable(),
    ineligible_reason: z.string().min(1).max(500).nullable(),
    service: jurorServiceSchema,
    cases: z.array(
      z
        .object({
          proposal_id: uuidSchema,
          title: z.string().min(1).max(200),
          asset: z.string().min(1).max(32),
          pay: minorUnitAmountSchema,
          decide_before: isoTimestampSchema,
        })
        .strict(),
    ),
    /** The open held grants the reader is a side of. */
    sides: z.array(
      z
        .object({
          proposal_id: uuidSchema,
          title: z.string().min(1).max(200),
          side: ledgerSideSchema,
        })
        .strict(),
    ),
  })
  .strict();
export type JurorStatus = z.infer<typeof jurorStatusSchema>;
export const jurorStatusResponseSchema = z.object({ juror: jurorStatusSchema }).strict();
