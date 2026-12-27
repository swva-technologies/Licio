// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A Knomosis ledger action: the EIP-712 typed data a wallet signs for it, and
// the canonical binary encoding (CBE) of the `SignedAction` that
// `POST /v1/actions` carries (Knomosis `docs/abi.md`).
//
// The byte authority is Lean (`LegalKernel/Authority/TypedAction.lean` and
// `LegalKernel/Encoding/SignedAction.lean`).  This is a mirror, held to it by
// the corpus Lean emits: every row of
// `apps/api/src/__tests__/fixtures/knomosis-signing-input.json` must come out byte for byte.
//
// One table drives everything: a kind's tag and its fields in wire order.  The
// TypeScript type of an action is derived from the table, so an action that
// lacks a field, or carries one the ledger does not know, does not compile.
//
// Integers are `bigint`: an actor id or nonce runs to 2^64-1 and an amount to
// 2^256-1, both past what a `number` holds exactly.  A value outside its width
// throws, because truncating it would encode a DIFFERENT action.

const CBE_TAG_UINT = 0x00;
const CBE_TAG_BYTES = 0x02;
const CBE_TAG_AMOUNT = 0x06;

/** `r ‖ s ‖ v`; the ledger refuses every other length. */
const SIGNATURE_BYTES = 65;

/**
 * How a field is written: `u64` a tagged 8-byte integer, `amount` a tagged
 * 32-byte integer, `bytes` a tagged, length-prefixed string, `address` such a
 * string of 20 bytes, and `cbe` a value that is already encoded and is copied
 * as it stands.  A `bool`, a `choice` and a `side` are small `u64`s that a
 * wallet shows as true or false and as a word.
 */
type LedgerFieldType = 'u64' | 'amount' | 'bytes' | 'address' | 'cbe' | 'bool' | 'choice' | 'side';

/** What a ballot says, in the order the ledger numbers it. */
export const LEDGER_VOTE_CHOICES = ['approve', 'reject', 'abstain'] as const;
export type LedgerVoteChoice = (typeof LEDGER_VOTE_CHOICES)[number];

/** The two sides of a deal, in the order the ledger numbers them. */
export const LEDGER_SIDES = ['payer', 'payee'] as const;
export type LedgerSide = (typeof LEDGER_SIDES)[number];

/** The words of the two types that are one. */
const WORDS = { choice: LEDGER_VOTE_CHOICES, side: LEDGER_SIDES } as const;

interface LedgerActionLayout {
  readonly tag: number;
  readonly fields: readonly (readonly [name: string, type: LedgerFieldType])[];
  /** A room proposal carries one of four effects.  Each is its own kind here,
   *  as each is its own form in the wallet; on the wire they share a tag, and
   *  the effect's number stands after the room and the proposal. */
  readonly effect?: number;
}

const resource = ['resource', 'u64'] as const;
const actor = ['actor', 'u64'] as const;
const recipient = ['recipient', 'u64'] as const;
const amount = ['amount', 'amount'] as const;
const depositId = ['depositId', 'u64'] as const;
const round = ['round', 'u64'] as const;
const fromResource = ['fromResource', 'u64'] as const;
const room = ['room', 'u64'] as const;
const proposal = ['proposal', 'u64'] as const;

const charter = [
  ['charterHash', 'bytes'],
  ['exitAddress', 'address'],
  ['charterQuorumBps', 'u64'],
  ['charterThresholdBps', 'u64'],
  ['charterMinApprovals', 'u64'],
  ['charterWindow', 'u64'],
  ['charterDelay', 'u64'],
  ['charterGrace', 'u64'],
  ['payoutQuorumBps', 'u64'],
  ['payoutThresholdBps', 'u64'],
  ['payoutMinApprovals', 'u64'],
  ['payoutWindow', 'u64'],
  ['payoutDelay', 'u64'],
  ['payoutGrace', 'u64'],
] as const;
const officers = [
  ['registrar', 'u64'],
  ['steward', 'u64'],
] as const;
const payout = [resource, recipient, amount] as const;
const payer = ['payer', 'u64'] as const;
const pool = ['pool', 'u64'] as const;
const terms = [
  ['agreement', 'bytes'],
  resource,
  payer,
  ['agent', 'u64'],
  ['payee', 'u64'],
  pool,
  amount,
  ['fallbackShare', 'amount'],
  ['contestBefore', 'u64'],
  ['minJurorPay', 'amount'],
] as const;
/** A deal's name, which its payer is half of, and its jury pool. */
const deal = [payer, ['deal', 'u64'], pool] as const;

