// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.2.4d — the registry of wallet-signed Licio actions (SPEC §17.3.1, §17.8,
// §25.6).  The wallet signs the LEDGER's own action (`ledger-action.ts`); what
// is here is Licio's message for it: the same facts, and the ones only Licio
// knows (the room, the treasury, the grant, the proposal's text).  The client
// and the server build the ledger action from the message with one function
// (`ledger-binding.ts`), so nobody can be shown one thing and sign another.
//
// Every message names the wallet, the ledger account it signs for and that
// account's next nonce, which is what stops a replay.  It also names the most
// the action may cost and the last turn it may run in: past either, the ledger
// refuses it.
//
// Fail-closed: an action type absent from this registry has no message, so
// preflight and submission reject it (`ACTION_TYPE_UNKNOWN`).

import { z } from 'zod';
import { LEDGER_VOTE_CHOICES, type LedgerActionKind } from './ledger-action.js';
import {
  KNOMOSIS_SIGNED_ACTION_TYPES,
  type KnomosisSignedActionType,
} from './signed-action-types.js';

// Re-exported so the registry stays the one import site for consumers; the
// tuple itself lives in a zero-dependency module the CI pin gate can read.
export { KNOMOSIS_SIGNED_ACTION_TYPES, type KnomosisSignedActionType };

export const knomosisSignedActionTypeSchema = z.enum(KNOMOSIS_SIGNED_ACTION_TYPES);

/** What a member does in their room on the ledger.  The server writes these
 *  messages (`POST …/governance/actions/draft`); a deposit is the client's. */
export const roomActionTypeSchema = knomosisSignedActionTypeSchema.exclude([
  'treasury_deposit',
  'bounty_contribution',
]);
export type RoomActionType = z.infer<typeof roomActionTypeSchema>;

/** A 0x-prefixed 20-byte hex address (case-insensitive; checksum is verified server-side). */
export const hexAddressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, { message: 'must be a 0x-prefixed 20-byte hex address' });

/** A 0x-prefixed 32-byte hex value. */
export const hexBytes32Schema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, { message: 'must be a 0x-prefixed 32-byte hex value' });

/** uint256 as a non-negative decimal integer string (fits any minor-unit amount). */
const UINT256_MAX = (1n << 256n) - 1n;
export const uint256StringSchema = z
  .string()
  .regex(/^(0|[1-9]\d{0,77})$/, { message: 'must be a canonical uint256 decimal string' })
  // 78 digits can EXCEED 2^256-1 (max uint256 is itself 78 digits), which a
  // digit-count regex cannot reject — enforce the exact ceiling with BigInt.
  .refine((s) => BigInt(s) <= UINT256_MAX, { message: 'exceeds the uint256 ceiling (2^256-1)' });

/** An unsigned 64-bit ledger number (account, nonce, proposal) in decimal. */
export const uint64StringSchema = z
  .string()
  .regex(/^(0|[1-9]\d{0,19})$/, { message: 'must be a canonical uint64 decimal string' })
  .refine((s) => BigInt(s) < 1n << 64n, { message: 'exceeds the uint64 ceiling (2^64-1)' });

const uuidStringSchema = z.string().uuid();
const assetCodeSchema = z
  .string()
  .regex(/^[A-Z0-9-]{1,32}$/, { message: 'must be an upper-case asset code' });

/** What every message carries. */
const envelope = {
  roomId: uuidStringSchema,
  actor: hexAddressSchema,
  signer: uint64StringSchema,
  nonce: uint64StringSchema,
  maxCharge: uint64StringSchema,
  lastTurn: uint64StringSchema,
  deploymentId: uuidStringSchema,
} as const;

const money = { asset: assetCodeSchema, amount: uint256StringSchema } as const;

const payee = {
  recipient: hexAddressSchema,
  /** The ledger account of that wallet: where the money goes. */
  recipientAccount: uint64StringSchema,
} as const;

