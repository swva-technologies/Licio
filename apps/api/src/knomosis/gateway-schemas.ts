// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The parts of the `knomosis-gateway` answers that Licio reads (LI.2).  Each
// schema is named after the component it mirrors in the gateway's OpenAPI
// document.  `knomosis-gateway-contract.test.ts` reads the pinned release's own
// answers through them, so a field that is renamed or retyped there fails in CI
// before it fails in production.  A member that Licio does not read is ignored.

import { LEDGER_SIDES, ledgerConditionSchema } from '@licio/shared';
import { z } from 'zod';

/** A non-negative integer of any width, in decimal. */
const integer = z.string().regex(/^[0-9]+$/);
/** The same, as a number: what votes and turns are compared as. */
const count = integer.transform((text) => BigInt(text));
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

export const gatewayVerdictSchema = z
  .object({
    accepted: z.boolean(),
    verdict: z.enum(['Ok', 'NotAdmissible', 'ParseError', 'Busy']),
    reason: z.string().nullable(),
    /** The entry the action has in the log, if it was accepted. */
    seq: integer.nullable(),
  })
  // FAIL CLOSED on a contradiction: an `accepted` that disagrees with the
  // verdict never advances an action.
  .refine((v) => v.accepted === (v.verdict === 'Ok') && v.accepted === (v.seq !== null), {
    message: '`accepted` and `seq` must match `verdict === "Ok"`',
  });

export const gatewayAccountSchema = z.object({
  actorId: integer,
  signerAddress: address.nullable(),
  nextNonce: integer,
  seq: integer,
});

export const gatewayBalanceListSchema = z.object({
  actorId: integer,
  balances: z.array(z.object({ resource: integer, amount: integer })),
  seq: integer,
});

export const gatewayBudgetSchema = z.object({
  actorId: integer,
  remaining: integer,
  seq: integer,
});

const hash = z.string().regex(/^0x[0-9a-f]{64}$/);

/** The limits to propose to whoever signs an action now. */
export const gatewayLimitsSchema = z.object({
  /** The turn the ledger is in. */
  turn: integer,
  maxCharge: integer,
  lastTurn: integer,
});

/** Whether an action would run now, and everything the ledger asks of it. */
export const gatewayOutlookSchema = z
  .object({ runs: z.boolean(), conditions: z.array(ledgerConditionSchema) })
  .refine((o) => o.runs === o.conditions.every((c) => c.holds), {
    message: '`runs` must say whether every condition holds',
  });

const voteRule = z.object({
  quorumBps: count,
  thresholdBps: count,
  minApprovals: count,
  window: count,
  delay: count,
  grace: count,
});

const charter = z.object({
  charterHash: hash,
  exitAddress: address,
  charterRule: voteRule,
  payoutRule: voteRule,
});

export const gatewayRoomSchema = z.object({
  room: integer,
  treasury: integer,
  registrar: integer,
  steward: integer,
  members: count,
  charter,
});
export type GatewayRoom = z.infer<typeof gatewayRoomSchema>;

const dealTerms = z.object({
  agreement: hash,
  resource: integer,
  payer: integer,
  agent: integer,
  payee: integer,
  pool: integer,
  amount: count,
  fallbackShare: count,
  contestBefore: count,
  minJurorPay: count,
});
export type GatewayDealTerms = z.infer<typeof dealTerms>;

export const gatewayProposalSchema = z.object({
  room: integer,
  proposal: integer,
  effect: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('charter'), charter }),
    z.object({ kind: z.literal('officers'), registrar: integer, steward: integer }),
    z.object({ kind: z.literal('payout'), resource: integer, recipient: integer, amount: count }),
    z.object({ kind: z.literal('deal'), terms: dealTerms }),
  ]),
  rule: voteRule,
  opened: count,
  turn: count,
  electorate: count,
  approve: count,
  reject: count,
  abstain: count,
  outcome: z.enum(['pending', 'enacted', 'cancelled']),
  /** Whether an entry that L1 can still take back wrote some of this. */
  confirming: z.boolean(),
});
export type GatewayProposal = z.infer<typeof gatewayProposalSchema>;

const side = z.enum(LEDGER_SIDES);