/** Every kind the ledger defines.  Missing tags are permanent holes: the ledger
 *  never reuses one. */
export const LEDGER_ACTION_LAYOUTS = {
  transfer: { tag: 0, fields: [resource, ['sender', 'u64'], recipient, amount] },
  mint: { tag: 1, fields: [resource, recipient, amount] },
  burn: { tag: 2, fields: [resource, actor, amount] },
  freezeResource: { tag: 3, fields: [resource] },
  replaceKey: { tag: 4, fields: [actor, ['newKey', 'bytes']] },
  reward: { tag: 5, fields: [resource, recipient, amount] },
  distributeOthers: { tag: 6, fields: [resource, ['excluded', 'u64'], amount] },
  proportionalDilute: { tag: 7, fields: [resource, ['excluded', 'u64'], amount] },
  deposit: { tag: 13, fields: [resource, recipient, amount, depositId] },
  withdraw: {
    tag: 14,
    fields: [resource, ['sender', 'u64'], amount, ['recipientL1', 'address'], ['maxFee', 'amount']],
  },
  declareLocalPolicy: { tag: 15, fields: [['policy', 'cbe']] },
  revokeLocalPolicy: { tag: 16, fields: [] },
  depositWithFee: {
    tag: 19,
    fields: [
      recipient,
      ['userAmount', 'amount'],
      ['poolAmount', 'amount'],
      depositId,
      ['seedAmount', 'amount'],
    ],
  },
  topUpActionBudget: { tag: 20, fields: [recipient, ['units', 'u64']] },
  sellBudget: { tag: 32, fields: [['units', 'u64']] },
  openRoom: { tag: 26, fields: [room, ...officers, ...charter] },
  setRole: { tag: 27, fields: [room, actor, ['member', 'bool']] },
  proposeCharter: { tag: 28, effect: 0, fields: [room, proposal, ...charter] },
  proposeOfficers: { tag: 28, effect: 1, fields: [room, proposal, ...officers] },
  proposePayout: { tag: 28, effect: 2, fields: [room, proposal, ...payout] },
  proposeDeal: { tag: 28, effect: 3, fields: [room, proposal, ...terms] },
  castVote: { tag: 29, fields: [room, proposal, ['choice', 'choice']] },
  cancelProposal: { tag: 30, fields: [room, proposal] },
  enactCharter: { tag: 31, effect: 0, fields: [room, proposal, ...charter] },
  enactOfficers: { tag: 31, effect: 1, fields: [room, proposal, ...officers] },
  enactPayout: { tag: 31, effect: 2, fields: [room, proposal, ...payout] },
  enactDeal: { tag: 31, effect: 3, fields: [room, proposal, ...terms] },
  swapOrder: { tag: 33, fields: [round, fromResource, amount, ['minAmountOut', 'amount']] },
  swapSettle: {
    tag: 34,
    fields: [round, fromResource, ['account', 'u64'], ['amountOut', 'amount']],
  },
  openPool: { tag: 35, fields: [pool, ['largestDeal', 'amount'], ['mostOpen', 'amount']] },
  setPlace: { tag: 36, fields: [pool, ['place', 'u64'], ['juror', 'u64']] },
  openDeal: { tag: 37, fields: [['deal', 'u64'], ...terms] },
  acceptDeal: { tag: 38, fields: deal },
  offerSplit: {
    tag: 39,
    fields: [...deal, ['payeeShare', 'amount'], ['file', 'bytes'], resource, ['deposit', 'amount']],
  },
  castBallot: {
    tag: 40,
    fields: [
      ...deal,
      ['onAppeal', 'bool'],
      ['seat', 'u64'],
      ['place', 'u64'],
      ['period', 'u64'],
      ['random', 'u64'],
      ['choice', 'side'],
      resource,
      ['pay', 'amount'],
    ],
  },
  appealRuling: { tag: 41, fields: [...deal, resource, ['bond', 'amount']] },
  closeDeal: {
    tag: 42,
    fields: [
      ...deal,
      resource,
      ['payee', 'u64'],
      ['appellant', 'u64'],
      ['toPayer', 'amount'],
      ['toPayee', 'amount'],
      ['toAppellant', 'amount'],
    ],
  },
} as const satisfies Record<string, LedgerActionLayout>;

type Layouts = typeof LEDGER_ACTION_LAYOUTS;
export type LedgerActionKind = keyof Layouts;

type FieldValue<T extends LedgerFieldType> = T extends 'u64' | 'amount'
  ? bigint
  : T extends 'bool'
    ? boolean
    : T extends keyof typeof WORDS
      ? (typeof WORDS)[T][number]
      : Uint8Array;

