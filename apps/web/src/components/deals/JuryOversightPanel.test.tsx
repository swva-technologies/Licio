// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What Licio's staff do about the juries: a decision always comes with a reason.
import type { JuryOversight } from '@licio/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkA11y } from '../../test/axe.js';

const decide = vi.fn();
const report = vi.fn();
vi.mock('../../lib/queries.js', () => ({
  useJuryOversightQuery: () => report(),
  useJurorDecisionMutation: () => ({
    mutate: decide,
    isPending: false,
    isError: false,
    isSuccess: false,
  }),
}));

import { JuryOversightPanel } from './JuryOversightPanel.js';

const [ANNA, BEN, DEAL] = [1, 2, 3].map(
  (n) => `${`${n}`.repeat(8)}-0000-4000-8000-000000000000`,
) as [string, string, string];
const EMPTY: JuryOversight = {
  reviews: [],
  doubtful: [],
  bonus: [],
  quarter: { from: '2026-10-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' },
};
const Failure = ({ onRetry }: { error: unknown; onRetry: () => void }) => (
  <button type="button" onClick={onRetry}>
    Try again
  </button>
);
const show = (data: Partial<JuryOversight>) => {
  report.mockReturnValue({ data: { ...EMPTY, ...data } });
  return render(<JuryOversightPanel Failure={Failure} />);
};

beforeEach(() => vi.clearAllMocks());

describe('JuryOversightPanel', () => {
  it('shows a review with its numbers, and takes a decision with a reason', async () => {
    const { container } = show({
      reviews: [
        {
          user_id: ANNA,
          barred: 'points',
          ended_because: null,
          statement: 'I read them closely.',
          asked_at: '2027-01-02T10:00:00.000Z',
          points: 18,
          results: [
            { title: 'A well', choice: 'payer', answer: 'payee' },
            { title: 'A roof', choice: 'payer', answer: 'payer' },
          ],
        },
      ],
    });
    expect(await checkA11y(container)).toHaveNoViolations();
    const reviews = screen.getByRole('region', { name: 'Jurors who ask for a review' });
    expect(within(reviews).getByText(/18 points: 1 of 2 answers/)).toBeInTheDocument();
    const clear = within(reviews).getByRole('button', { name: 'Let them back in' });
    fireEvent.click(clear);
    expect(decide).not.toHaveBeenCalled();
    fireEvent.change(within(reviews).getByLabelText(/^why/i), { target: { value: 'Good faith.' } });
    fireEvent.click(clear);
    expect(decide).toHaveBeenCalledExactlyOnceWith({
      user_id: ANNA,
      decision: 'cleared',
      note: 'Good faith.',
    });
  });

  it('shows doubtful rulings and the bonus, and ends a place for a bribe', () => {
    show({
      doubtful: [
        {
          proposal_id: DEAL,
          title: 'A survey',
          ruled: 'payer',
          answer: 'payee',
          settled_at: '2027-01-02T10:00:00.000Z',
          votes: [{ user_id: BEN, on_appeal: false, choice: 'payer', reasons: 'It was late.' }],
        },
      ],
      bonus: [
        { user_id: ANNA, ledger_account: '12', duty_days: 13 },
        { user_id: BEN, ledger_account: null, duty_days: 10 },
      ],
    });
    expect(screen.getByText(`${BEN} picked the room’s offer: It was late.`)).toBeInTheDocument();
    expect(screen.getByText(`${ANNA}: 13 duty days, ledger account 12`)).toBeInTheDocument();
    expect(screen.getByText(`${BEN}: 10 duty days, no longer a juror`)).toBeInTheDocument();
    const removal = screen.getByRole('region', { name: 'End a place for a proven bribe' });
    fireEvent.change(within(removal).getByLabelText(/user id/i), { target: { value: BEN } });
    fireEvent.change(within(removal).getByLabelText(/^why/i), { target: { value: 'A payment.' } });
    fireEvent.click(within(removal).getByRole('button', { name: 'End their place' }));
    expect(decide).toHaveBeenCalledExactlyOnceWith({
      user_id: BEN,
      decision: 'bribery',
      note: 'A payment.',
    });
  });

  it('waits, and says when it failed', () => {
    report.mockReturnValue({ isPending: true });
    const { rerender } = render(<JuryOversightPanel Failure={Failure} />);
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    const refetch = vi.fn();
    report.mockReturnValue({ isError: true, error: new Error('no'), refetch });
    rerender(<JuryOversightPanel Failure={Failure} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledOnce();
  });
});
