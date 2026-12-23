// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.2.4a/b/c — what a wallet signs for a ledger action, and the check of its
// signature.  Cryptography is viem's (never home-grown): the digest is
// `keccak256(0x1901 ‖ domainSeparator ‖ hashStruct)` and the signer comes from
// ecrecover.
//
// The ledger recovers one ECDSA key from a 65-byte signature with s ≤ n/2, so
// the check here is the same.  An (r, s) signature has a twin (r, n − s) that a
// bare ecrecover accepts too; it is refused before any recovery.  A contract
// wallet acts on the ledger through its L1 queue, never by a signature.

import {
  type KnomosisSignedActionType,
  type LedgerActionMessage,
  type LedgerBinding,
  ledgerActionFor,
  ledgerTypedData,
} from '@licio/shared';
import {
  hashTypedData,
  hexToBigInt,
  hexToBytes,
  parseSignature,
  recoverAddress,
  serializeSignature,
} from 'viem';

/** secp256k1 group order n and its half (low-s boundary). */
const SECP256K1_N = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
const SECP256K1_HALF_N = SECP256K1_N >> 1n;

type SignatureFailureReason = 'signature_malformed' | 'signature_malleable' | 'signature_invalid';

/**
 * Enforce low-s on a 65-byte ECDSA signature.  Returns:
 *  - 'ok'         — parseable and s ≤ n/2
 *  - 'malleable'  — parseable but s > n/2 (the malleable twin; reject)
 *  - 'not_ecdsa'  — not a parseable 65-byte signature
 */
function classifyEcdsaSignature(signature: string): 'ok' | 'malleable' | 'not_ecdsa' {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return 'not_ecdsa';
  try {
    const parsed = parseSignature(signature as `0x${string}`);
    return hexToBigInt(parsed.s) > SECP256K1_HALF_N ? 'malleable' : 'ok';
  } catch {
    return 'not_ecdsa';
  }
}

/**
 * What the wallet signs for a ledger action, rebuilt from Licio's message for
 * it, and its digest.  Throws on a message that fails its schema.
 */
export function ledgerPayload(
  actionType: KnomosisSignedActionType,
  message: Readonly<Record<string, string>>,
  binding: LedgerBinding & { readonly salt: `0x${string}` },
): { ledger: LedgerActionMessage; typedDataHash: `0x${string}` } {
  const { action, signer, nonce } = ledgerActionFor(actionType, message, binding);
  const typedData = ledgerTypedData(action, signer, nonce, binding.salt);
  return {
    ledger: { kind: action.kind, message: typedData.message },
    typedDataHash: hashTypedData({
      domain: { ...typedData.domain, salt: binding.salt },
      types: { [typedData.primaryType]: typedData.types[typedData.primaryType] ?? [] },
      primaryType: typedData.primaryType,
      message: typedData.message,
    }),
  };
}

/** Why `signature` is not `actor`'s low-s ECDSA signature of the digest, or null. */
export async function ledgerSignatureFailure(
  typedDataHash: `0x${string}`,
  signature: string,
  actor: string,
): Promise<SignatureFailureReason | null> {
  const form = classifyEcdsaSignature(signature);
  if (form !== 'ok') return form === 'malleable' ? 'signature_malleable' : 'signature_malformed';
  try {
    const recovered = await recoverAddress({
      hash: typedDataHash,
      signature: signature as `0x${string}`,
    });
    return recovered.toLowerCase() === actor.toLowerCase() ? null : 'signature_invalid';
  } catch {
    return 'signature_invalid';
  }
}

/** A verified signature as the ledger takes it: `r ‖ s ‖ v` with v 27 or 28
 *  (a wallet may also write the parity as 0 or 1). */
export function ledgerSignatureBytes(signature: string): Uint8Array {
  return hexToBytes(serializeSignature(parseSignature(signature as `0x${string}`)));
}
