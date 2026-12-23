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
 * as it stands.
 */
type LedgerFieldType = 'u64' | 'amount' | 'bytes' | 'address' | 'cbe';

interface LedgerActionLayout {
  readonly tag: number;
  readonly fields: readonly (readonly [name: string, type: LedgerFieldType])[];
}

const resource = ['resource', 'u64'] as const;
const actor = ['actor', 'u64'] as const;
const recipient = ['recipient', 'u64'] as const;
const amount = ['amount', 'amount'] as const;
const depositId = ['depositId', 'u64'] as const;
const reserveActor = ['reserveActor', 'u64'] as const;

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
  registerIdentity: { tag: 12, fields: [actor, ['key', 'bytes']] },
  deposit: { tag: 13, fields: [resource, recipient, amount, depositId] },
  withdraw: { tag: 14, fields: [resource, ['sender', 'u64'], amount, ['recipientL1', 'address']] },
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
  reclaimAmmReserves: {
    tag: 24,
    fields: [resource, amount, reserveActor, ['poolActor', 'u64']],
  },
  reserveSwap: {
    tag: 25,
    fields: [
      ['fromResource', 'u64'],
      ['toResource', 'u64'],
      actor,
      ['amountIn', 'amount'],
      ['minAmountOut', 'amount'],
      reserveActor,
    ],
  },
} as const satisfies Record<string, LedgerActionLayout>;

type Layouts = typeof LEDGER_ACTION_LAYOUTS;
export type LedgerActionKind = keyof Layouts;

type FieldValue<T extends LedgerFieldType> = T extends 'u64' | 'amount' ? bigint : Uint8Array;

/** One ledger action: its kind, and exactly the fields that kind has. */
export type LedgerAction = {
  [K in LedgerActionKind]: { readonly kind: K } & {
    readonly [F in Layouts[K]['fields'][number] as F[0]]: FieldValue<F[1]>;
  };
}[LedgerActionKind];

/** An action with who signs it, that signer's next nonce, and the signature. */
export interface LedgerSignedAction {
  readonly action: LedgerAction;
  readonly signer: bigint;
  readonly nonce: bigint;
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

function pushAction(out: number[], action: LedgerAction): void {
  const { tag, fields }: LedgerActionLayout = LEDGER_ACTION_LAYOUTS[action.kind];
  // `LedgerAction` is derived from this same table, so each named field is
  // present with the value type its column says.
  const values = action as unknown as Readonly<Record<string, FieldValue<LedgerFieldType>>>;
  pushInteger(out, CBE_TAG_UINT, BigInt(tag), 8);
  for (const [name, type] of fields) {
    const value = values[name];
    if (typeof value === 'bigint') {
      if (type === 'amount') pushInteger(out, CBE_TAG_AMOUNT, value, 32);
      else pushInteger(out, CBE_TAG_UINT, value, 8);
    } else if (value !== undefined) {
      if (type === 'cbe') out.push(...value);
      else if (type === 'address' && value.length !== 20) {
        throw new RangeError('an L1 address is 20 bytes');
      } else pushBytes(out, value);
    } else throw new TypeError(`${action.kind} has no ${name}`);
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
} as const satisfies Record<LedgerFieldType, string>;

/** What `eth_signTypedData_v4` takes, as plain JSON: integers are decimal
 *  strings and bytes are hex. */
export interface LedgerTypedData {
  readonly domain: { readonly name: string; readonly version: string; readonly salt: string };
  readonly primaryType: string;
  readonly types: Readonly<Record<string, readonly { name: string; type: string }[]>>;
  readonly message: Readonly<Record<string, string>>;
}

/**
 * The typed data a wallet shows and signs for an action.  Each kind is its own
 * EIP-712 type: the action's fields, then the signer and nonce.
 *
 * `salt` is the keccak-256 of the ledger's deployment id.  The caller supplies
 * it, because this package has no keccak.
 */
export function ledgerTypedData(
  action: LedgerAction,
  signer: bigint,
  nonce: bigint,
  salt: string,
): LedgerTypedData {
  const { fields }: LedgerActionLayout = LEDGER_ACTION_LAYOUTS[action.kind];
  const primaryType = action.kind.charAt(0).toUpperCase() + action.kind.slice(1);
  const values = { ...action, signer, nonce } as unknown as Readonly<
    Record<string, FieldValue<LedgerFieldType>>
  >;
  const members = [...fields, ['signer', 'u64'], ['nonce', 'u64']] as const;
  const message: Record<string, string> = {};
  for (const [name] of members) {
    const value = values[name];
    if (value === undefined) throw new TypeError(`${action.kind} has no ${name}`);
    message[name] =
      typeof value === 'bigint'
        ? value.toString()
        : `0x${Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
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
