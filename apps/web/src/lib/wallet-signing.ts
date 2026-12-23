// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M.2.3b — browser EIP-712 signing over the SHARED typed-data registry
// (`@licio/shared` `buildTypedDataPayload`): the client builds the exact
// payload the server verifies, shows the WS-L.2.6 full-disclosure preview
// derived from it, and signs via `eth_signTypedData_v4` on an EIP-6963
// discovered provider.  No parallel message definition exists — a divergent
// shape is a zod failure here before the wallet ever opens.

import type { SignableTypedData } from '@licio/shared';
import { startProviderDiscovery } from '../wallet/discovery.js';
import type { Eip1193Provider, Eip6963ProviderDetail } from '../wallet/eip1193.js';

/** How long a signature stays valid (unix-seconds expiration in the message). */
const SIGNATURE_TTL_SECONDS = 10 * 60;

/** A fresh 128-bit anti-replay nonce as a canonical uint256 decimal string. */
export function freshNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value.toString(10);
}

/** Signature expiration `SIGNATURE_TTL_SECONDS` from now (unix seconds). */
export function signatureExpiration(nowMs: number = Date.now()): string {
  return String(Math.floor(nowMs / 1000) + SIGNATURE_TTL_SECONDS);
}

/** Wait briefly for EIP-6963 provider announcements; empty when none installed. */
export function discoverProviders(timeoutMs = 300): Promise<readonly Eip6963ProviderDetail[]> {
  return new Promise((resolve) => {
    let latest: readonly Eip6963ProviderDetail[] = [];
    const stop = startProviderDiscovery((providers) => {
      latest = providers;
    });
    setTimeout(() => {
      stop();
      resolve(latest);
    }, timeoutMs);
  });
}

/** Ask a provider for its selected account (EIP-1193); null on rejection. */
export async function requestAccount(provider: Eip1193Provider): Promise<string | null> {
  try {
    const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as unknown;
    if (!Array.isArray(accounts) || typeof accounts[0] !== 'string') return null;
    return accounts[0].toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Sign typed data with `eth_signTypedData_v4`.  `payload` is the object the
 * preview was assembled from, handed on as it stands.  Returns null when the
 * wallet rejects or answers with something that is not a signature.
 */
export async function signTypedData(input: {
  provider: Eip1193Provider;
  /** The signing account (lowercased 0x address from {@link requestAccount}). */
  address: string;
  payload: SignableTypedData;
}): Promise<string | null> {
  try {
    const signature = (await input.provider.request({
      method: 'eth_signTypedData_v4',
      params: [input.address, JSON.stringify(input.payload)],
    })) as unknown;
    return typeof signature === 'string' && /^0x[0-9a-fA-F]{130,4096}$/.test(signature)
      ? signature
      : null;
  } catch {
    return null;
  }
}
