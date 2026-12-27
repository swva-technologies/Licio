// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The amount an action moves.  Every limit, review, step-up and receipt that
// depends on an amount asks here, because the steps of a held grant name theirs
// by what it is for.

import { dealDeposit } from '@licio/governance';
import { type KnomosisSignedActionType, uint256StringSchema } from '@licio/shared';

/** In minor units, or null when the action moves none or an amount cannot be read;
 *  the message's own schema refuses the latter. */
export function movedAmount(
  actionType: KnomosisSignedActionType,
  message: Readonly<Record<string, string>>,
): string | null {
  const read = (names: readonly string[], total: (...of: bigint[]) => bigint): string | null => {
    const found = names.map((name) => uint256StringSchema.safeParse(message[name]));
    const amounts = found.flatMap((one) => (one.success ? [BigInt(one.data)] : []));
    return amounts.length === names.length ? `${total(...amounts)}` : null;
  };
  const sum = (...of: bigint[]): bigint => of.reduce((so, one) => so + one, 0n);
  switch (actionType) {
    // Setting a grant aside also takes the deposit that pays a jury.
    case 'deal_proposal':
    case 'deal_opening':
      return read(
        ['amount', 'minJurorPay'],
        (amount = 0n, pay = 0n) => amount + dealDeposit(amount, pay),
      );
    case 'deal_offer':
      return read(['deposit'], sum);
    case 'deal_appeal':
      return read(['bond'], sum);
    case 'deal_ballot':
      return read(['pay'], sum);
    case 'deal_close':
      return read(['toPayer', 'toPayee', 'toAppellant'], sum);
    default:
      return message['amount'] ?? null;
  }
}