/** One ledger action: its kind, and exactly the fields that kind has. */
export type LedgerAction = {
  [K in LedgerActionKind]: { readonly kind: K } & {
    readonly [F in Layouts[K]['fields'][number] as F[0]]: FieldValue<F[1]>;
  };
}[LedgerActionKind];

/** What the signer agrees to.  Past any of these the action does nothing, costs
 *  nothing and leaves its nonce free. */
export interface LedgerLimits {
  /** The most it may cost, in units of the action budget: a gwei each. */
  readonly maxCharge: bigint;
  readonly lastTurn: bigint;
  /** Whether it may not run in a sequencer's own posting. */
  readonly relayOnly: boolean;
}

/** What a wallet signs: an action, who signs it, that signer's next nonce, and
 *  their limits. */
export interface LedgerUnsignedAction {
  readonly action: LedgerAction;
  readonly signer: bigint;
  readonly nonce: bigint;
  readonly limits: LedgerLimits;
}

export interface LedgerSignedAction extends LedgerUnsignedAction {
  readonly signature: Uint8Array;
}

/** A tag byte, then `value` in `width` little-endian bytes. */
function pushInteger(out: number[], tag: number, value: bigint, width: 8 | 32): void {
  if (value < 0n || value >> BigInt(width * 8) !== 0n) {
    throw new RangeError(`${value} does not fit an unsigned ${width * 8}-bit ledger field`);
  }
  out.push(tag);
  for (let i = 0; i < width; i += 1) out.push(Number((value >> BigInt(8 * i)) & 0xffn));
}

function pushBytes(out: number[], bytes: Uint8Array): void {
  pushInteger(out, CBE_TAG_BYTES, BigInt(bytes.length), 8);
  out.push(...bytes);
}

function pushField(out: number[], type: LedgerFieldType, value: FieldValue<LedgerFieldType>): void {
  if (typeof value === 'bigint') {
    if (type === 'amount') pushInteger(out, CBE_TAG_AMOUNT, value, 32);
    else pushInteger(out, CBE_TAG_UINT, value, 8);
  } else if (typeof value === 'boolean') {
    pushInteger(out, CBE_TAG_UINT, value ? 1n : 0n, 8);
  } else if (typeof value === 'string') {
    // A word of the other type is -1, which no integer field takes.
    const words: readonly string[] = type === 'side' ? WORDS.side : WORDS.choice;
    pushInteger(out, CBE_TAG_UINT, BigInt(words.indexOf(value)), 8);
  } else if (type === 'cbe') {
    out.push(...value);
  } else if (type === 'address' && value.length !== 20) {
    throw new RangeError('an L1 address is 20 bytes');
  } else {
    pushBytes(out, value);
  }
}

function pushAction(out: number[], action: LedgerAction): void {
  const { tag, fields, effect }: LedgerActionLayout = LEDGER_ACTION_LAYOUTS[action.kind];
  // `LedgerAction` is derived from this same table, so each named field is
  // present with the value type its column says.
  const values = action as unknown as Readonly<Record<string, FieldValue<LedgerFieldType>>>;
  pushInteger(out, CBE_TAG_UINT, BigInt(tag), 8);
  for (const [index, [name, type]] of fields.entries()) {
    if (effect !== undefined && index === 2) pushInteger(out, CBE_TAG_UINT, BigInt(effect), 8);
    const value = values[name];
    if (value === undefined) throw new TypeError(`${action.kind} has no ${name}`);
    pushField(out, type, value);
  }
}

/** The bytes the gateway takes (base64-encoded) as `signedAction`. */
export function encodeLedgerSignedAction(signed: LedgerSignedAction): Uint8Array {
  if (signed.signature.length !== SIGNATURE_BYTES) {
    throw new RangeError(`a ledger signature is ${SIGNATURE_BYTES} bytes`);
  }
  const out: number[] = [];
  pushAction(out, signed.action);
  pushInteger(out, CBE_TAG_UINT, signed.signer, 8);
  pushInteger(out, CBE_TAG_UINT, signed.nonce, 8);
  pushInteger(out, CBE_TAG_UINT, signed.limits.maxCharge, 8);
  pushInteger(out, CBE_TAG_UINT, signed.limits.lastTurn, 8);
  pushInteger(out, CBE_TAG_UINT, signed.limits.relayOnly ? 1n : 0n, 8);
  pushBytes(out, signed.signature);
  return Uint8Array.from(out);
}

