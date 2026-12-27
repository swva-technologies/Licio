// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which ledger action each of Licio's actions is (Knomosis
// `docs/planning/licio_action_mapping.md`).
//
// Both sides call this one function: the browser to build what the wallet
// signs, and the server to rebuild it from the same message before it checks
// the signature.  So a message that reads one way and signs another is refused.

import {
  type LedgerTypedData,
  type LedgerUnsignedAction,
  ledgerTypedData,
  parseLedgerAction,
} from './ledger-action.js';
import { KNOMOSIS_SIGNED_ACTIONS, type KnomosisSignedActionType } from './typed-data.js';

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

/** The ledger action a validated message stands for, with its signer, nonce and limits.
 *  Throws on a message that fails its schema, names an unlisted asset, or opens
 *  another room than the binding's. */
export function ledgerActionFor(
  actionType: KnomosisSignedActionType,
  message: Readonly<Record<string, string>>,
  binding: LedgerBinding,
): LedgerUnsignedAction {
  const { kind, messageSchema } = KNOMOSIS_SIGNED_ACTIONS[actionType];
  const parsed = messageSchema.parse(message);
  const treasury = BigInt(binding.treasuryAccount);
  if (treasury < LEDGER_TREASURY_BASE) throw new RangeError('not a treasury account');
  const room = (treasury - LEDGER_TREASURY_BASE).toString();
  if ((parsed['ledgerRoom'] ?? room) !== room) throw new RangeError('another ledger room');
  const fields: Record<string, string> = {
    ...parsed,
    room,
    payer: binding.treasuryAccount,
    recipient: binding.treasuryAccount,
    sender: parsed['signer'] ?? '',
  };
  // Licio's names for the ledger's fields.  A field the kind does not have is
  // not read, and one it lacks throws.
  for (const [from, to] of [
    ['ledgerProposal', 'proposal'],
    ['ledgerProposal', 'deal'],
    ['recipientAccount', 'recipient'],
    ['recipientAccount', 'payee'],
  ] as const) {
    const value = parsed[from];
    if (value !== undefined) fields[to] = value;
  }
  for (const bytes of ['charterHash', 'exitAddress', 'agreement', 'file']) {
    const value = parsed[bytes];
    if (value !== undefined) fields[bytes] = value.toLowerCase();
  }
  const { asset } = parsed;
  if (asset !== undefined) {
    const resource = binding.resources[asset];
    if (resource === undefined) throw new RangeError('the ledger has no such asset');
    fields['resource'] = resource;
  }
  // Licio's sequencers post its members' actions like any others.
  const onAppeal = parsed['onAppeal'] === 'true';
  return parseLedgerAction({ kind, message: { ...fields, onAppeal, relayOnly: false } });
}

/** What the wallet signs for one of Licio's actions. */
export function ledgerTypedDataFor(
  actionType: KnomosisSignedActionType,
  message: Readonly<Record<string, string>>,
  binding: LedgerBinding & { readonly salt: string },
): LedgerTypedData {
  return ledgerTypedData(ledgerActionFor(actionType, message, binding), binding.salt);
}
