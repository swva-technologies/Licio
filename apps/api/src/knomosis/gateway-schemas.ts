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
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

export const gatewayVerdictSchema = z
  .object({
    accepted: z.boolean(),
    verdict: z.enum(['Ok', 'NotAdmissible', 'ParseError', 'Busy']),
    reason: z.string().nullish(),
  })
  // FAIL CLOSED on a contradiction: an `accepted` that disagrees with the
  // verdict never advances an action.
  .refine((v) => v.accepted === (v.verdict === 'Ok'), {
    message: '`accepted` must match `verdict === "Ok"`',
  });

export const gatewayAccountSchema = z.object({
  actorId: integer,
  signerAddress: address.nullable(),
  nextNonce: integer,
  seq: integer,
});

export const gatewayBalanceListSchema = z.object({
  actorId: integer,
  balances: z.array(z.object({ resource: integer, amount: integer, seq: integer })),
  seq: integer,
});

export const gatewayBudgetSchema = z.object({
  actorId: integer,
  remaining: integer,
  seq: integer,
});

export const gatewayRoomSchema = z.object({
  room: integer,
  treasury: integer,
  steward: integer,
  charter: z.object({ exitAddress: address }),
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

/** The one member of a 409 problem that Licio needs. */
export const gatewayGapSchema = z.object({ oldestSeq: integer });

export const gatewayInfoSchema = z.object({
  contractVersion: z.string().min(1).max(32),
  deploymentId: z.string(),
  okAdmissionStage: z.enum(['Received', 'LocallyAdmitted', 'Sequenced', 'Finalized']),
});
