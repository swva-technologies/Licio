// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M.4 — the proposal surface.  A real room's card shows where the ledger has
// the proposal and the exact count (governance counts, never applause), and
// offers only the steps open now: opening the vote, a ballot, putting the
// result into effect, the steward's cancel, a challenge (GL.7).  The create form
// posts the full WS-M draft with an idempotency key.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkA11y } from '../../test/axe.js';

const mockProposals = vi.fn();
const mockCreate = vi.fn();
const mockCreateSim = vi.fn();
const mockChallenge = vi.fn();
const mockTreasuryTab = vi.fn();
const mockWallets = vi.fn();
const mockRefresh = vi.fn();
vi.mock('../../lib/queries.js', () => ({
  useProposalListQuery: () => mockProposals(),
  useTreasuryTabQuery: () => mockTreasuryTab(),
  useKnomosisManifestQuery: () => ({
    data: {
      deployment_id: '66666666-6666-4666-8666-666666666666',
      chain_id: 1337,
      chain_name: 'Local ledger',
      ledger_salt: `0x${'5a'.repeat(32)}`,
      resources: { USDC: '2' },
    },
  }),
  useWalletsQuery: () => mockWallets(),
  useRefreshRoomGovernance: () => mockRefresh,
  useCreateProposalMutation: () => ({ mutateAsync: mockCreate, isPending: false }),
  useCreateSimProposalMutation: () => ({ mutateAsync: mockCreateSim, isPending: false }),
  useFileChallengeMutation: () => ({ mutateAsync: mockChallenge, isPending: false }),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a href="/deals/p1">{children}</a>,
}));
vi.mock('./VoterRegistration.js', () => ({ VoterRegistrationCard: () => null }));

const mockDraft = vi.fn();
vi.mock('../../lib/treasury-api.js', async (original) => ({
  ...(await original<typeof import('../../lib/treasury-api.js')>()),
  draftRoomAction: (...args: unknown[]) => mockDraft(...args),
}));
const mockPreflight = vi.fn();
const mockSubmit = vi.fn();
const mockCheck = vi.fn();
vi.mock('../../lib/wallet-api.js', () => ({
  checkKnomosisAction: (...args: unknown[]) => mockCheck(...args),
  preflightKnomosisAction: (...args: unknown[]) => mockPreflight(...args),
  submitKnomosisAction: (...args: unknown[]) => mockSubmit(...args),
}));
const mockSign = vi.fn();
vi.mock('../../lib/wallet-signing.js', () => ({
  discoverProviders: () => Promise.resolve([{ info: { rdns: 'io.test' }, provider: {} }]),
  requestAccount: () => Promise.resolve(`0x${'cd'.repeat(20)}`),
  signTypedData: (...args: unknown[]) => mockSign(...args),
}));

import { ProposalsPanel } from './ProposalsPanel.js';

const DEPLOYMENT = '66666666-6666-4666-8666-666666666666';
const ADDRESS = `0x${'cd'.repeat(20)}`;
const SIGNATURE = `0x${'11'.repeat(65)}`;

const PRODUCTION_PROPOSAL = {
  proposal_id: '77777777-7777-4777-8777-777777777777',
  room_id: '22222222-2222-4222-8222-222222222222',
  proposer_user_id: null,
  proposal_type: 'capped_grant',
  title: 'Fund the river survey',
  plain_language_summary: 'Pay a hydrologist to survey the river.',
  category: 'grant' as const,
  requested_amount: '1000000',
  asset: 'USDC',
  recipient_ref: `0x${'44'.repeat(20)}`,
  conflict_disclosures: 'None.',
  risk_assessment: 'Low.',
  requested_action: {},
  expected_deliverable: 'A survey report.',
  law_pack_version_id: null,
  opened_elsewhere: false,
  held: false,
  state: 'voting' as const,
  vote: {
    approve: '3',
    reject: '1',
    abstain: '0',
    electorate: '9',
    quorum_bps: '2000',
    threshold_bps: '5000',
    min_approvals: '2',
    confirming: false,
    passing: true,
    voting_ends_at: '2026-07-08T00:00:00.000Z',
    enactable_from: '2026-07-10T00:00:00.000Z',
    enactable_until: '2026-07-24T00:00:00.000Z',
  },
  challenge_state: 'none' as const,
  deliberation_ends_at: '2026-07-02T00:00:00.000Z',
  viewer_conflicted: false,
  created_at: '2026-07-01T00:00:00.000Z',
  enacted_at: null,
};

