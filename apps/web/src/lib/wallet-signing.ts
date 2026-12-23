// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M.2.3b — browser EIP-712 signing: `eth_signTypedData_v4` on an EIP-6963
// discovered provider, over the payload the preview was made from.

import type { LedgerTypedData } from '@licio/shared';
import { startProviderDiscovery } from '../wallet/discovery.js';
import type { Eip1193Provider, Eip6963ProviderDetail } from '../wallet/eip1193.js';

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
  payload: LedgerTypedData;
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
