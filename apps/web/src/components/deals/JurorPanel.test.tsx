// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Being a juror: nobody joins without having been told that it is public for good,
// and the cases to decide and the reader's own held grants link to their pages.
import type { JurorService, JurorStatus } from '@licio/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../lib/api.js';
import { checkA11y } from '../../test/axe.js';

const WALLET = '99999999-9999-4999-8999-999999999999';
const ADDRESS = `0x${'cd'.repeat(20)}`;

const change = vi.fn();
const send = vi.fn();
vi.mock('../../lib/queries.js', () => ({
  useJurorMutation: () => ({ mutateAsync: change, isPending: false }),
  useJurorServiceMutation: () => ({ mutate: send, isPending: false, isError: false }),
  useKnomosisDeploymentsQuery: () => ({ data: { deployments: [{ deployment_id: 'd1' }] } }),
  useKnomosisManifestQuery: () => ({ data: { chain_id: 1337 } }),
  useWalletsQuery: () => ({
    data: {
      items: [
        {
          wallet_account_id: '99999999-9999-4999-8999-999999999999',
          address_truncated: '0xcdcd…cdcd',
          chain_id: 1337,
          unlink_state: 'active',
        },
      ],
    },
  }),
  useRefreshRoomGovernance: () => vi.fn(),
}));
vi.mock('../../lib/wallet-signing.js', () => ({
  discoverProviders: async () => [{ info: { rdns: 'io.test' }, provider: {} }],
  requestAccount: async () => ADDRESS,
  signTypedData: vi.fn(),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: (props: { params: { proposalId: string }; children: React.ReactNode }) => (
    <a href={`/deals/${props.params.proposalId}`}>{props.children}</a>
  ),
}));

import { JurorPanel } from './JurorPanel.js';

const SERVICE: JurorService = {
  passed: true,
  barred: null,
  review: 'none',
  retry_at: null,
  points: 0,
  warning_points: 9,
  out_points: 18,
  missed: 0,
  day: {
    open: false,
    opens_at: '2027-01-01T10:00:00.000Z',
    closes_at: '2027-01-03T12:00:00.000Z',
  },
  cases: [],
  results: [],
};
const CASE: JurorService['cases'][number] = {
  case_id: '55555555-5555-4555-8555-555555555555',
  title: 'A leaflet',
  agreed: 'Two hundred leaflets.',
  payer_says: 'Half are missing.',
  payee_says: 'They are in the hall.',
  asset: 'USDC',
  amount: '100000000',
  payer_offer: '50000000',
  payee_offer: '90000000',
};
const JUROR: JurorStatus = {
  state: 'none',
  drawn_from: null,
  ineligible_reason: null,
  service: SERVICE,
  cases: [],
  sides: [],
};
const show = (juror: Partial<JurorStatus> = {}) =>
  render(<JurorPanel juror={{ ...JUROR, ...juror }} />);

beforeEach(() => {
  vi.clearAllMocks();
  change.mockResolvedValue({ ...JUROR, state: 'joining' });
});