const SIM_PROPOSAL = {
  proposal_id: '88888888-8888-4888-8888-888888888888',
  room_id: '22222222-2222-4222-8222-222222222222',
  proposer_user_id: null,
  proposal_type: 'capped_grant',
  title: 'Practice proposal',
  plain_language_summary: 'A simulated practice run.',
  requested_amount: null,
  asset: null,
  recipient_ref: null,
  conflict_disclosures: null,
  risk_assessment: 'None.',
  requested_action: {},
  expected_deliverable: 'Practice.',
  preflight_state: 'passed' as const,
  voting_state: 'open' as const,
  challenge_state: 'none' as const,
  execution_state: 'not_executed' as const,
  votes_approve: 1,
  votes_reject: 0,
  votes_abstain: 0,
  executable_after: null,
  simulation_mode: true,
  created_at: '2026-07-01T00:00:00.000Z',
  executed_at: null,
};

/** Show one proposal, open on the ledger, to a member. */
function show(
  overrides: Partial<Record<keyof typeof PRODUCTION_PROPOSAL, unknown>>,
  steward = false,
) {
  mockProposals.mockReturnValue({
    isLoading: false,
    data: { proposals: [{ ...PRODUCTION_PROPOSAL, ...overrides }], budget: null },
  });
  return render(
    <ProposalsPanel roomId={PRODUCTION_PROPOSAL.room_id} joined isRoomSteward={steward} />,
  );
}

const buttons = () => screen.queryAllByRole('button').map((button) => button.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  mockTreasuryTab.mockReturnValue({
    data: {
      treasury: { deployment_id: DEPLOYMENT, treasury_account: '9223372036854775815' },
    },
  });
  mockWallets.mockReturnValue({
    data: {
      items: [
        {
          wallet_account_id: '88888888-8888-4888-8888-888888888888',
          address_truncated: '0xabab…abab',
          chain_id: 1337,
          unlink_state: 'active',
        },
        {
          wallet_account_id: '99999999-9999-4999-8999-999999999999',
          address_truncated: '0xcdcd…cdcd',
          chain_id: 1337,
          unlink_state: 'active',
        },
      ],
    },
  });
  mockDraft.mockResolvedValue({
    roomId: PRODUCTION_PROPOSAL.room_id,
    proposalId: PRODUCTION_PROPOSAL.proposal_id,
    ledgerProposal: '12',
    choice: 'approve',
    actor: ADDRESS,
    signer: '4',
    nonce: '3',
    maxCharge: '115220',
    lastTurn: '90',
    deploymentId: DEPLOYMENT,
  });
  mockSign.mockResolvedValue(SIGNATURE);
  mockPreflight.mockResolvedValue({ result: 'pass', preflight_token: 'token-1' });
  mockCheck.mockResolvedValue({ runs: true, conditions: [] });
  mockSubmit.mockResolvedValue({ action_record_id: DEPLOYMENT });
});