/** The EIP-712 type of each field type. */
const EIP712_TYPES = {
  u64: 'uint64',
  amount: 'uint256',
  bytes: 'bytes',
  address: 'address',
  cbe: 'bytes',
  bool: 'bool',
  choice: 'string',
  side: 'string',
} as const satisfies Record<LedgerFieldType, string>;

/** The members every type ends with. */
const SIGNED_MEMBERS = [
  ['signer', 'u64'],
  ['nonce', 'u64'],
  ['maxCharge', 'u64'],
  ['lastTurn', 'u64'],
  ['relayOnly', 'bool'],
] as const;

/** What `eth_signTypedData_v4` takes, as plain JSON: integers are decimal
 *  strings and bytes are hex. */
export interface LedgerTypedData {
  readonly domain: { readonly name: string; readonly version: string; readonly salt: string };
  readonly primaryType: string;
  readonly types: Readonly<Record<string, readonly { name: string; type: string }[]>>;
  readonly message: Readonly<Record<string, string | boolean>>;
}

/**
 * The typed data a wallet shows and signs for an action.  Each kind is its own
 * EIP-712 type: the action's fields, then the signer, the nonce and the limits.
 *
 * `salt` is the keccak-256 of the ledger's deployment id.  The caller supplies
 * it, because this package has no keccak.
 */
export function ledgerTypedData(
  { action, signer, nonce, limits }: LedgerUnsignedAction,
  salt: string,
): LedgerTypedData {
  const { fields }: LedgerActionLayout = LEDGER_ACTION_LAYOUTS[action.kind];
  const primaryType = action.kind.charAt(0).toUpperCase() + action.kind.slice(1);
  const values = { ...action, signer, nonce, ...limits } as unknown as Readonly<
    Record<string, FieldValue<LedgerFieldType>>
  >;
  const members = [...fields, ...SIGNED_MEMBERS];
  const message: Record<string, string | boolean> = {};
  for (const [name] of members) {
    const value = values[name];
    if (value === undefined) throw new TypeError(`${action.kind} has no ${name}`);
    message[name] =
      typeof value === 'bigint'
        ? value.toString()
        : value instanceof Uint8Array
          ? `0x${Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
          : value;
  }
  return {
    domain: { name: 'Knomosis', version: '1', salt },
    primaryType,
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'salt', type: 'bytes32' },
      ],
      [primaryType]: members.map(([name, type]) => ({ name, type: EIP712_TYPES[type] })),
    },
    message,
  };
}

/** An action as its typed-data message: the form a wallet signs, and the form
 *  that is stored. */
export interface LedgerActionMessage {
  readonly kind: LedgerActionKind;
  readonly message: Readonly<Record<string, string | boolean>>;
}

function parseField(type: LedgerFieldType, value: string | boolean): FieldValue<LedgerFieldType> {
  if (type === 'bool') {
    if (typeof value !== 'boolean') throw new TypeError('a bool field is true or false');
    return value;
  }
  if (typeof value !== 'string') throw new TypeError('a ledger field is a string');
  if (type === 'choice' || type === 'side') {
    const words: readonly (LedgerVoteChoice | LedgerSide)[] = WORDS[type];
    const known = words.find((word) => word === value);
    if (known === undefined) throw new RangeError(`"${value}" is not a ${type}`);
    return known;
  }
  if (type === 'u64' || type === 'amount') {
    if (!/^(0|[1-9]\d*)$/.test(value)) throw new RangeError(`"${value}" is not an integer`);
    return BigInt(value);
  }
  if (!/^0x([0-9a-f]{2})*$/.test(value)) throw new RangeError(`"${value}" is not hex`);
  return Uint8Array.from(value.slice(2).match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
}

/** Read an action back from its typed-data message.  Inverse of
 *  {@link ledgerTypedData}; throws on a message that is not one. */
export function parseLedgerAction({ kind, message }: LedgerActionMessage): LedgerUnsignedAction {
  const { fields }: LedgerActionLayout = LEDGER_ACTION_LAYOUTS[kind];
  const read = (name: string, type: LedgerFieldType) => {
    const value = message[name];
    if (value === undefined) throw new TypeError(`${kind} has no ${name}`);
    return parseField(type, value);
  };
  const action = Object.fromEntries(fields.map(([name, type]) => [name, read(name, type)]));
  return {
    // Each field was read with the type its column says.
    action: { kind, ...action } as unknown as LedgerAction,
    signer: read('signer', 'u64') as bigint,
    nonce: read('nonce', 'u64') as bigint,
    limits: {
      maxCharge: read('maxCharge', 'u64') as bigint,
      lastTurn: read('lastTurn', 'u64') as bigint,
      relayOnly: read('relayOnly', 'bool') as boolean,
    },
  };
}
