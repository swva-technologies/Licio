// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which ledger action each of Licio's actions is (Knomosis
// `docs/planning/licio_action_mapping.md`).
//
// Both sides call this one function: the browser to build what the wallet
// signs, and the server to rebuild it from the same message before it checks
// the signature.  So a message that reads one way and signs another is refused.

import type { LedgerAction, LedgerSignedAction, LedgerTypedData } from './ledger-action.js';
import { ledgerTypedData } from './ledger-action.js';
import { KNOMOSIS_TYPED_DATA_REGISTRY, type LedgerSignedActionType } from './typed-data.js';

/** A room's treasury is account `2^63 + room`; no key can ever sign for one. */
export const LEDGER_TREASURY_BASE = 1n << 63n;

/** The account that holds a ledger room's money. */
export function ledgerTreasuryAccount(room: string): string {
  return (LEDGER_TREASURY_BASE + BigInt(room)).toString();
}

/** What the message leaves out, because it is the deployment's or the room's. */
export interface LedgerBinding {
  /** The ledger's number for each asset code. */
  readonly resources: Readonly<Record<string, string>>;
  /** The room treasury's account, in decimal. */
  readonly treasuryAccount: string;
}

/** The ledger action a validated message stands for, with its signer and nonce.
 *  Throws on a message that fails its schema or names an unlisted asset. */
export function ledgerActionFor(
  actionType: LedgerSignedActionType,
  message: Readonly<Record<string, string>>,
  binding: LedgerBinding,
): Omit<LedgerSignedAction, 'signature'> {
  const parsed = KNOMOSIS_TYPED_DATA_REGISTRY[actionType].messageSchema.parse(message);
  const field = (name: string): bigint => BigInt(parsed[name] ?? '');
  const resource = binding.resources[parsed['asset'] ?? ''];
  if (resource === undefined) throw new RangeError('the ledger has no such asset');
  const treasury = BigInt(binding.treasuryAccount);
  if (treasury < LEDGER_TREASURY_BASE) throw new RangeError('not a treasury account');
  const signer = field('signer');
  const action: LedgerAction =
    actionType === 'grant_payout'
      ? {
          kind: 'enactPayout',
          room: treasury - LEDGER_TREASURY_BASE,
          proposal: field('ledgerProposal'),
          resource: BigInt(resource),
          recipient: field('recipientAccount'),
          amount: field('amount'),
        }
      : {
          kind: 'transfer',
          resource: BigInt(resource),
          sender: signer,
          recipient: treasury,
          amount: field('amount'),
        };
  return { action, signer, nonce: field('nonce') };
}

/** What the wallet signs for one of Licio's ledger actions. */
export function ledgerTypedDataFor(
  actionType: LedgerSignedActionType,
  message: Readonly<Record<string, string>>,
  binding: LedgerBinding & { readonly salt: string },
): LedgerTypedData {
  const { action, signer, nonce } = ledgerActionFor(actionType, message, binding);
  return ledgerTypedData(action, signer, nonce, binding.salt);
}
