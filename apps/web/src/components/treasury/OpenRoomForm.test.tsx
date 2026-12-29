// SPDX-License-Identifier: AGPL-3.0-or-later
//
// GL.7 — opening the room on the ledger: the steward names where the money goes
// if the ledger stops, signs the charter the server wrote, and then connects the
// ledger room by the number the signed message gave it.

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkA11y } from '../../test/axe.js';

const DEPLOYMENT = '66666666-6666-4666-8666-666666666666';
const ROOM = '22222222-2222-4222-8222-222222222222';
const ADDRESS = `0x${'cd'.repeat(20)}`;
const EXIT = `0x${'Ee'.repeat(20)}`;

const attach = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  isError: false,
  error: null,
}));
vi.mock('../../lib/queries.js', () => ({
  useKnomosisManifestQuery: () => ({
    data: {
      deployment_id: DEPLOYMENT,
      chain_id: 1337,
      chain_name: 'Local ledger',
      ledger_salt: `0x${'5a'.repeat(32)}`,
      resources: { USDC: '2' },
    },
  }),
  useWalletsQuery: () => ({
    data: {
      items: [
        {
          wallet_account_id: ROOM,
          address_truncated: '0xcdcd…cdcd',
          chain_id: 1337,
          unlink_state: 'active',
        },
      ],
    },
  }),
  useRefreshRoomGovernance: () => () => {},
  useCreateTreasuryMutation: () => attach,
}));
const mockDraft = vi.hoisted(() => vi.fn());
vi.mock('../../lib/treasury-api.js', () => ({ draftRoomAction: mockDraft }));
const mockSubmit = vi.hoisted(() => vi.fn());
vi.mock('../../lib/wallet-api.js', () => ({
  checkKnomosisAction: async () => ({ runs: true, conditions: [] }),
  preflightKnomosisAction: async () => ({ result: 'pass', preflight_token: 'token-1' }),
  submitKnomosisAction: mockSubmit,
}));
const mockSign = vi.hoisted(() => vi.fn());
vi.mock('../../lib/wallet-signing.js', () => ({
  discoverProviders: async () => [{ info: { rdns: 'io.test' }, provider: {} }],
  requestAccount: async () => ADDRESS,
  signTypedData: mockSign,
}));

import { OpenRoomForm } from './OpenRoomForm.js';

const rules = Object.fromEntries(
  ['charter', 'payout'].flatMap((kind) =>
    ['QuorumBps', 'ThresholdBps', 'MinApprovals', 'Window', 'Delay', 'Grace'].map((rule) => [
      kind + rule,
      '2000',
    ]),
  ),
);

const fill = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  mockSign.mockResolvedValue(`0x${'11'.repeat(65)}`);
  mockSubmit.mockResolvedValue({ action_record_id: DEPLOYMENT });
  mockDraft.mockResolvedValue({
    ...rules,
    roomId: ROOM,
    ledgerRoom: '7',
    registrar: '5',
    steward: '4',
    charterHash: `0x${'ab'.repeat(32)}`,
    exitAddress: EXIT.toLowerCase(),
    actor: ADDRESS,
    signer: '4',
    nonce: '0',
    maxCharge: '115220',
    lastTurn: '90',
    deploymentId: DEPLOYMENT,
  });
});

describe('OpenRoomForm (GL.7)', () => {
  it('opens the room, then connects it by its number with exact limits', async () => {
    const { container } = render(<OpenRoomForm roomId={ROOM} deploymentId={DEPLOYMENT} />);
    expect(await checkA11y(container)).toHaveNoViolations();
    fill(/address the money goes to/i, EXIT);
    fireEvent.click(screen.getByRole('button', { name: 'Review and sign' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open the room on the ledger' }));
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
    expect(mockDraft).toHaveBeenCalledExactlyOnceWith(ROOM, {
      action_type: 'room_open',
      deployment_id: DEPLOYMENT,
      actor: ADDRESS,
      proposal_id: null,
      choice: null,
      exit_address: EXIT,
    });
    expect(mockSign.mock.calls[0]?.[0].payload.message).toMatchObject({ room: '7' });

    expect(await screen.findByLabelText(/room number/i)).toHaveValue('7');
    fill(/most in one deposit/i, '0.5');
    fill(/most from one member/i, '1.5');
    fill(/most from everybody/i, '1.1234567'); // USDC has six decimals
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/valid amount/i);
    expect(attach.mutate).not.toHaveBeenCalled();
    fill(/most from everybody/i, '100');
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(attach.mutate).toHaveBeenCalledExactlyOnceWith({
      deployment_id: DEPLOYMENT,
      ledger_room: '7',
      accepted_assets: ['USDC'],
      deposit_limits: {
        per_deposit_max: '500000',
        per_user_per_period: '1500000',
        per_room_per_period: '100000000',
        period_seconds: 2_592_000,
      },
    });
  });

  it('signs nothing when the server names another address for the money', async () => {
    mockDraft.mockResolvedValue({ exitAddress: ADDRESS, roomId: ROOM, actor: ADDRESS });
    render(<OpenRoomForm roomId={ROOM} deploymentId={DEPLOYMENT} />);
    fill(/address the money goes to/i, EXIT);
    fireEvent.click(screen.getByRole('button', { name: 'Review and sign' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be prepared/i);
    expect(mockSign).not.toHaveBeenCalled();
  });
});
