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

export const dealStepDraftRequestSchema = z
  .object({
    action_type: dealStepSchema,
    /** The wallet that will sign. */
    actor: hexAddressSchema,
    /** For an offer: what the payee would get. */
    payee_share: minorUnitAmountSchema.nullable(),
    /** For a ballot: the side whose offer is better. */
    choice: ledgerSideSchema.nullable(),
  })
  .strict();
export type DealStepDraftRequest = z.infer<typeof dealStepDraftRequestSchema>;

/** Somebody's place among the jurors, and the cases they are drawn for. */
export const jurorStatusSchema = z
  .object({
    /** `joining` and `leaving` until the ledger has the change. */
    state: z.enum(['none', 'joining', 'juror', 'leaving']),
    /** From when the juror can be drawn. */
    drawn_from: isoTimestampSchema.nullable(),
    ineligible_reason: z.string().min(1).max(500).nullable(),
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
