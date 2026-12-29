// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A held grant's page: each reader gets the steps the server says they can take,
// an offer is made only after the file it names is stored, and the other side's
// offer stays covered until the reader has made one.
import type { DealView } from '@licio/shared';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../lib/api.js';
import { checkA11y } from '../../test/axe.js';

const DEPLOYMENT = '66666666-6666-4666-8666-666666666666';
const PROPOSAL = '77777777-7777-4777-8777-777777777777';
const ROOM = '22222222-2222-4222-8222-222222222222';
const ADDRESS = `0x${'cd'.repeat(20)}`;

const saveFile = vi.fn();
const refresh = vi.fn();
const reply = vi.fn();
vi.mock('../../lib/queries.js', () => ({
  useDealFileMutation: () => ({ mutateAsync: saveFile, isPending: false }),
  useDealReplyMutation: () => ({ mutate: reply, isPending: false, isError: false }),
  useRefreshDeals: () => refresh,
  useRefreshRoomGovernance: () => vi.fn(),
  useKnomosisManifestQuery: () => ({
    data: {
      deployment_id: '66666666-6666-4666-8666-666666666666',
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
          wallet_account_id: '99999999-9999-4999-8999-999999999999',
          address_truncated: '0xcdcd…cdcd',
          chain_id: 1337,
          unlink_state: 'active',
        },
      ],
    },
  }),
}));
const draft = vi.fn();
vi.mock('../../lib/deals-api.js', () => ({
  draftDealStep: (...args: unknown[]) => draft(...args),
}));
const submit = vi.fn();
vi.mock('../../lib/wallet-api.js', () => ({
  checkKnomosisAction: async () => ({ runs: true, conditions: [] }),
  preflightKnomosisAction: async () => ({ result: 'pass', preflight_token: 'token-1' }),
  submitKnomosisAction: (...args: unknown[]) => submit(...args),
}));
const sign = vi.fn();
vi.mock('../../lib/wallet-signing.js', () => ({
  discoverProviders: async () => [{ info: { rdns: 'io.test' }, provider: {} }],
  requestAccount: async () => `0x${'cd'.repeat(20)}`,
  signTypedData: (...args: unknown[]) => sign(...args),
}));

import { DealPanel } from './DealPanel.js';

const DEAL: DealView = {
  proposal_id: PROPOSAL,
  room_id: ROOM,
  deployment_id: DEPLOYMENT,
  treasury_account: '9223372036854775815',
  title: 'Fund the river survey',
  plain_language_summary: 'Pay a hydrologist to survey the river.',
  expected_deliverable: 'A survey report.',
  checks: ['The report has the data of all six sites.'],
  asset: 'USDC',
  amount: '1000000000',
  fallback_share: '900000000',
  contest_before: '2026-09-01T12:00:00.000Z',
  stage: 'running',
  on_appeal: false,
  stage_ends_at: '2026-09-01T12:00:00.000Z',
  confirming: false,
  viewer: null,
  steps: [],
  offers: { payer: null, payee: null },
  ruling: null,
  appeal: null,
  ruling_hidden: false,
  reasons: [],
  can_reply: false,
  deposit: '100000000',
  juror_pay: '20000000',
  bond: '140000000',
  closing: null,
  gives_up: null,
  result: null,
  files: [],
  pool_warnings: ['small', 'private'],
};
const FILE = { body: 'The report has no data.', summary: null, filed: true, reply: null };

const show = (deal: Partial<DealView>) => render(<DealPanel deal={{ ...DEAL, ...deal }} />);
/** The message the server writes, with what the step adds to it. */
const drafted = (fields: Record<string, string>) =>
  draft.mockResolvedValue({
    roomId: ROOM,
    proposalId: PROPOSAL,
    ledgerProposal: '12',
    actor: ADDRESS,
    signer: '4',
    nonce: '3',
    maxCharge: '115220',
    lastTurn: '90',
    deploymentId: DEPLOYMENT,
    ...fields,
  });

beforeEach(() => {
  vi.clearAllMocks();
  saveFile.mockResolvedValue(DEAL);
  sign.mockResolvedValue(`0x${'11'.repeat(65)}`);
  submit.mockResolvedValue({ action_record_id: DEPLOYMENT });
});

