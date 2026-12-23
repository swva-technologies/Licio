// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M.2.3b browser signing helper: nonces are canonical uint256 decimal
// strings (and unique), expirations are unix seconds in the future, the wallet
// is handed the payload exactly as built, and wallet rejection or a malformed
// signature resolves to null (never an unhandled throw).

import { buildTypedDataPayload } from '@licio/shared';
import { describe, expect, it, vi } from 'vitest';
import type { Eip1193Provider } from '../wallet/eip1193.js';
import {
  discoverProviders,
  freshNonce,
  requestAccount,
  signatureExpiration,
  signTypedData,
} from './wallet-signing.js';

const ADDRESS = `0x${'cd'.repeat(20)}`;
const DOMAIN = {
  name: 'Licio' as const,
  version: '1',
  chainId: 11155111,
  verifyingContract: `0x${'ef'.repeat(20)}`,
};
const MESSAGE = {
  roomId: '77777777-7777-4777-8777-777777777777',
  proposalId: '11111111-1111-4111-8111-111111111111',
  purpose: 'vote',
  choice: 'approve',
  actor: ADDRESS,
  nonce: '42',
  expiration: '9999999999',
  deploymentId: '66666666-6666-4666-8666-666666666666',
};
const PAYLOAD = buildTypedDataPayload('proposal_sign', DOMAIN, MESSAGE);

describe('freshNonce / signatureExpiration', () => {
  it('mints canonical uint256 decimal nonces that do not repeat', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const nonce = freshNonce();
      expect(nonce).toMatch(/^(0|[1-9]\d{0,77})$/);
      seen.add(nonce);
    }
    expect(seen.size).toBe(50);
  });

  it('stamps a unix-seconds expiration in the future', () => {
    const nowMs = 1_750_000_000_000;
    const expiration = Number(signatureExpiration(nowMs));
    expect(expiration).toBe(Math.floor(nowMs / 1000) + 600);
  });
});

describe('signTypedData', () => {
  const sign = (request: Eip1193Provider['request']) =>
    signTypedData({ provider: { request }, address: ADDRESS, payload: PAYLOAD });

  it('hands the wallet the payload it was given, via eth_signTypedData_v4', async () => {
    const request = vi.fn(async () => `0x${'11'.repeat(65)}`);
    expect(await sign(request)).toBe(`0x${'11'.repeat(65)}`);
    expect(request).toHaveBeenCalledExactlyOnceWith({
      method: 'eth_signTypedData_v4',
      params: [ADDRESS, JSON.stringify(PAYLOAD)],
    });
  });

  it('resolves null on wallet rejection or a malformed signature', async () => {
    const rejecting = () => Promise.reject(new Error('user rejected'));
    expect(await sign(rejecting)).toBeNull();
    expect(await sign(async () => 'not-a-signature')).toBeNull();
  });
});

describe('requestAccount / discoverProviders', () => {
  it('lowercases the selected account and nulls a refusal', async () => {
    const provider: Eip1193Provider = {
      request: async () => [`0x${'CD'.repeat(20)}`],
    };
    expect(await requestAccount(provider)).toBe(ADDRESS);
    const refusing: Eip1193Provider = {
      request: async () => {
        throw new Error('denied');
      },
    };
    expect(await requestAccount(refusing)).toBeNull();
    const empty: Eip1193Provider = { request: async () => [] };
    expect(await requestAccount(empty)).toBeNull();
  });

  it('collects EIP-6963 announcements during the discovery window', async () => {
    const detail = {
      info: { uuid: 'u-1', name: 'Test Wallet', icon: 'data:image/png;base64,x', rdns: 'io.test' },
      provider: { request: async () => [] },
    };
    const pending = discoverProviders(50);
    window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
    const providers = await pending;
    expect(providers).toHaveLength(1);
    expect(providers[0]?.info.rdns).toBe('io.test');
  });
});
