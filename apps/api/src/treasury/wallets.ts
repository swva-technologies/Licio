// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Whose wallet an address is.  Licio stores a wallet's address only as a hash.

import { hashFinancialWalletAddress } from '../identity/siwe.js';
import type { FinancialWalletRecord, FinancialWalletStore } from '../knomosis/stores.js';

export interface WalletDeps {
  wallets: FinancialWalletStore;
  masterSecret: string;
}

const hashOf = (deps: WalletDeps, address: string): string =>
  hashFinancialWalletAddress(deps.masterSecret, address.toLowerCase());

/** Whether an address is one of this member's linked wallets. */
export async function ownsWallet(
  deps: WalletDeps,
  userId: string,
  address: string,
): Promise<boolean> {
  const hash = hashOf(deps, address);
  return (await deps.wallets.listByUser(userId, false)).some((w) => w.addressHashHex === hash);
}

/** The person whose wallet an address is, if Licio knows one. */
export const walletOwner = async (deps: WalletDeps, address: string): Promise<string | null> =>
  (await deps.wallets.getActiveOwnerByAddressHash(hashOf(deps, address)))?.userId ?? null;

export async function activeWallet(
  deps: WalletDeps,
  id: string | null,
  userId: string,
): Promise<FinancialWalletRecord | null> {
  const wallet = id === null ? null : await deps.wallets.getById(id);
  return wallet?.userId === userId && wallet.unlinkState === 'active' ? wallet : null;
}

/** The person's active wallet, if it is the one with this address. */
export async function walletFor(
  deps: WalletDeps,
  input: { userId: string; walletAccountId: string; actor: string },
): Promise<FinancialWalletRecord | null> {
  const wallet = await activeWallet(deps, input.walletAccountId, input.userId);
  return wallet?.addressHashHex === hashOf(deps, input.actor) ? wallet : null;
}