describe('ProposalsPanel (WS-M.4)', () => {
  it('shows a reader where the vote stands and its rule, with nothing to sign', async () => {
    mockProposals.mockReturnValue({
      isLoading: false,
      data: { proposals: [PRODUCTION_PROPOSAL], budget: null },
    });
    const { container } = render(
      <ProposalsPanel roomId="r1" joined={false} isRoomSteward={false} />,
    );
    expect(screen.getByText('Fund the river survey')).toBeInTheDocument();
    expect(screen.getByText('Voting')).toBeInTheDocument();
    expect(
      screen.getByText(
        /approve 3, reject 1, abstain 0, of 9 voters.*20%.*50% approval.*ends about/i,
      ),
    ).toBeInTheDocument();
    expect(buttons()).toEqual([]);
    expect(await checkA11y(container)).toHaveNoViolations();
  });

  it.each([
    ['deliberating', []],
    ['ready', ['Open the vote']],
    ['voting', ['Vote approve', 'Vote reject', 'Abstain', 'Cancel the proposal']],
    ['waiting', ['Cancel the proposal', 'Challenge']],
    ['enactable', ['Put into effect', 'Cancel the proposal', 'Challenge']],
    ['unavailable', []],
    ['rejected', []],
    ['lapsed', []],
    ['enacted', []],
    ['cancelled', []],
  ])('offers the steward what can be done while it is %s', (state, offered) => {
    show({ state }, true);
    expect(buttons()).toEqual(['Open a proposal', ...offered]);
  });

  it('marks a vote that Ethereum can still take back', () => {
    show({ vote: { ...PRODUCTION_PROPOSAL.vote, confirming: true } });
    expect(screen.getByText('Confirming on Ethereum')).toBeInTheDocument();
  });

  it('gives nobody but the steward the cancel, and nobody that of the steward’s own seat', () => {
    show({ state: 'waiting' }).unmount();
    expect(screen.queryByText('Cancel the proposal')).not.toBeInTheDocument();
    show({ state: 'waiting' });
    expect(buttons()).toEqual(['Open a proposal', 'Challenge']);
    show({ state: 'waiting', proposal_type: 'steward_rotation' }, true);
    expect(buttons()).not.toContain('Cancel the proposal');
  });

  it('gives no ballot to a member with an interest, and says why', () => {
    show({ viewer_conflicted: true });
    expect(buttons()).toEqual(['Open a proposal']);
    expect(screen.getByText(/you have no vote here/i)).toBeInTheDocument();
  });

  it('says when a vote was opened outside Licio', () => {
    show({ opened_elsewhere: true });
    expect(screen.getByText(/none of Licio’s checks were made/i)).toBeInTheDocument();
  });

  it('marks simulated proposals distinctly (practice, read-only here)', () => {
    mockProposals.mockReturnValue({
      isLoading: false,
      data: { proposals: [SIM_PROPOSAL], budget: null },
    });
    render(<ProposalsPanel roomId="r1" joined isRoomSteward={false} />);
    expect(screen.getByText('simulation')).toBeInTheDocument();
    expect(screen.getByText('Practice proposal')).toBeInTheDocument();
  });

  it('posts the full production draft with an idempotency key', async () => {
    mockProposals.mockReturnValue({ isLoading: false, data: { proposals: [], budget: null } });
    mockCreate.mockResolvedValue(PRODUCTION_PROPOSAL);
    render(<ProposalsPanel roomId="r1" joined isRoomSteward={false} />);
    fireEvent.click(screen.getByRole('button', { name: /open a proposal/i }));
    fireEvent.change(screen.getByLabelText(/^title/i), {
      target: { value: 'Fund the river survey' },
    });
    fireEvent.change(screen.getByLabelText(/plain-language summary/i), {
      target: { value: 'Pay a hydrologist.' },
    });
    fireEvent.change(screen.getByLabelText(/risk assessment/i), { target: { value: 'Low.' } });
    fireEvent.change(screen.getByLabelText(/expected deliverable/i), {
      target: { value: 'A report.' },
    });
    fireEvent.change(screen.getByLabelText(/amount \(minor units\)/i), {
      target: { value: '1000000' },
    });
    fireEvent.change(screen.getByLabelText(/^asset/i), { target: { value: 'USDC' } });
    fireEvent.change(screen.getByLabelText(/recipient’s wallet address/i), {
      target: { value: PRODUCTION_PROPOSAL.recipient_ref },
    });
    fireEvent.change(screen.getByLabelText(/conflict-of-interest/i), {
      target: { value: 'None.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^open proposal$/i }));
    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          proposal_type: 'capped_grant',
          title: 'Fund the river survey',
          requested_amount: '1000000',
          asset: 'USDC',
          recipient_ref: PRODUCTION_PROPOSAL.recipient_ref,
          conflict_disclosures: 'None.',
          // The classifier-allowlisted kind rides automatically (PR #144 review:
          // an empty requested_action is rejected server-side as unclassifiable).
          requested_action: { kind: 'grant' },
          idempotency_key: expect.stringMatching(/^[0-9a-f-]{36}$/),
        }),
      ),
    );
  });

  it('proposes a grant whose money is held until the work is delivered', async () => {
    mockProposals.mockReturnValue({ isLoading: false, data: { proposals: [], budget: null } });
    mockCreate.mockResolvedValue(PRODUCTION_PROPOSAL);
    const { container } = render(<ProposalsPanel roomId="r1" joined isRoomSteward={false} />);
    fireEvent.click(screen.getByRole('button', { name: /open a proposal/i }));
    const fill = (label: RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fill(/^title/i, 'Fund the river survey');
    fill(/plain-language summary/i, 'Pay a hydrologist.');
    fill(/risk assessment/i, 'Low.');
    fill(/expected deliverable/i, 'A report.');
    fill(/amount \(minor units\)/i, '1000000');
    fill(/^asset/i, 'USDC');
    fill(/recipient’s wallet address/i, PRODUCTION_PROPOSAL.recipient_ref);
    fill(/conflict-of-interest/i, 'None.');
    fireEvent.click(screen.getByRole('checkbox', { name: /hold the money/i }));
    const open = screen.getByRole('button', { name: /^open proposal$/i });
    expect(open).toHaveAttribute('aria-disabled', 'true');
    fill(/delivered and checked by/i, '2026-09-01T12:00');
    fill(/what the payee gets/i, '900000');
    expect(open).toHaveAttribute('aria-disabled', 'true');
    fill(/what must be true/i, 'The report has the data.\n\n It names its author. ');
    expect(await checkA11y(container)).toHaveNoViolations();
    fireEvent.click(open);
    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          requested_action: {
            kind: 'grant',
            held: {
              deliver_by: new Date('2026-09-01T12:00').toISOString(),
              fallback_share: '900000',
              checks: ['The report has the data.', 'It names its author.'],
            },
          },
        }),
      ),
    );
  });

  it('opens a held grant as a deal, and links to it', async () => {
    show({ held: true, state: 'ready', vote: null });
    expect(screen.getByRole('link', { name: 'Terms and progress' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /open the vote/i }));
    await waitFor(() =>
      expect(mockDraft).toHaveBeenCalledExactlyOnceWith(
        PRODUCTION_PROPOSAL.room_id,
        expect.objectContaining({ action_type: 'deal_proposal' }),
      ),
    );
  });

  it('says what a proposal costs before it is opened, where the room charges', () => {
    mockProposals.mockReturnValue({
      isLoading: false,
      data: { proposals: [], budget: { cost: 5, available_units: 10 } },
    });
    render(<ProposalsPanel roomId="r1" joined isRoomSteward={false} />);
    fireEvent.click(screen.getByRole('button', { name: /open a proposal/i }));
    expect(screen.getByText(/uses 5 of your 10 action units/i)).toBeInTheDocument();
  });

  it('replays the SAME idempotency key when a create retry follows a failure (W7 review)', async () => {
    mockProposals.mockReturnValue({ isLoading: false, data: { proposals: [], budget: null } });
    const { ApiClientError } = await import('../../lib/api.js');
    // First submit: the create dies after the server may have published.
    mockCreate.mockRejectedValueOnce(new ApiClientError('network', 'Connection lost.', 503));
    render(<ProposalsPanel roomId="r1" joined isRoomSteward={false} />);
    fireEvent.click(screen.getByRole('button', { name: /open a proposal/i }));
    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: 'Fund the survey' } });
    fireEvent.change(screen.getByLabelText(/plain-language summary/i), {
      target: { value: 'Pay a hydrologist.' },
    });
    fireEvent.change(screen.getByLabelText(/risk assessment/i), { target: { value: 'Low.' } });
    fireEvent.change(screen.getByLabelText(/expected deliverable/i), {
      target: { value: 'A report.' },
    });
    fireEvent.change(screen.getByLabelText(/amount \(minor units\)/i), {
      target: { value: '1000000' },
    });
    fireEvent.change(screen.getByLabelText(/^asset/i), { target: { value: 'USDC' } });
    fireEvent.change(screen.getByLabelText(/recipient’s wallet address/i), {
      target: { value: PRODUCTION_PROPOSAL.recipient_ref },
    });
    fireEvent.change(screen.getByLabelText(/conflict-of-interest/i), {
      target: { value: 'None.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^open proposal$/i }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    // The retry must carry the SAME key — a fresh one would publish a second
    // proposal when the first create actually landed.
    mockCreate.mockResolvedValueOnce(PRODUCTION_PROPOSAL);
    fireEvent.click(screen.getByRole('button', { name: /^open proposal$/i }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(2));
    const drafts = mockCreate.mock.calls.map((call) => call[0] as { idempotency_key: string });
    expect(drafts[1]?.idempotency_key).toBe(drafts[0]?.idempotency_key);
  });

  it('law-pack upgrades require the target pack id and send its action payload', async () => {
    mockProposals.mockReturnValue({ isLoading: false, data: { proposals: [], budget: null } });
    mockCreate.mockResolvedValue(PRODUCTION_PROPOSAL);
    render(<ProposalsPanel roomId="r1" joined isRoomSteward={false} />);
    fireEvent.click(screen.getByRole('button', { name: /open a proposal/i }));
    // The house Select is a combobox trigger + listbox options.
    fireEvent.click(screen.getByRole('combobox', { name: /proposal type/i }));
    fireEvent.click(screen.getByRole('option', { name: /law pack upgrade/i }));
    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: 'Adopt pack v2' } });
    fireEvent.change(screen.getByLabelText(/plain-language summary/i), {
      target: { value: 'Move to the audited pack.' },
    });
    fireEvent.change(screen.getByLabelText(/risk assessment/i), { target: { value: 'Low.' } });
    fireEvent.change(screen.getByLabelText(/expected deliverable/i), {
      target: { value: 'Adoption.' },
    });
    // Incomplete without the law-pack id…
    expect(screen.getByRole('button', { name: /^open proposal$/i })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.change(screen.getByLabelText(/registered law-pack id/i), {
      target: { value: '55555555-5555-4555-8555-555555555555' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^open proposal$/i }));
    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          proposal_type: 'law_pack_upgrade',
          requested_action: {
            kind: 'law_pack_upgrade',
            law_pack_id: '55555555-5555-4555-8555-555555555555',
          },
        }),
      ),
    );
  });

  it('charter updates collect the eight voted sections into the action payload', async () => {
    mockProposals.mockReturnValue({ isLoading: false, data: { proposals: [], budget: null } });
    mockCreate.mockResolvedValue(PRODUCTION_PROPOSAL);
    render(<ProposalsPanel roomId="r1" joined isRoomSteward={false} />);
    fireEvent.click(screen.getByRole('button', { name: /open a proposal/i }));
    fireEvent.click(screen.getByRole('combobox', { name: /proposal type/i }));
    fireEvent.click(screen.getByRole('option', { name: /charter update/i }));
    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: 'New charter' } });
    fireEvent.change(screen.getByLabelText(/plain-language summary/i), {
      target: { value: 'A clearer charter.' },
    });
    fireEvent.change(screen.getByLabelText(/risk assessment/i), { target: { value: 'Low.' } });
    fireEvent.change(screen.getByLabelText(/expected deliverable/i), {
      target: { value: 'Charter v2.' },
    });
    const TEXT = 'This section is written in plain language for every member.';
    for (const section of [
      'purpose',
      'decision making',
      'fund management',
      'member rights',
      'dispute resolution',
      'amendment process',
      'safety override acknowledgment',
      'appeals path',
    ]) {
      fireEvent.change(screen.getByLabelText(new RegExp(`charter — ${section}`, 'i')), {
        target: { value: TEXT },
      });
    }
    fireEvent.click(screen.getByRole('button', { name: /^open proposal$/i }));
    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          proposal_type: 'charter_update',
          requested_action: expect.objectContaining({
            kind: 'charter_update',
            sections: expect.objectContaining({ purpose: TEXT, appeals_path: TEXT }),
          }),
        }),
      ),
    );
  });

  it('shows an honest empty state when the room has no proposals', () => {
    mockProposals.mockReturnValue({ isLoading: false, data: { proposals: [], budget: null } });
    render(<ProposalsPanel roomId="r1" joined={false} isRoomSteward={false} />);
    expect(screen.getByText(/no proposals yet/i)).toBeInTheDocument();
  });

  it('takes a ballot from the preview through the wallet to the ledger', async () => {
    show({});
    fireEvent.click(screen.getByRole('button', { name: 'Vote approve' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Vote to approve' }));
    expect(await screen.findByText(/shows here in a moment/i)).toBeInTheDocument();

    expect(mockDraft).toHaveBeenCalledExactlyOnceWith(PRODUCTION_PROPOSAL.room_id, {
      action_type: 'proposal_vote',
      deployment_id: DEPLOYMENT,
      actor: ADDRESS,
      proposal_id: PRODUCTION_PROPOSAL.proposal_id,
      choice: 'approve',
      exit_address: null,
    });
    expect(mockSign.mock.calls[0]?.[0]).toMatchObject({
      address: ADDRESS,
      payload: { message: { room: '7', proposal: '12', choice: 'approve', nonce: '3' } },
    });
    expect(mockSubmit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        action_type: 'proposal_vote',
        wallet_account_id: '99999999-9999-4999-8999-999999999999',
        preflight_token: 'token-1',
        signature: SIGNATURE,
      }),
    );
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it('signs nothing when the server writes another ballot than the one asked for', async () => {
    show({});
    fireEvent.click(screen.getByRole('button', { name: 'Vote reject' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be prepared/i);
    expect(mockSign).not.toHaveBeenCalled();
  });

  it('says why the server or the ledger refuses', async () => {
    const { ApiClientError } = await import('../../lib/api.js');
    show({});
    const vote = () => fireEvent.click(screen.getByRole('button', { name: 'Vote approve' }));
    mockDraft.mockRejectedValueOnce(new ApiClientError('conflict', 'You are not a voter.', 409));
    vote();
    expect(await screen.findByRole('alert')).toHaveTextContent('You are not a voter.');
    mockPreflight.mockResolvedValueOnce({ result: 'fail', human_message: 'Voting is over.' });
    vote();
    fireEvent.click(await screen.findByRole('button', { name: 'Vote to approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Voting is over.');
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('never opens the wallet for what the ledger would refuse', async () => {
    const refusal = {
      runs: false,
      conditions: [
        { name: 'notVoted', text: 'You vote once.', holds: false, values: [], change: [] },
      ],
    };
    show({});
    const vote = () => fireEvent.click(screen.getByRole('button', { name: 'Vote approve' }));
    // Refused from the start: the preview says why, and cannot be signed.
    mockCheck.mockResolvedValueOnce(refusal);
    vote();
    expect(await screen.findByRole('alert')).toHaveTextContent('You vote once.');
    expect(screen.getByRole('button', { name: 'Vote to approve' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    // Refused only by the time it is signed.
    vote();
    const sign = await screen.findByRole('button', { name: 'Vote to approve' });
    mockCheck.mockResolvedValueOnce(refusal);
    fireEvent.click(sign);
    expect(await screen.findByText('You vote once.')).toBeInTheDocument();
    expect(screen.getByText(/nothing was signed/i)).toBeInTheDocument();
    expect(mockSign).not.toHaveBeenCalled();
    expect(mockCheck.mock.calls[0]?.[0]).toMatchObject({ action_type: 'proposal_vote' });
    expect(mockCheck.mock.calls[0]?.[0]).not.toHaveProperty('signature');
  });

  it('explains a missing wallet instead of asking for a message', async () => {
    mockWallets.mockReturnValue({ data: { items: [] } });
    show({});
    fireEvent.click(screen.getByRole('button', { name: 'Vote approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/linked wallet/i);
    expect(mockDraft).not.toHaveBeenCalled();
  });

  it('asks for a linked account when the browser has another one selected', async () => {
    mockWallets.mockReturnValue({
      data: {
        items: [
          {
            wallet_account_id: '88888888-8888-4888-8888-888888888888',
            address_truncated: '0xabab…abab',
            chain_id: 1337,
            unlink_state: 'active',
          },
        ],
      },
    });
    show({});
    fireEvent.click(screen.getByRole('button', { name: 'Vote approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not one you have linked/i);
    expect(mockDraft).not.toHaveBeenCalled();
  });

  it('gives the reason of a ballot the ledger declined, and starts anew after it', async () => {
    mockSubmit.mockResolvedValueOnce({
      action_record_id: '66666666-6666-4666-8666-666666666666',
      submission_state: 'failed',
      reason_code: 'POLICY_CONFLICT',
      human_message: 'This account has voted already.',
    });
    show({});
    const vote = () => fireEvent.click(screen.getByRole('button', { name: 'Vote approve' }));
    vote();
    fireEvent.click(await screen.findByRole('button', { name: 'Vote to approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This account has voted already.');
    expect(screen.queryByText(/shows here in a moment/i)).not.toBeInTheDocument();
    vote();
    fireEvent.click(await screen.findByRole('button', { name: 'Vote to approve' }));
    expect(await screen.findByText(/shows here in a moment/i)).toBeInTheDocument();
    const keys = mockSubmit.mock.calls.map(([sent]) => sent.idempotency_key);
    expect(new Set(keys).size).toBe(2);
  });

  it('sends nothing when the wallet does not sign', async () => {
    mockSign.mockResolvedValue(null);
    show({});
    fireEvent.click(screen.getByRole('button', { name: 'Vote approve' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Vote to approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/did not sign/i);
    expect(mockPreflight).not.toHaveBeenCalled();
  });

  it('files a challenge with its type and description', async () => {
    mockChallenge.mockResolvedValue({ challenge_id: '44444444-4444-4444-8444-444444444444' });
    show({ state: 'waiting' });
    fireEvent.click(screen.getByRole('button', { name: /^challenge$/i }));
    fireEvent.change(screen.getByLabelText(/what is wrong with this proposal/i), {
      target: { value: 'The quorum math is off.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /file challenge/i }));
    await waitFor(() =>
      expect(mockChallenge).toHaveBeenCalledWith({
        proposalId: PRODUCTION_PROPOSAL.proposal_id,
        request: expect.objectContaining({
          description: 'The quorum math is off.',
          evidence_refs: [],
        }),
      }),
    );
    expect(await screen.findByText(/challenge filed for review/i)).toBeInTheDocument();
  });
});
