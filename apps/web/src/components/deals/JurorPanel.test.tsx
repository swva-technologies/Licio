// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Being a juror: nobody joins without having been told that it is public for good,
// and the cases to decide and the reader's own held grants link to their pages.
import type { JurorStatus } from '@licio/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../lib/api.js';
import { checkA11y } from '../../test/axe.js';

const WALLET = '99999999-9999-4999-8999-999999999999';
const ADDRESS = `0x${'cd'.repeat(20)}`;

const change = vi.fn();
vi.mock('../../lib/queries.js', () => ({
  useJurorMutation: () => ({ mutateAsync: change, isPending: false }),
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

const JUROR: JurorStatus = {
  state: 'none',
  drawn_from: null,
  ineligible_reason: null,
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
    expect(screen.getByRole('status')).toHaveTextContent(/can be drawn for grants/i);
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
});