describe('JurorPanel', () => {
  it('takes somebody in only once they accept that it is public', async () => {
    const { container } = show();
    expect(await checkA11y(container)).toHaveNoViolations();
    const join = screen.getByRole('button', { name: 'Become a juror' });
    expect(join).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('checkbox', { name: /anyone can see/i }));
    fireEvent.click(join);
    await waitFor(() =>
      expect(change).toHaveBeenCalledExactlyOnceWith({
        wallet_account_id: WALLET,
        actor: ADDRESS,
        accepts_public_record: true,
      }),
    );
  });

  it('lets a juror leave, and says why it cannot be changed', async () => {
    change.mockRejectedValue(new ApiClientError('conflict', 'Try again tomorrow.', 409));
    show({ state: 'juror', drawn_from: '2026-09-01T12:00:00.000Z' });
    expect(screen.getByText(/can be drawn for grants/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop being a juror' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again tomorrow.');
    expect(change).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('gives the reason instead of the form to somebody who may not be one', () => {
    show({ ineligible_reason: 'Finish the identity check first.' });
    expect(screen.getByText('Finish the identity check first.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('links to the cases to decide and to the reader’s held grants', async () => {
    const { container } = show({
      cases: [
        {
          proposal_id: 'c1',
          title: 'A survey',
          asset: 'USDC',
          pay: '20000000',
          decide_before: '2026-09-01T12:00:00.000Z',
        },
      ],
      sides: [
        { proposal_id: 's1', title: 'A map', side: 'payee' },
        { proposal_id: 's2', title: 'A film', side: 'payer' },
      ],
    });
    expect(await checkA11y(container)).toHaveNoViolations();
    expect(screen.getByRole('link', { name: 'A survey' })).toHaveAttribute('href', '/deals/c1');
    expect(screen.getByText(/you get 20 USDC/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'A map' })).toHaveAttribute('href', '/deals/s1');
    expect(screen.getByText('You act for the room.')).toBeInTheDocument();
  });

  const showService = (service: Partial<JurorService>, state: JurorStatus['state'] = 'juror') =>
    show({ state, service: { ...SERVICE, ...service } });

  it('shows the three cases before joining, and nothing to join with until then', async () => {
    const { rerender, container } = showService({ passed: false }, 'none');
    expect(screen.queryByRole('button', { name: 'Become a juror' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show me the cases' }));
    expect(send).toHaveBeenCalledExactlyOnceWith({ kind: 'entry' });
    const service = { ...SERVICE, passed: false, cases: [CASE] };
    rerender(<JurorPanel juror={{ ...JUROR, service }} />);
    expect(await checkA11y(container)).toHaveNoViolations();
    expect(screen.getByText('They are in the hall.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'The payee’s offer: 90 USDC' }));
    expect(send).toHaveBeenLastCalledWith({
      kind: 'answer',
      caseId: CASE.case_id,
      choice: 'payee',
    });
    const wrong = { ...SERVICE, passed: false, retry_at: '2027-01-04T10:00:00.000Z' };
    rerender(<JurorPanel juror={{ ...JUROR, service: wrong }} />);
    expect(screen.getByText(/you can try three other cases/i)).toBeInTheDocument();
  });

  it('shows the duty day, a warning, and how the last answers were', () => {
    const { rerender } = showService({ missed: 1, points: 10 });
    expect(screen.getByText(/the next duty day begins/i)).toBeInTheDocument();
    expect(screen.getByText(/missing the next ends your place/i)).toBeInTheDocument();
    expect(screen.getByText(/you have 10 points/i)).toHaveClass('text-warning-on-soft');
    const service = {
      ...SERVICE,
      day: { ...SERVICE.day, open: true },
      cases: [CASE],
      results: [
        { title: 'A well', choice: 'payer' as const, answer: 'payer' as const },
        { title: 'A roof', choice: 'payer' as const, answer: 'payee' as const },
      ],
    };
    rerender(<JurorPanel juror={{ ...JUROR, state: 'juror', service }} />);
    expect(screen.getByText(/answer before/i)).toBeInTheDocument();
    expect(screen.getByText('A well: right')).toBeInTheDocument();
    expect(screen.getByText('A roof: most jurors picked the other offer')).toBeInTheDocument();
    rerender(
      <JurorPanel juror={{ ...JUROR, state: 'juror', service: { ...service, cases: [] } }} />,
    );
    expect(screen.getByText(/nothing left to do this weekend/i)).toBeInTheDocument();
  });

  it('lets somebody whose place was ended ask for a person once', async () => {
    const { rerender, container } = showService({ barred: 'points' }, 'none');
    expect(await checkA11y(container)).toHaveNoViolations();
    expect(screen.queryByRole('button', { name: 'Become a juror' })).toBeNull();
    fireEvent.change(screen.getByLabelText(/ask for a person/i), { target: { value: 'I read.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask for a review' }));
    expect(send).toHaveBeenCalledExactlyOnceWith({ kind: 'review', statement: 'I read.' });
    for (const [review, words] of [
      ['requested', /is going to look at it/],
      ['upheld', /the decision stands/],
    ] as const) {
      const service = { ...SERVICE, barred: 'bribery' as const, review };
      rerender(<JurorPanel juror={{ ...JUROR, service }} />);
      expect(screen.getByText(words)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Ask for a review' })).toBeNull();
    }
  });
});