/** A proposal: Licio's record of it, and its number in the ledger room. */
const proposal = { proposalId: uuidStringSchema, ledgerProposal: uint64StringSchema } as const;

/** A charter as the ledger holds it: one hash over the room's charter text and
 *  law pack, where the money goes if the ledger stops, and the voting rules. */
const charter = {
  charterHash: hexBytes32Schema,
  exitAddress: hexAddressSchema,
  charterQuorumBps: uint64StringSchema,
  charterThresholdBps: uint64StringSchema,
  charterMinApprovals: uint64StringSchema,
  charterWindow: uint64StringSchema,
  charterDelay: uint64StringSchema,
  charterGrace: uint64StringSchema,
  payoutQuorumBps: uint64StringSchema,
  payoutThresholdBps: uint64StringSchema,
  payoutMinApprovals: uint64StringSchema,
  payoutWindow: uint64StringSchema,
  payoutDelay: uint64StringSchema,
  payoutGrace: uint64StringSchema,
} as const;

const officers = { registrar: uint64StringSchema, steward: uint64StringSchema } as const;

const message = <T extends z.ZodRawShape>(shape: T) => z.object({ ...shape, ...envelope }).strict();

/** One registry entry: the ledger action it is, its message, and its name. */
export interface KnomosisSignedAction {
  readonly kind: LedgerActionKind;
  readonly messageSchema: z.ZodType<Record<string, string>>;
  /** Plain-language action name (WS-L.2.6a; never a function signature). */
  readonly actionName: string;
}

/** THE registry (WS-L.2.4d): exactly one entry per signed action type. */
export const KNOMOSIS_SIGNED_ACTIONS: Readonly<
  Record<KnomosisSignedActionType, KnomosisSignedAction>
> = {
  treasury_deposit: {
    kind: 'transfer',
    messageSchema: message({ treasuryId: uuidStringSchema, ...money }),
    actionName: 'Contribute to the room treasury',
  },
  bounty_contribution: {
    kind: 'transfer',
    messageSchema: message({ bountyId: uuidStringSchema, ...money }),
    actionName: 'Contribute to evidence bounty',
  },
  room_open: {
    kind: 'openRoom',
    messageSchema: message({ ledgerRoom: uint64StringSchema, ...officers, ...charter }),
    actionName: 'Open the room on the ledger',
  },
  payout_proposal: {
    kind: 'proposePayout',
    messageSchema: message({ ...proposal, ...payee, ...money }),
    actionName: 'Open the vote on a payout',
  },
  charter_proposal: {
    kind: 'proposeCharter',
    messageSchema: message({ ...proposal, ...charter }),
    actionName: 'Open the vote on a new charter',
  },
  officers_proposal: {
    kind: 'proposeOfficers',
    messageSchema: message({ ...proposal, ...officers }),
    actionName: 'Open the vote on the room’s officers',
  },
  proposal_vote: {
    kind: 'castVote',
    messageSchema: message({ ...proposal, choice: z.enum(LEDGER_VOTE_CHOICES) }),
    actionName: 'Vote on a proposal',
  },
  proposal_cancel: {
    kind: 'cancelProposal',
    messageSchema: message(proposal),
    actionName: 'Cancel a proposal',
  },
  grant_payout: {
    kind: 'enactPayout',
    messageSchema: message({ ...proposal, ...payee, ...money }),
    actionName: 'Execute the payout',
  },
  charter_update: {
    kind: 'enactCharter',
    messageSchema: message({ ...proposal, ...charter }),
    actionName: 'Put the new charter into force',
  },
  steward_rotation: {
    kind: 'enactOfficers',
    messageSchema: message({ ...proposal, ...officers }),
    actionName: 'Put the new officers in place',
  },
};

export function isKnomosisSignedActionType(value: string): value is KnomosisSignedActionType {
  return knomosisSignedActionTypeSchema.safeParse(value).success;
}

export function isRoomActionType(value: string): value is RoomActionType {
  return roomActionTypeSchema.safeParse(value).success;
}