const juryRound = z.object({
  /** The turn the case was complete in. */
  start: count,
  forPayer: count,
  forPayee: count,
  decided: z.object({ turn: count, winner: side }).nullable(),
});
export type GatewayJuryRound = z.infer<typeof juryRound>;

const dealClosing = z.object({
  payeeShare: count,
  /** The side whose offer a jury rejected. */
  loser: side.nullable(),
  toPayer: count,
  toPayee: count,
  toAppellant: count,
  appellant: integer,
});
export type GatewayDealClosing = z.infer<typeof dealClosing>;

/** A deal that is not closed. */
export const gatewayDealSchema = z.object({
  payer: integer,
  deal: integer,
  terms: dealTerms,
  /** The turn it was opened in, and how many places its pool had then: both say
   *  who may ever judge it. */
  opened: count,
  places: count,
  accepted: z.boolean(),
  payerOffer: count.nullable(),
  payeeOffer: count.nullable(),
  /** The turn of the first offer. */
  offered: count.nullable(),
  jury: juryRound.nullable(),
  appeal: juryRound.extend({ appellant: integer }).nullable(),
  /** What the payee pays with its offer, and the payer with the deal. */
  deposit: count,
  /** What a juror of the first jury is paid for a vote. */
  jurorPay: count,
  bond: count,
  /** What closing it pays: once its result is final, or before that if a side
   *  gives up. */
  closing: dealClosing.nullable(),
  payerGivesUp: dealClosing.nullable(),
  payeeGivesUp: dealClosing.nullable(),
  turn: count,
  confirming: z.boolean(),
});
export type GatewayDeal = z.infer<typeof gatewayDealSchema>;

/** The jury that decides a deal now. */
export const gatewayJurySchema = z.object({
  onAppeal: z.boolean(),
  period: count,
  /** What L1 drew for the period, once it has. */
  random: integer.nullable(),
  pay: count,
  seats: z.array(
    z.object({ seat: integer, place: integer, juror: integer.nullable(), vote: side.nullable() }),
  ),
});
export type GatewayJury = z.infer<typeof gatewayJurySchema>;

export const gatewayJuryPoolSchema = z.object({
  pool: integer,
  keeper: integer,
  places: count,
  /** What its deals are paid in. */
  resource: integer,
  largestDeal: count,
});
export type GatewayJuryPool = z.infer<typeof gatewayJuryPoolSchema>;

export const gatewayJuryPlaceSchema = z.object({
  juror: integer,
  since: count,
  /** When its juror left, and when the keeper removed them.  Neither keeps them
   *  from a jury of a deal that was opened before. */
  left: count.nullable(),
  removed: count.nullable(),
  confirming: z.boolean(),
});
export type GatewayJuryPlace = z.infer<typeof gatewayJuryPlaceSchema>;

/** The payloads of the events of a deal that Licio reads. */
export const offerFiledSchema = z.object({
  payer: integer,
  deal: integer,
  signer: integer,
  deposit: integer,
  file: hash,
});
export const ballotCastSchema = z.object({
  payer: integer,
  deal: integer,
  signer: integer,
  onAppeal: z.boolean(),
  choice: z.enum(LEDGER_SIDES),
});
export const dealClosedSchema = z.object({
  payer: integer,
  deal: integer,
  toPayer: integer,
  toPayee: integer,
  toAppellant: integer,
});

export const gatewayEventSchema = z.object({
  seq: integer,
  index: z.number().int().min(0),
  type: z.string().min(1).max(128),
  payload: z.record(z.string(), z.unknown()),
});

export const gatewayEventPageSchema = z.object({
  events: z.array(gatewayEventSchema).max(10_000),
  nextCursor: integer,
  hasMore: z.boolean(),
});

/** The payloads of the two events that say an action was applied. */
export const nonceAdvancedSchema = z.object({ actor: integer, oldNonce: integer });
export const balanceChangedSchema = z.object({
  resource: integer,
  actor: integer,
  oldValue: integer,
  newValue: integer,
});

export const gatewayInfoSchema = z.object({
  contractVersion: z.string().min(1).max(32),
  /** Hex, with `0x` in front when the gateway was given it so, as the stack does
   *  from the deployment's manifest.  The pin has the digits alone. */
  deploymentId: z.string().transform((id) => id.replace(/^0x/, '').toLowerCase()),
});
