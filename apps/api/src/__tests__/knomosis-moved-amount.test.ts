// SPDX-License-Identifier: AGPL-3.0-or-later
import type { KnomosisSignedActionType } from '@licio/shared';
import { describe, expect, it } from 'vitest';
import { movedAmount } from '../knomosis/moved-amount.js';
import { reviewRefFor } from '../knomosis/preflight.js';

describe('movedAmount', () => {
  it('finds what each action moves', () => {
    expect(movedAmount('treasury_deposit', { amount: '5' })).toBe('5');
    expect(movedAmount('grant_payout', { amount: '6' })).toBe('6');
    expect(movedAmount('proposal_vote', {})).toBeNull();
    expect(movedAmount('deal_accept', {})).toBeNull();
    expect(movedAmount('deal_offer', { deposit: '30' })).toBe('30');
    expect(movedAmount('deal_appeal', { bond: '70' })).toBe('70');
    expect(movedAmount('deal_ballot', { pay: '10' })).toBe('10');
    expect(movedAmount('deal_close', { toPayer: '1', toPayee: '2', toAppellant: '3' })).toBe('6');
  });

  it('counts the deposit of a grant that is set aside', () => {
    const terms = { amount: '1000', minJurorPay: '50' };
    expect(movedAmount('deal_opening', terms)).toBe('1150');
    expect(movedAmount('deal_proposal', terms)).toBe('1150');
  });

  it('leaves what it cannot read to the schema of the message', () => {
    expect(movedAmount('deal_offer', { deposit: 'x' })).toBeNull();
    expect(movedAmount('deal_close', { toPayer: '1', toPayee: '2' })).toBeNull();
  });
});

describe('reviewRefFor', () => {
  it('gives a payout one review, and each payment of a held grant its own', () => {
    const of = (type: KnomosisSignedActionType, more = {}) =>
      reviewRefFor(type, { proposalId: 'p', ...more }, 'intent');
    expect(of('treasury_deposit')).toBe('intent');
    expect(of('deal_proposal')).toBe('p');
    expect(of('deal_opening')).toBe('p');
    const payments = [
      of('deal_offer'),
      of('deal_appeal'),
      of('deal_close'),
      of('deal_ballot', { onAppeal: 'false', seat: '0' }),
      of('deal_ballot', { onAppeal: 'false', seat: '1' }),
      of('deal_ballot', { onAppeal: 'true', seat: '0' }),
    ];
    expect(new Set([...payments, 'p']).size).toBe(7);
  });
});
