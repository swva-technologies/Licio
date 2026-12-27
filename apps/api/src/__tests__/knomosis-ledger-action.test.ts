// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The TypeScript mirror of the ledger's action forms against the corpus Lean
// emits (Knomosis `solidity/test/CrossCheck/fixtures/signing_input.json`).  Each
// row gives the fields on their own; the expected bytes are Lean's.

import { readFileSync } from 'node:fs';
import {
  encodeLedgerSignedAction,
  LEDGER_ACTION_LAYOUTS,
  LEDGER_SIDES,
  LEDGER_VOTE_CHOICES,
  type LedgerAction,
  type LedgerActionKind,
  type LedgerUnsignedAction,
  ledgerTypedData,
} from '@licio/shared';
import { hashTypedData, keccak256 } from 'viem';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const fixture = readFileSync(
  new URL('./fixtures/knomosis-signing-input.json', import.meta.url),
  'utf8',
);

const hexSchema = z.string().regex(/^0x([0-9a-f]{2})*$/);
const corpusSchema = z.object({
  header: z.object({
    identifier: z.literal('knomosis-faultproof/signing-input/v4'),
    count: z.number(),
  }),
  entries: z.array(
    z.object({
      category: z.string(),
      kind: z.number(),
      signer: z.string(),
      nonce: z.string(),
      maxCharge: z.string(),
      lastTurn: z.string(),
      relayOnly: z.boolean(),
      fieldsHex: hexSchema,
      sigHex: hexSchema,
      deploymentIdHex: hexSchema,
      typeString: z.string(),
      signingInputHex: hexSchema,
      signedActionHex: hexSchema,
    }),
  ),
});

const corpus = corpusSchema.parse(
  // These run to 2^64-1, which `JSON.parse` would round: quote them.
  JSON.parse(fixture.replace(/"(signer|nonce|maxCharge|lastTurn)":\s*(\d+)/g, '"$1":"$2"')),
);

