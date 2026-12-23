// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Knomosis ledger's canonical binary encoding (CBE) of an `Action` and of
// the `SignedAction` that `POST /v1/actions` carries (Knomosis `docs/abi.md`).
//
// The byte authority is Lean (`LegalKernel/Encoding/{Action,SignedAction}.lean`).
// This is a mirror, held to it by the corpus Lean emits: every row of
// `__tests__/fixtures/knomosis-signing-input.json` must come out byte for byte.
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
 * 32-byte integer, `bytes` a tagged, length-prefixed string, and `cbe` a value
 * that is already encoded and is copied as it stands.
 */
type LedgerFieldType = 'u64' | 'amount' | 'bytes' | 'cbe';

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
  withdraw: { tag: 14, fields: [resource, ['sender', 'u64'], amount, ['recipientL1', 'bytes']] },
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
      if (type === 'bytes') pushBytes(out, value);
      else out.push(...value);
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
