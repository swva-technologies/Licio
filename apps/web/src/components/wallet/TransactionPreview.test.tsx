// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.2.6a-d — the transaction preview is the anti-blind-signing surface:
// every signed field is disclosed, the durability disclosure is always shown,
// the primary button states the exact outcome, cancel is present, and the risk
// label is announced.  Accessible (axe).

import { assembleTransactionPreview, ledgerTypedDataFor } from '@licio/shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { checkA11y } from '../../test/axe.js';
import { TransactionPreviewCard } from './TransactionPreview.js';

const MESSAGE = {
  roomId: '11111111-1111-4111-8111-111111111111',
  treasuryId: '22222222-2222-4222-8222-222222222222',
  asset: 'USDC',
  amount: '10000000',
  actor: '0x1111111111111111111111111111111111111111',
  signer: '4',
  nonce: '7',
  maxCharge: '115220',
  lastTurn: '90',
  deploymentId: '22222222-2222-4222-8222-222222222222',
};
const BINDING = {
  resources: { USDC: '2' },
  treasuryAccount: '9223372036854775815',
  salt: `0x${'5a'.repeat(32)}`,
};
const SIGNED = ledgerTypedDataFor('treasury_deposit', MESSAGE, BINDING);
const CONTEXT = {
  roomName: 'Water Quality',
  estimatedFee: '~0.0001 ETH',
  reversibilityStatement: 'Deposits are final once settled.',
  timelock: null,
  jurisdictionStatus: 'Available in your region',
  riskLabel: 'normal' as const,
  chainName: 'Licio local devnet',
  relatedLink: null,
  supportContact: 'support@licio.app',
  displayAmount: '10',
};

function preview(riskLabel: 'normal' | 'elevated' | 'high' = 'normal') {
  return assembleTransactionPreview('treasury_deposit', SIGNED, MESSAGE, {
    ...CONTEXT,
    riskLabel,
  });
}

describe('TransactionPreviewCard', () => {
  it('discloses every signed field value and the durability warning', () => {
    render(<TransactionPreviewCard preview={preview()} onSign={vi.fn()} onCancel={vi.fn()} />);
    for (const value of Object.values(SIGNED.message)) {
      expect(screen.getAllByText(String(value)).length, String(value)).toBeGreaterThan(0);
    }
    // §19.5 durability disclosure is always present.
    expect(screen.getByText(/cannot be erased/i)).toBeInTheDocument();
    expect(screen.getByText(/final once settled/i)).toBeInTheDocument();
  });

  it('names the proposal and the ballot a vote signs, which no summary shows (F2)', () => {
    const vote = {
      roomId: MESSAGE.roomId,
      proposalId: '99999999-9999-4999-8999-999999999999',
      ledgerProposal: '12',
      choice: 'reject',
      actor: MESSAGE.actor,
      signer: '4',
      nonce: '3',
      maxCharge: '115220',
      lastTurn: '90',
      deploymentId: MESSAGE.deploymentId,
    };
    const signed = ledgerTypedDataFor('proposal_vote', vote, BINDING);
    render(
      <TransactionPreviewCard
        preview={assembleTransactionPreview('proposal_vote', signed, vote, {
          ...CONTEXT,
          displayAmount: null,
        })}
        onSign={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/exactly what you will sign/i)).toBeInTheDocument();
    for (const value of Object.values(signed.message)) {
      expect(screen.getAllByText(String(value)).length, String(value)).toBeGreaterThan(0);
    }
    expect(screen.getByRole('button', { name: /reject/i })).toBeInTheDocument();
  });

  it('primary button states the exact outcome (never a vague verb)', () => {
    render(<TransactionPreviewCard preview={preview()} onSign={vi.fn()} onCancel={vi.fn()} />);
    const primary = screen.getByRole('button', { name: /contribute 10 usdc to the treasury/i });
    expect(primary).toBeInTheDocument();
    // A cancel option is present and equally available.
    expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
  });

  it('signing is blocked while step-up is required (WS-L.2.6e)', () => {
    const onSign = vi.fn();
    render(
      <TransactionPreviewCard
        preview={preview('high')}
        signDisabled
        signDisabledReason="Additional verification required."
        onSign={onSign}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/additional verification required/i)).toBeInTheDocument();
    const primary = screen.getByRole('button', { name: /contribute 10 usdc to the treasury/i });
    fireEvent.click(primary);
    expect(onSign).not.toHaveBeenCalled();
  });

  it('says what the ledger asks, and cannot be signed while it would refuse', async () => {
    const onSign = vi.fn();
    const money = {
      name: 'enoughMoney',
      text: 'The account that pays must have at least what the action pays out.',
      holds: false,
      values: [
        { label: 'what it has', value: '49' },
        { label: 'what it pays', value: '50' },
      ],
      change: [{ label: 'what it has', value: '50' }],
    };
    const place = {
      name: 'placeFree',
      text: 'The place must be free.',
      holds: true,
      values: [{ label: 'when it was left', value: null }],
      change: [],
    };
    const card = (conditions: (typeof money | typeof place)[]) => (
      <TransactionPreviewCard
        preview={preview()}
        conditions={conditions}
        onSign={onSign}
        onCancel={vi.fn()}
      />
    );
    const { container, rerender } = render(card([money, place]));
    const refused = screen.getByRole('alert');
    expect(refused).toHaveTextContent(money.text);
    expect(refused).toHaveTextContent('what it has49');
    expect(refused).toHaveTextContent('It would hold with what it has: 50');
    expect(refused).not.toHaveTextContent(place.text);
    expect(screen.getByText('Never')).toBeInTheDocument();
    const primary = () => screen.getByRole('button', { name: /contribute 10 usdc/i });
    fireEvent.click(primary());
    expect(onSign).not.toHaveBeenCalled();
    expect(await checkA11y(container)).toHaveNoViolations();

    rerender(card([place]));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(primary());
    expect(onSign).toHaveBeenCalledOnce();
  });

  it('has no accessibility violations', async () => {
    const { container } = render(
      <TransactionPreviewCard preview={preview('elevated')} onSign={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});