const bytesOf = (hex: string) =>
  Uint8Array.from(hex.slice(2).match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
const hexOf = (bytes: Uint8Array) =>
  `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;

const kinds = Object.keys(LEDGER_ACTION_LAYOUTS) as LedgerActionKind[];

/** The kinds of rooms and of deals, whose rows carry their fields as the ledger encodes them.
 *  Every other row packs its fields big-endian, with no tags. */
const isEncoded = (tag: number) => (tag >= 26 && tag <= 31) || tag >= 35;

type Corpus = z.infer<typeof corpusSchema>['entries'][number];

/** The kind a row is, by the EIP-712 type Lean gives it: a proposal's four
 *  effects share one tag and are four kinds. */
function kindOf(row: Corpus): LedgerActionKind {
  const primaryType = row.typeString.slice(0, row.typeString.indexOf('('));
  const kind = kinds.find((k) => k.toLowerCase() === primaryType.toLowerCase());
  if (kind === undefined) throw new Error(`no layout for ${primaryType}`);
  return kind;
}

/** What the wallet of a row signs. */
const unsignedOf = (row: Corpus): LedgerUnsignedAction => ({
  action: actionOf(row),
  signer: BigInt(row.signer),
  nonce: BigInt(row.nonce),
  limits: {
    maxCharge: BigInt(row.maxCharge),
    lastTurn: BigInt(row.lastTurn),
    relayOnly: row.relayOnly,
  },
});

/** Read a row's fields through the same layout table. */
function actionOf(row: Corpus): LedgerAction {
  const kind = kindOf(row);
  const layout = LEDGER_ACTION_LAYOUTS[kind];
  expect(layout.tag).toBe(row.kind);
  const encoded = isEncoded(row.kind);
  const fields = bytesOf(row.fieldsHex);
  let at = 0;
  const take = (width: number) => {
    at += width;
    return fields.slice(at - width, at);
  };
  /** An encoded value: a tag byte, then the integer little-endian. */
  const integer = (width: number) => {
    if (encoded) at += 1;
    const bytes = take(width);
    return BigInt(hexOf(encoded ? bytes.reverse() : bytes));
  };
  const action: Record<string, unknown> = { kind };
  for (const [index, [name, type]] of layout.fields.entries()) {
    if (index === 2 && 'effect' in layout) expect(integer(8)).toBe(BigInt(layout.effect));
    if (type === 'u64') action[name] = integer(8);
    else if (type === 'amount') action[name] = integer(32);
    else if (type === 'bool') action[name] = integer(8) === 1n;
    else if (type === 'side') action[name] = LEDGER_SIDES[Number(integer(8))];
    else if (type === 'choice') action[name] = LEDGER_VOTE_CHOICES[Number(integer(8))];
    else if (encoded) action[name] = take(Number(integer(8)));
    else action[name] = take(type === 'address' ? 20 : fields.length - at);
  }
  expect(at).toBe(fields.length);
  return action as LedgerAction;
}

const transfer = {
  kind: 'transfer',
  resource: 0n,
  sender: 1n,
  recipient: 2n,
  amount: 3n,
} as const;
const limits = { maxCharge: 10n, lastTurn: 9n, relayOnly: false };
const signed = { action: transfer, signer: 1n, nonce: 0n, limits, signature: new Uint8Array(65) };

describe('ledger action encoding (LI.1)', () => {
  it('has the whole corpus, and a row for every tag', () => {
    expect(corpus.entries).toHaveLength(corpus.header.count);
    expect(new Set(corpus.entries.map((row) => row.kind))).toEqual(
      new Set(kinds.map((kind) => LEDGER_ACTION_LAYOUTS[kind].tag)),
    );
  });

  it.each(corpus.entries)('$category, signer $signer, matches Lean', (row) => {
    const encoded = encodeLedgerSignedAction({
      ...unsignedOf(row),
      signature: bytesOf(row.sigHex),
    });
    expect(hexOf(encoded)).toBe(row.signedActionHex);
  });

  it.each(corpus.entries)('$category, signer $signer, is signed as Lean signs it', (row) => {
    const typed = ledgerTypedData(unsignedOf(row), keccak256(row.deploymentIdHex as `0x${string}`));
    const members = typed.types[typed.primaryType] ?? [];
    expect(
      `${typed.primaryType}(${members.map(({ name, type }) => `${type} ${name}`).join(',')})`,
    ).toBe(row.typeString);
    // The row holds the 66 bytes a wallet hashes; viem does the same from the JSON.
    expect(hashTypedData(typed as unknown as Parameters<typeof hashTypedData>[0])).toBe(
      keccak256(row.signingInputHex as `0x${string}`),
    );
  });

  it('refuses a value outside its width instead of truncating it', () => {
    const encode = (over: object) => encodeLedgerSignedAction({ ...signed, ...over });
    expect(() => encode({ signer: 1n << 64n })).toThrow(RangeError);
    expect(() => encode({ nonce: -1n })).toThrow(RangeError);
    expect(() => encode({ limits: { ...limits, maxCharge: 1n << 64n } })).toThrow(RangeError);
    expect(() => encode({ action: { ...transfer, amount: 1n << 256n } })).toThrow(RangeError);
    expect(encode({ action: { ...transfer, amount: (1n << 256n) - 1n } })).toHaveLength(188);
  });

  it('refuses a missing field and a signature of the wrong length', () => {
    const { amount: _amount, ...rest } = transfer;
    const short = { ...signed, action: rest as unknown as LedgerAction };
    expect(() => encodeLedgerSignedAction(short)).toThrow('transfer has no amount');
    expect(() => ledgerTypedData(short, '0x')).toThrow('transfer has no amount');
    const withdraw = {
      kind: 'withdraw',
      resource: 0n,
      sender: 1n,
      amount: 1n,
      maxFee: 0n,
    } as const;
    expect(() =>
      encodeLedgerSignedAction({
        ...signed,
        action: { ...withdraw, recipientL1: new Uint8Array(19) },
      }),
    ).toThrow('an L1 address is 20 bytes');
    expect(() => encodeLedgerSignedAction({ ...signed, signature: new Uint8Array(64) })).toThrow(
      RangeError,
    );
  });
});
