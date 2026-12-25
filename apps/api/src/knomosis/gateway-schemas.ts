// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The parts of the `knomosis-gateway` answers that Licio reads (LI.2).  Each
// schema is named after the component it mirrors in the gateway's OpenAPI
// document.  `knomosis-gateway-contract.test.ts` reads the pinned release's own
// answers through them, so a field that is renamed or retyped there fails in CI
// before it fails in production.  A member that Licio does not read is ignored.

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

/** The limits to propose to whoever signs an action now. */
export const gatewayLimitsSchema = z.object({ maxCharge: integer, lastTurn: integer });

const voteRule = z.object({
  quorumBps: count,
  thresholdBps: count,
  minApprovals: count,
  window: count,
  delay: count,
  grace: count,
});

const charter = z.object({
  charterHash: z.string().regex(/^0x[0-9a-f]{64}$/),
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

export const gatewayProposalSchema = z.object({
  room: integer,
  proposal: integer,
  effect: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('charter'), charter }),
    z.object({ kind: z.literal('officers'), registrar: integer, steward: integer }),
    z.object({ kind: z.literal('payout'), resource: integer, recipient: integer, amount: count }),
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
  deploymentId: z.string(),
});