describe('DealPanel', () => {
  it('shows a reader the terms and nothing to sign', async () => {
    const { container } = show({ confirming: true });
    expect(await checkA11y(container)).toHaveNoViolations();
    expect(screen.getByText('Work in progress')).toBeInTheDocument();
    expect(screen.getByText(/the grant is 1000 USDC/i)).toBeInTheDocument();
    expect(screen.getByText('Confirming on Ethereum')).toBeInTheDocument();
    expect(screen.getByText(/pool of jurors is small/i)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('stores the file before it makes the offer that names it', async () => {
    const { container } = show({ viewer: 'payee', steps: ['deal_offer'] });
    expect(await checkA11y(container)).toHaveNoViolations();
    expect(screen.getByText(/deposit of 100 USDC/i)).toBeInTheDocument();
    const share = screen.getByLabelText(/what the payee should get/i);
    const file = screen.getByLabelText(/what the jurors should know/i);
    const offer = screen.getByRole('button', { name: 'File your offer' });
    fireEvent.change(file, { target: { value: ' The work is done. ' } });
    fireEvent.change(share, { target: { value: '1000.01' } });
    expect(offer).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(/from 0 to 1000 USDC/i)).toBeInTheDocument();
    fireEvent.change(share, { target: { value: '950.5' } });
    drafted({
      payeeShare: '950500000',
      file: `0x${'ab'.repeat(32)}`,
      asset: 'USDC',
      deposit: DEAL.deposit,
    });
    fireEvent.click(offer);
    await waitFor(() =>
      expect(draft).toHaveBeenCalledExactlyOnceWith(PROPOSAL, {
        action_type: 'deal_offer',
        actor: ADDRESS,
        payee_share: '950500000',
        choice: null,
        reasons: null,
      }),
    );
    expect(saveFile).toHaveBeenCalledExactlyOnceWith('The work is done.');
    expect(saveFile.mock.invocationCallOrder[0]).toBeLessThan(
      draft.mock.invocationCallOrder[0] as number,
    );
    const confirm = await screen.findByRole('button', { name: 'File your offer' });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(submit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ action_type: 'deal_offer', preflight_token: 'token-1' }),
      ),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  });

  it('offers nothing at all as an offer, and makes none when the file is not stored', async () => {
    saveFile.mockRejectedValue(new ApiClientError('conflict', 'The file is fixed now.', 409));
    show({ viewer: 'payer', steps: ['deal_offer'] });
    fireEvent.change(screen.getByLabelText(/what the payee should get/i), {
      target: { value: '0' },
    });
    fireEvent.change(screen.getByLabelText(/what the jurors should know/i), {
      target: { value: 'Nothing came.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'File your offer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The file is fixed now.');
    expect(draft).not.toHaveBeenCalled();
  });

  it('covers the other side’s offer until the reader has made one', () => {
    const offers = { payer: '250000000', payee: null };
    const { container, rerender } = show({
      viewer: 'payee',
      stage: 'answering',
      steps: ['deal_offer', 'deal_close'],
      offers,
      gives_up: { to_payer: '850000000', to_payee: '250000000', to_appellant: '0' },
    });
    const line = () => screen.getByText('Offers that the payee gets 250 USDC.');
    expect(line().closest('details')).not.toBeNull();
    expect(container.querySelector('details[open]')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Agree to the other side’s offer' }),
    ).toBeInTheDocument();
    rerender(<DealPanel deal={{ ...DEAL, viewer: null, stage: 'answering', offers }} />);
    expect(line().closest('details')).toBeNull();
  });

  it('says how a jury decided and why, but not to who decides the appeal', async () => {
    const decided = {
      ruling: { winner: 'payee', for_payee: 2, for_payer: 1 } as DealView['ruling'],
      reasons: [
        { on_appeal: false, choice: 'payee' as const, text: 'It was all there.' },
        { on_appeal: false, choice: 'payer' as const, text: 'It was late.' },
      ],
    };
    const { rerender } = show({ stage: 'ruled', ...decided });
    expect(screen.getByText(/picked the payee’s offer, by 2 to 1/)).toBeInTheDocument();
    expect(screen.getByText('For the payee’s offer: It was all there.')).toBeInTheDocument();
    expect(screen.getByText('For the room’s offer: It was late.')).toBeInTheDocument();
    rerender(
      <DealPanel deal={{ ...DEAL, stage: 'voting', on_appeal: true, ruling_hidden: true }} />,
    );
    expect(screen.getByText(/another jury decided this before/i)).toBeInTheDocument();
  });

  it('lets a side answer the other’s file once', async () => {
    const files = [
      { side: 'payer' as const, ...FILE, reply: 'The annex is empty.' },
      { side: 'payee' as const, ...FILE },
    ];
    const offers = { payer: '250000000', payee: '950000000' };
    const { container } = show({
      viewer: 'payee',
      stage: 'drawing',
      can_reply: true,
      offers,
      files,
    });
    expect(await checkA11y(container)).toHaveNoViolations();
    expect(screen.getByText(/The annex is empty\./)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/answer the other side/i, { selector: 'textarea' }), {
      target: { value: ' It is not. ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send your answer' }));
    expect(reply).toHaveBeenCalledExactlyOnceWith('It is not.');
  });

  it('lets a juror read both files and pick an offer', async () => {
    const { container } = show({
      viewer: 'juror',
      stage: 'voting',
      steps: ['deal_ballot'],
      offers: { payer: '250000000', payee: '950000000' },
      files: [
        { side: 'payer', ...FILE, summary: 'No data in the report.' },
        { side: 'payee', ...FILE, body: 'The data are in the annex.' },
      ],
    });
    expect(await checkA11y(container)).toHaveNoViolations();
    expect(screen.getByText('No data in the report.')).toBeInTheDocument();
    expect(screen.getByText('The report has no data.')).toBeInTheDocument();
    expect(screen.getByText(/shortened by a machine/i)).toBeInTheDocument();
    drafted({
      pool: '1',
      onAppeal: 'false',
      seat: '1',
      place: '5',
      period: '9',
      random: '77',
      choice: 'payee',
      asset: 'USDC',
      pay: DEAL.juror_pay,
    });
    const vote = screen.getByRole('region', { name: 'Your vote as a juror' });
    // No vote without a reason.
    fireEvent.click(within(vote).getByRole('button', { name: /the payee’s offer: 950 USDC/i }));
    expect(draft).not.toHaveBeenCalled();
    const reasons = 'The data are in the annex, which is what was agreed.';
    fireEvent.change(within(vote).getByLabelText(/^why/i), { target: { value: reasons } });
    fireEvent.click(within(vote).getByRole('button', { name: /the payee’s offer: 950 USDC/i }));
    expect(
      await screen.findByRole('button', { name: 'Vote for the payee’s offer' }),
    ).toBeInTheDocument();
    expect(draft).toHaveBeenCalledExactlyOnceWith(
      PROPOSAL,
      expect.objectContaining({ action_type: 'deal_ballot', choice: 'payee', reasons }),
    );
  });

  it('signs no ballot for the other side than the one picked', async () => {
    show({
      viewer: 'juror',
      stage: 'voting',
      steps: ['deal_ballot'],
      offers: { payer: '250000000', payee: '950000000' },
    });
    drafted({ choice: 'payee' });
    const reasons = 'The report has no data, so half of it is owed.';
    fireEvent.change(screen.getByLabelText(/^why/i), { target: { value: reasons } });
    fireEvent.click(screen.getByRole('button', { name: /the room’s offer/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be prepared/i);
    expect(sign).not.toHaveBeenCalled();
  });

  it('shows the rulings, and what an appeal costs', () => {
    show({
      viewer: 'payer',
      stage: 'ruled',
      steps: ['deal_appeal'],
      offers: { payer: '250000000', payee: '950000000' },
      ruling: { winner: 'payee', for_payer: 1, for_payee: 2 },
    });
    expect(screen.getByText('The jury picked the payee’s offer, by 2 to 1.')).toBeInTheDocument();
    expect(screen.getByText(/bond of 140 USDC, whoever wins/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Appeal' })).toBeInTheDocument();
  });

  it.each([
    ['payer', 'open', 'Take the grant back'],
    ['payee', 'open', 'Decline the grant'],
    ['payer', 'running', 'Pay the grant in full'],
    ['payee', 'running', 'Give up the grant'],
  ] as const)('names what the %s does by closing it while %s', (viewer, stage, name) => {
    show({
      viewer,
      stage,
      steps: ['deal_close'],
      gives_up: { to_payer: '100000000', to_payee: DEAL.amount, to_appellant: '0' },
    });
    expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(
      screen.getByText(/^The payee gets 1000 USDC and 100 USDC goes back/),
    ).toBeInTheDocument();
  });

  it('pays out a final result, and keeps it once it is closed', () => {
    const payment = { to_payer: '750000000', to_payee: '250000000', to_appellant: '0' };
    const appeal = { winner: 'payer', for_payer: 5, for_payee: 2 } as const;
    const { rerender } = show({
      stage: 'final',
      on_appeal: true,
      steps: ['deal_close'],
      ruling: { winner: 'payee', for_payer: 1, for_payee: 2 },
      appeal,
      closing: payment,
    });
    expect(screen.getByRole('button', { name: 'Pay it out' })).toBeInTheDocument();
    expect(
      screen.getByText('The jury on appeal picked the room’s offer, by 5 to 2.'),
    ).toBeInTheDocument();
    rerender(<DealPanel deal={{ ...DEAL, stage: 'closed', result: payment }} />);
    expect(
      screen.getByText('The payee got 250 USDC, and 750 USDC went back to the room.'),
    ).toBeInTheDocument();
  });

  it('tells the payee what accepting means', async () => {
    show({ viewer: 'payee', stage: 'open', steps: ['deal_accept'] });
    expect(screen.getByText(/you agree that jurors decide/i)).toBeInTheDocument();
    drafted({});
    fireEvent.click(screen.getByRole('button', { name: 'Accept the grant' }));
    expect(
      await screen.findByRole('button', { name: 'Accept the grant and its terms' }),
    ).toBeInTheDocument();
  });
});
