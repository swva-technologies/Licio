// SPDX-License-Identifier: AGPL-3.0-or-later
//
// GL.7 — the list of voters: nobody joins without having been told that the list
// and every ballot are public for good, and anybody on it can leave.

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../lib/api.js';
import { checkA11y } from '../../test/axe.js';

const WALLET = '99999999-9999-4999-8999-999999999999';
const ADDRESS = `0x${'cd'.repeat(20)}`;

const mockRegistration = vi.fn();
const mockWallets = vi.fn();
const change = vi.fn();
vi.mock('../../lib/queries.js', () => ({
  useVoterRegistrationQuery: () => ({ data: mockRegistration() }),
  useVoterMutation: () => ({ mutateAsync: change, isPending: false }),
  useKnomosisManifestQuery: () => ({ data: { chain_id: 1337 } }),
  useWalletsQuery: () => ({ data: { items: mockWallets() } }),
}));
vi.mock('../../lib/wallet-signing.js', () => ({
  discoverProviders: async () => [{ info: { rdns: 'io.test' }, provider: {} }],
  requestAccount: async () => ADDRESS,
  signTypedData: vi.fn(),
}));

import { VoterRegistrationCard } from './VoterRegistration.js';

const show = (state: string, ineligible_reason: string | null = null) => {
  mockRegistration.mockReturnValue({ state, ineligible_reason });
  return render(<VoterRegistrationCard roomId="r1" deploymentId="d1" />);
};
const join = () => {
  fireEvent.click(screen.getByRole('checkbox', { name: /anyone can see that my wallet votes/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Become a voter' }));
};

beforeEach(() => {
  vi.clearAllMocks();
  mockWallets.mockReturnValue([
    { wallet_account_id: WALLET, chain_id: 1337, unlink_state: 'active' },
  ]);
  change.mockResolvedValue({ state: 'registering', ineligible_reason: null });
});

describe('VoterRegistrationCard (GL.7)', () => {
  it('takes a member in only once they accept that it is public', async () => {
    const { container } = show('none');
    expect(await checkA11y(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: 'Become a voter' }));
    expect(change).not.toHaveBeenCalled();
    join();
    await waitFor(() =>
      expect(change).toHaveBeenCalledExactlyOnceWith({
        wallet_account_id: WALLET,
        actor: ADDRESS,
        accepts_public_record: true,
      }),
    );
  });

  it('lets a voter leave, also one whom the law pack no longer admits', async () => {
    show('registered', 'You have not been a member for long enough.');
    expect(screen.getByRole('status')).toHaveTextContent(/votes opened after you joined/i);
    fireEvent.click(screen.getByRole('button', { name: 'Stop being a voter' }));
    await waitFor(() => expect(change).toHaveBeenCalledExactlyOnceWith(null));
  });

  it('gives the reason instead of the form to a member who may not vote', () => {
    show('none', 'You have not been a member for long enough.');
    expect(screen.getByText('You have not been a member for long enough.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('asks for a wallet on the room’s chain, and passes on what the server says', async () => {
    mockWallets.mockReturnValue([
      { wallet_account_id: WALLET, chain_id: 1, unlink_state: 'active' },
    ]);
    const { unmount } = show('none');
    join();
    expect(await screen.findByRole('alert')).toHaveTextContent(/linked wallet/i);
    expect(change).not.toHaveBeenCalled();
    unmount();
    mockWallets.mockReturnValue([
      { wallet_account_id: WALLET, chain_id: 1337, unlink_state: 'active' },
    ]);
    change.mockRejectedValue(new ApiClientError('conflict', 'That wallet votes already.', 409));
    show('none');
    join();
    expect(await screen.findByRole('alert')).toHaveTextContent('That wallet votes already.');
  });
});
