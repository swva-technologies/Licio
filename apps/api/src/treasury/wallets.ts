// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Whose wallet an address is.  Licio stores a wallet's address only as a hash.

import { hashFinancialWalletAddress } from '../identity/siwe.js';
import type { KnomosisGateway } from '../knomosis/gateway.js';
import type { FinancialWalletRecord, FinancialWalletStore } from '../knomosis/stores.js';

export interface WalletDeps {
  wallets: FinancialWalletStore;
  masterSecret: string;
}

interface AccountDeps {
  gateway: () => KnomosisGateway | null;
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

/** The address that signs for an account, or null when none does. */
export async function addressOf(
  deps: AccountDeps,
  account: string,
): Promise<string | 'unavailable' | null> {
  const read = await deps.gateway()?.getAccount(account);
  if (read === undefined || read.kind === 'unavailable') return 'unavailable';
  return read.kind === 'ok' ? read.value.signerAddress : null;
}

/** Whether this person signs for an account now: its key can go to another wallet. */
export async function ownsAccount(
  deps: WalletDeps & AccountDeps,
  userId: string,
  account: string,
): Promise<boolean | 'unavailable'> {
  const address = await addressOf(deps, account);
  if (address === 'unavailable') return address;
  return address !== null && (await ownsWallet(deps, userId, address));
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

/** The wallet that somebody asked for a role with, while they still sign for the
 *  account that has the role.  Throws when the ledger cannot say. */
export async function keepsAccount(
  deps: WalletDeps & AccountDeps,
  row: { walletAccountId: string | null; actorId: string },
  userId: string,
): Promise<FinancialWalletRecord | null> {
  const wallet = await activeWallet(deps, row.walletAccountId, userId);
  if (wallet === null) return null;
  const owns = await ownsAccount(deps, userId, row.actorId);
  if (owns === 'unavailable') throw new Error('the account could not be read');
  return owns ? wallet : null;
}
