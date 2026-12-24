// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.2.4a: signature verification with REAL secp256k1 crypto (viem test
// accounts): the signer's own signature, the tampered and forged ones, and the
// malleable twin (high s).

import { hexToBigInt, parseSignature, serializeSignature } from 'viem';
import { describe, expect, it } from 'vitest';
import { ledgerBinding } from '../knomosis/pin.js';
import {
  ledgerPayload,
  ledgerSignatureBytes,
  ledgerSignatureFailure,
} from '../knomosis/signatures.js';
import {
  LOCAL_DEPLOYMENT,
  signedLedgerAction,
  TEST_TREASURY_ACCOUNT,
  testAccount,
  testAccount2,
} from './knomosis-test-helpers.js';

const UUID = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';

const SECP256K1_N = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');

/** Flip a valid low-s signature into its malleable twin (s' = n − s, v flipped). */
function malleate(signature: `0x${string}`): `0x${string}` {
  const parsed = parseSignature(signature);
  const sTwin = SECP256K1_N - hexToBigInt(parsed.s);
  return serializeSignature({
    r: parsed.r,
    s: `0x${sTwin.toString(16).padStart(64, '0')}`,
    yParity: parsed.yParity === 0 ? 1 : 0,
  });
}

describe('ledger actions (LI.3)', () => {
  const message = {
    roomId: UUID,
    treasuryId: UUID2,
    asset: 'USDC',
    amount: '10000000',
    actor: testAccount.address,
    signer: '4',
    nonce: '0',
    maxCharge: '100',
    lastTurn: '9',
    deploymentId: LOCAL_DEPLOYMENT.deployment_id,
  };
  const binding = ledgerBinding(LOCAL_DEPLOYMENT, TEST_TREASURY_ACCOUNT);
  const { typedDataHash } = ledgerPayload('treasury_deposit', message, binding);
  const failure = (signature: string) =>
    ledgerSignatureFailure(typedDataHash, signature, testAccount.address);

  it('takes the signer’s own low-s signature, and nothing else', async () => {
    const signature = await signedLedgerAction('treasury_deposit', message);
    expect(await failure(signature)).toBeNull();
    expect(await failure(malleate(signature as `0x${string}`))).toBe('signature_malleable');
    expect(await failure('0x1234')).toBe('signature_malformed');
    for (const wrong of [
      signedLedgerAction('treasury_deposit', message, testAccount2),
      signedLedgerAction('treasury_deposit', { ...message, amount: '1' }),
    ]) {
      expect(await failure(await wrong)).toBe('signature_invalid');
    }
  });

  it('hands the ledger r ‖ s ‖ v, whichever way the wallet wrote v', async () => {
    const signature = await signedLedgerAction('treasury_deposit', message);
    const bytes = ledgerSignatureBytes(signature);
    expect(bytes).toHaveLength(65);
    const v = bytes[64] ?? 0;
    expect([27, 28]).toContain(v);
    const short = `${signature.slice(0, -2)}0${v - 27}`;
    expect(await failure(short)).toBeNull();
    expect(ledgerSignatureBytes(short)).toEqual(bytes);
  });
});
