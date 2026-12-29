// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M.4 — the mode-aware proposal surface.  Simulated rooms keep the practice
// lifecycle (rendered read-only here; the sim surfaces own their votes).  In a
// real-asset room a proposal is written and discussed on Licio, and its vote is
// on the ledger (GL.7): a registered voter opens it, voters sign their ballots,
// and once it has passed any member puts it into effect.  Every count shown is a
// governance tally — no applause primitives.

import {
  CHARTER_SECTIONS,
  type GovernanceProposal,
  heldGrantSchema,
  LEDGER_VOTE_CHOICES,
  PROPOSAL_CHALLENGE_TYPES,
  PROPOSAL_TYPES,
  type ProductionProposal,
  type ProductionProposalState,
  type ProposalBudget,
  type RoomActionType,
} from '@licio/shared';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useT } from '../../i18n/index.js';
import { ApiClientError } from '../../lib/api.js';
import {
  useCreateProposalMutation,
  useCreateSimProposalMutation,
  useFileChallengeMutation,
  useProposalListQuery,
  useTreasuryTabQuery,
} from '../../lib/queries.js';
import { isProductionProposal, isSimTreasury } from '../../lib/treasury-api.js';
import { Badge } from '../ui/Badge/index.js';
import { Button } from '../ui/Button/index.js';
import { Checkbox } from '../ui/Checkbox/index.js';
import { EmptyState } from '../ui/EmptyState/index.js';
import { ErrorState } from '../ui/ErrorState/index.js';
import { Input } from '../ui/Input/index.js';
import { LoadingState } from '../ui/LoadingState/index.js';
import { Select } from '../ui/Select/index.js';
import { TextArea } from '../ui/TextArea/index.js';
import { type LedgerRoomContext, useRoomAction } from './useRoomAction.js';
import { VoterRegistrationCard } from './VoterRegistration.js';

/** Spend-bearing types mirror the server's PAYOUT_CATEGORY map (UI hint only —
 *  the server is authoritative and rejects a mismatch). */
const SPEND_TYPES: ReadonlySet<string> = new Set(['capped_grant', 'bounty']);

/** The server's fail-closed classifier requires an ALLOWLISTED
 *  `requested_action.kind` per proposal type (WS-M.1.2d) — an empty action is
 *  rejected as `unclassifiable_action` before the proposal exists. */
const ACTION_KIND_FOR_TYPE: Readonly<Record<string, string>> = {
  capped_grant: 'grant',
  bounty: 'bounty',
  charter_update: 'charter_update',
  steward_rotation: 'steward_rotation',
  law_pack_upgrade: 'law_pack_upgrade',
  treasury_policy_update: 'law_pack_upgrade',
};

/** Types whose execution adopts a registered law-pack by id. */
const LAW_PACK_TYPES: ReadonlySet<string> = new Set(['law_pack_upgrade', 'treasury_policy_update']);

type Tone = 'success' | 'warning' | 'error' | 'info' | 'neutral';

const STATE_TONE: Readonly<Record<ProductionProposalState, Tone>> = {
  deliberating: 'info',
  ready: 'info',
  unavailable: 'warning',
  voting: 'info',
  rejected: 'error',
  waiting: 'success',
  enactable: 'success',
  lapsed: 'neutral',
  enacted: 'success',
  cancelled: 'neutral',
};

const STATE_LABEL: Readonly<Record<ProductionProposalState, string>> = {
  deliberating: 'In discussion',
  ready: 'Ready for a vote',
  unavailable: 'Ledger unavailable',
  voting: 'Voting',
  rejected: 'Not passed',
  waiting: 'Passed, waiting',
  enactable: 'Passed, can be enacted',
  lapsed: 'Passed, not enacted in time',
  enacted: 'Enacted',
  cancelled: 'Cancelled',
};

/** Each type's two actions on the ledger: open its vote, and enact it. */
function ledgerActions(
  type: string,
  held: boolean,
): { open: RoomActionType; enact: RoomActionType } {
  if (held) return { open: 'deal_proposal', enact: 'deal_opening' };
  if (SPEND_TYPES.has(type)) return { open: 'payout_proposal', enact: 'grant_payout' };
  if (type === 'steward_rotation') {
    return { open: 'officers_proposal', enact: 'steward_rotation' };
  }
  return { open: 'charter_proposal', enact: 'charter_update' };
}

function StateBadges({ proposal }: { proposal: ProductionProposal }): React.ReactElement {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge tone="neutral">{proposal.proposal_type.replaceAll('_', ' ')}</Badge>
      <Badge tone={STATE_TONE[proposal.state]}>
        {t(`room.proposals.state.${proposal.state}`, STATE_LABEL[proposal.state])}
      </Badge>
      {proposal.vote?.confirming ? (
        <Badge tone="neutral">{t('room.ledger.confirming', 'Confirming on Ethereum')}</Badge>
      ) : null}
      {proposal.challenge_state !== 'none' ? (
        <Badge tone="warning">
          {t('room.proposals.challenge.state', 'challenge {state}', {
            state: proposal.challenge_state,
          })}
        </Badge>
      ) : null}
    </div>
  );
}

const percent = (bps: string): string => `${Number(bps) / 100}%`;

/** The ledger's counts, its rule, and what the next moment is. */
function VoteLine({ proposal }: { proposal: ProductionProposal }): React.ReactElement | null {
  const t = useT();
  const { state, vote } = proposal;
  if (vote === null) return null;
  const when = (iso: string) => ({ when: new Date(iso).toLocaleString() });
  const next =
    state === 'voting'
      ? t('room.proposals.votingEnds', 'Voting ends about {when}.', when(vote.voting_ends_at))
      : state === 'waiting'
        ? t('room.proposals.enactFrom', 'It can be enacted from about {when}.', {
            ...when(vote.enactable_from),
          })
        : state === 'enactable'
          ? t('room.proposals.enactUntil', 'It must be enacted before about {when}.', {
              ...when(vote.enactable_until),
            })
          : null;
  return (
    <p className="text-xs text-ink-muted">
      {t(
        'room.proposals.tally',
        'Approve {approve}, reject {reject}, abstain {abstain}, of {electorate} voters. It needs votes from {quorum} of them, more than {threshold} approval, and at least {approvals} to approve.',
        {
          approve: vote.approve,
          reject: vote.reject,
          abstain: vote.abstain,
          electorate: vote.electorate,
          quorum: percent(vote.quorum_bps),
          threshold: percent(vote.threshold_bps),
          approvals: vote.min_approvals,
        },
      )}{' '}
      {next}
    </p>
  );
}

const CHOICE_LABEL = {
  approve: 'Vote approve',
  reject: 'Vote reject',
  abstain: 'Abstain',
} as const;

function LedgerActions({
  proposal,
  isRoomSteward,
  room,
}: {
  proposal: ProductionProposal;
  isRoomSteward: boolean;
  room: LedgerRoomContext;
}): React.ReactElement {
  const t = useT();
  const action = useRoomAction(room);
  const { state } = proposal;
  const { open, enact } = ledgerActions(proposal.proposal_type, proposal.held);
  const start = (type: RoomActionType, choice?: (typeof LEDGER_VOTE_CHOICES)[number]) =>
    action.start(type, {
      proposalId: proposal.proposal_id,
      ...(choice === undefined ? {} : { choice }),
    });
  const pending = state === 'voting' || state === 'waiting' || state === 'enactable';
  return (
    <div className="flex flex-col gap-2">
      {action.preview ?? (
        <div className="flex flex-wrap gap-2">
          {state === 'ready' ? (
            <Button disabled={action.busy} onClick={() => start(open)}>
              {t('room.proposals.openVote', 'Open the vote')}
            </Button>
          ) : null}
          {state === 'voting' && !proposal.viewer_conflicted
            ? LEDGER_VOTE_CHOICES.map((choice) => (
                <Button
                  key={choice}
                  variant="ghost"
                  disabled={action.busy}
                  onClick={() => start('proposal_vote', choice)}
                >
                  {t(`room.proposals.vote.${choice}`, CHOICE_LABEL[choice])}
                </Button>
              ))
            : null}
          {state === 'enactable' ? (
            <Button disabled={action.busy} onClick={() => start(enact)}>
              {t('room.proposals.enact', 'Put into effect')}
            </Button>
          ) : null}
          {pending && isRoomSteward && proposal.proposal_type !== 'steward_rotation' ? (
            <Button variant="ghost" disabled={action.busy} onClick={() => start('proposal_cancel')}>
              {t('room.proposals.cancel', 'Cancel the proposal')}
            </Button>
          ) : null}
        </div>
      )}
      {state === 'voting' && proposal.viewer_conflicted ? (
        <p className="text-xs text-ink-muted">
          {t(
            'room.proposals.conflicted',
            'You have no vote here: you are paid by this proposal, or disclosed a conflict of interest.',
          )}
        </p>
      ) : null}
      {action.status}
    </div>
  );
}

function ProductionProposalCard({
  roomId,
  proposal,
  joined,
  isRoomSteward,
  room,
}: {
  roomId: string;
  proposal: ProductionProposal;
  joined: boolean;
  isRoomSteward: boolean;
  room: LedgerRoomContext | null;
}): React.ReactElement {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [challengeOpen, setChallengeOpen] = useState(false);
  const [challengeType, setChallengeType] = useState<string>(
    PROPOSAL_CHALLENGE_TYPES[0] ?? 'procedural',
  );
  const [challengeText, setChallengeText] = useState('');
  const challenge = useFileChallengeMutation(roomId);

  const canChallenge =
    joined &&
    proposal.challenge_state === 'none' &&
    (proposal.state === 'waiting' || proposal.state === 'enactable');

  return (
    <li className="neu-inset flex flex-col gap-2 rounded-lg p-3">
      <StateBadges proposal={proposal} />
      <h4 className="text-sm font-semibold">{proposal.title}</h4>
      <p className="text-sm text-ink-muted">{proposal.plain_language_summary}</p>
      {proposal.requested_amount !== null && proposal.asset !== null ? (
        <p className="text-sm">
          {t('room.proposals.requested', 'Requested: {amount} {asset} (minor units)', {
            amount: proposal.requested_amount,
            asset: proposal.asset,
          })}
        </p>
      ) : null}
      {proposal.held ? (
        <p className="text-sm">
          {t('room.proposals.held', 'The ledger holds the money until the work is delivered.')}{' '}
          {/* A deal in a token that Licio does not know has no page. */}
          {proposal.asset !== null ? (
            <Link
              to="/deals/$proposalId"
              params={{ proposalId: proposal.proposal_id }}
              className="underline"
            >
              {t('room.proposals.held.link', 'Terms and progress')}
            </Link>
          ) : null}
        </p>
      ) : null}
      {proposal.opened_elsewhere ? (
        <p className="text-sm text-warning-on-soft">
          {t(
            'room.proposals.elsewhere',
            'This vote was opened outside Licio. None of Licio’s checks were made on it.',
          )}
        </p>
      ) : null}
      <VoteLine proposal={proposal} />
      {joined && room !== null ? (
        <LedgerActions proposal={proposal} isRoomSteward={isRoomSteward} room={room} />
      ) : null}
      {canChallenge ? (
        <div>
          <Button variant="ghost" onClick={() => setChallengeOpen((open) => !open)}>
            {t('room.proposals.challenge.button', 'Challenge')}
          </Button>
        </div>
      ) : null}

      {challengeOpen ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setError(null);
            challenge
              .mutateAsync({
                proposalId: proposal.proposal_id,
                request: {
                  challenge_type: challengeType as (typeof PROPOSAL_CHALLENGE_TYPES)[number],
                  description: challengeText.trim(),
                  evidence_refs: [],
                },
              })
              .then(() => {
                setChallengeOpen(false);
                setChallengeText('');
                setNotice(t('room.proposals.challenge.filed', 'Challenge filed for review.'));
              })
              .catch((e: unknown) =>
                setError(
                  e instanceof ApiClientError
                    ? e.message
                    : t('room.proposals.challenge.error', 'The challenge was not filed.'),
                ),
              );
          }}
        >
          <Select
            label={t('room.proposals.challenge.type', 'Challenge type')}
            value={challengeType}
            onValueChange={setChallengeType}
            options={PROPOSAL_CHALLENGE_TYPES.map((type) => ({
              value: type,
              label: type.replaceAll('_', ' '),
            }))}
          />
          <TextArea
            label={t('room.proposals.challenge.desc', 'What is wrong with this proposal?')}
            value={challengeText}
            onChange={(event) => setChallengeText(event.target.value)}
            rows={2}
            maxLength={2000}
            required
          />
          <div>
            <Button type="submit" disabled={challenge.isPending || challengeText.trim() === ''}>
              {t('room.proposals.challenge.submit', 'File challenge')}
            </Button>
          </div>
        </form>
      ) : null}

      {notice ? (
        <p role="status" className="text-sm text-ink-muted">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-error-on-soft">
          {error}
        </p>
      ) : null}
    </li>
  );
}

const SIM_TONE: Readonly<Record<string, Tone>> = {
  open: 'info',
  passed: 'success',
  rejected: 'error',
};

function SimProposalCard({ proposal }: { proposal: GovernanceProposal }): React.ReactElement {
  return (
    <li className="neu-inset flex flex-col gap-1 rounded-lg p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="info">simulation</Badge>
        <Badge tone={SIM_TONE[proposal.voting_state] ?? 'neutral'}>
          {proposal.voting_state.replaceAll('_', ' ')}
        </Badge>
      </div>
      <h4 className="text-sm font-semibold">{proposal.title}</h4>
      <p className="text-sm text-ink-muted">{proposal.plain_language_summary}</p>
    </li>
  );
}

function CreateProposalForm({
  roomId,
  simulated,
  budget,
  onCreated,
}: {
  roomId: string;
  /** Simulated rooms post the WS-L.4 template shape (no production fields). */
  simulated: boolean;
  budget: ProposalBudget | null;
  onCreated: () => void;
}): React.ReactElement {
  const t = useT();
  const create = useCreateProposalMutation(roomId);
  const createSim = useCreateSimProposalMutation(roomId);
  const [proposalType, setProposalType] = useState<string>('capped_grant');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [risk, setRisk] = useState('');
  const [deliverable, setDeliverable] = useState('');
  const [amount, setAmount] = useState('');
  const [asset, setAsset] = useState('');
  const [recipient, setRecipient] = useState('');
  const [coi, setCoi] = useState('');
  const [held, setHeld] = useState(false);
  const [deliverBy, setDeliverBy] = useState('');
  const [fallbackShare, setFallbackShare] = useState('');
  const [checks, setChecks] = useState('');
  const checkLines = checks
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const [lawPackId, setLawPackId] = useState('');
  const [steward, setSteward] = useState('');
  const [charterSections, setCharterSections] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const spend = SPEND_TYPES.has(proposalType);
  const needsLawPack = LAW_PACK_TYPES.has(proposalType);
  const isCharter = proposalType === 'charter_update';
  /** Only a real room has a ledger that can hold the money. */
  const holds = !simulated && spend && held;
  /** Only a real room has an officer on the ledger to name. */
  const needsSteward = !simulated && proposalType === 'steward_rotation';

  /** The classifier-allowlisted action payload the EXECUTION step consumes:
   *  the kind for every type, the target law-pack id for upgrades, and the
   *  full voted sections for a charter update. */
  function requestedAction(): Record<string, unknown> {
    const action: Record<string, unknown> = {
      kind: ACTION_KIND_FOR_TYPE[proposalType] ?? proposalType,
    };
    if (needsLawPack) action['law_pack_id'] = lawPackId.trim();
    if (isCharter) action['sections'] = charterSections;
    if (holds) {
      action['held'] = {
        deliver_by: new Date(deliverBy).toISOString(),
        fallback_share: fallbackShare.trim(),
        checks: checkLines,
      };
    }
    if (needsSteward) action['steward'] = steward.trim();
    return action;
  }

  // ONE idempotency key per draft attempt: a retry after a lost create
  // response replays the SAME key and recovers the published proposal instead
  // of publishing a second one.  Rotates after a confirmed create or reset.
  const attemptKeyRef = useRef<string | null>(null);

  async function submit(): Promise<void> {
    setError(null);
    try {
      const draft = {
        proposal_type: proposalType,
        title: title.trim(),
        plain_language_summary: summary.trim(),
        requested_amount: spend && amount.trim() !== '' ? amount.trim() : null,
        asset: spend && asset.trim() !== '' ? asset.trim() : null,
        recipient_ref: spend && recipient.trim() !== '' ? recipient.trim() : null,
        conflict_disclosures: coi.trim() === '' ? null : coi.trim(),
        risk_assessment: risk.trim(),
        requested_action: requestedAction(),
        expected_deliverable: deliverable.trim(),
      };
      if (simulated) {
        // The strict WS-L.4 template schema rejects production-only fields.
        await createSim.mutateAsync(draft as never);
      } else {
        attemptKeyRef.current ??= crypto.randomUUID();
        await create.mutateAsync({
          ...draft,
          category: null, // the server derives the category from the type
          idempotency_key: attemptKeyRef.current,
        });
      }
      attemptKeyRef.current = null; // confirmed create — the next draft is new
      setTitle('');
      setSummary('');
      setRisk('');
      setDeliverable('');
      setAmount('');
      setAsset('');
      setRecipient('');
      setCoi('');
      setHeld(false);
      setDeliverBy('');
      setFallbackShare('');
      setChecks('');
      setLawPackId('');
      setSteward('');
      setCharterSections({});
      onCreated();
    } catch (e) {
      setError(
        e instanceof ApiClientError
          ? e.message
          : t('room.proposals.create.error', 'The proposal could not be created.'),
      );
    }
  }

  const complete =
    title.trim() !== '' &&
    summary.trim() !== '' &&
    risk.trim() !== '' &&
    deliverable.trim() !== '' &&
    (!needsLawPack || lawPackId.trim() !== '') &&
    (!holds ||
      (deliverBy !== '' &&
        /^\d+$/.test(fallbackShare.trim()) &&
        heldGrantSchema.shape.checks.safeParse(checkLines).success)) &&
    (!needsSteward || steward.trim() !== '') &&
    (!isCharter ||
      CHARTER_SECTIONS.every((section) => (charterSections[section] ?? '').trim().length >= 20));

  return (
    <form
      className="flex flex-col gap-3"
      aria-label={t('room.proposals.create.heading', 'Open a proposal')}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3 className="text-sm font-medium">
        {t('room.proposals.create.heading', 'Open a proposal')}
      </h3>
      <Select
        label={t('room.proposals.create.type', 'Proposal type')}
        value={proposalType}
        onValueChange={setProposalType}
        options={PROPOSAL_TYPES.map((type) => ({
          value: type,
          label: type.replaceAll('_', ' '),
        }))}
      />
      <Input
        label={t('room.proposals.create.title', 'Title')}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        maxLength={200}
        required
      />
      <TextArea
        label={t('room.proposals.create.summary', 'Plain-language summary')}
        value={summary}
        onChange={(event) => setSummary(event.target.value)}
        rows={3}
        maxLength={2000}
        required
      />
      <TextArea
        label={t('room.proposals.create.risk', 'Risk assessment')}
        value={risk}
        onChange={(event) => setRisk(event.target.value)}
        rows={2}
        maxLength={2000}
        required
      />
      <Input
        label={t('room.proposals.create.deliverable', 'Expected deliverable')}
        value={deliverable}
        onChange={(event) => setDeliverable(event.target.value)}
        maxLength={1000}
        required
      />
      {spend ? (
        <>
          <div className="flex flex-wrap gap-3">
            <Input
              label={t('room.proposals.create.amount', 'Amount (minor units)')}
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              inputMode="numeric"
              className="min-w-40"
              required
            />
            <Input
              label={t('room.proposals.create.asset', 'Asset')}
              value={asset}
              onChange={(event) => setAsset(event.target.value)}
              maxLength={32}
              className="min-w-28"
              required
            />
          </div>
          <Input
            label={
              simulated
                ? t('room.proposals.create.recipient', 'Recipient reference')
                : t('room.proposals.create.payee', 'Recipient’s wallet address')
            }
            value={recipient}
            onChange={(event) => setRecipient(event.target.value)}
            maxLength={128}
            required
          />
          <TextArea
            label={t(
              'room.proposals.create.coi',
              'Conflict-of-interest disclosure (required for spends)',
            )}
            value={coi}
            onChange={(event) => setCoi(event.target.value)}
            rows={2}
            maxLength={2000}
            required
          />
          {simulated ? null : (
            <Checkbox
              label={t(
                'room.proposals.create.held',
                'Hold the money until the work is delivered. If the room and the payee then disagree, three drawn jurors decide.',
              )}
              checked={held}
              onCheckedChange={setHeld}
            />
          )}
          {holds ? (
            <>
              <Input
                label={t('room.proposals.create.deliverBy', 'Delivered and checked by')}
                type="datetime-local"
                value={deliverBy}
                onChange={(event) => setDeliverBy(event.target.value)}
                required
              />
              <Input
                label={t(
                  'room.proposals.create.fallback',
                  'What the payee gets if nobody objects or decides by then (minor units)',
                )}
                value={fallbackShare}
                onChange={(event) => setFallbackShare(event.target.value)}
                inputMode="numeric"
                helperText={t(
                  'room.proposals.create.fallback.help',
                  'It also holds if a jury does not meet. The treasury sets aside about a tenth more as a deposit for a jury, and gets it back if there is none or the room wins.',
                )}
                required
              />
              <TextArea
                label={t(
                  'room.proposals.create.checks',
                  'What must be true when it is done, one point on each line',
                )}
                value={checks}
                onChange={(event) => setChecks(event.target.value)}
                rows={4}
                helperText={t(
                  'room.proposals.create.checks.help',
                  'One to five points that anybody can check, such as “the report has the data of all six sites”. Jurors go by them. For a large job, propose a grant for each stage.',
                )}
                required
              />
            </>
          ) : null}
        </>
      ) : null}
      {needsSteward ? (
        <Input
          label={t('room.proposals.create.steward', 'Your wallet that acts as steward')}
          value={steward}
          onChange={(event) => setSteward(event.target.value)}
          helperText={t(
            'room.proposals.create.steward.help',
            'The members confirm the steward they elected: one of your linked wallets.',
          )}
          maxLength={42}
          required
        />
      ) : null}
      {needsLawPack ? (
        <Input
          label={t('room.proposals.create.lawPackId', 'Registered law-pack id to adopt')}
          value={lawPackId}
          onChange={(event) => setLawPackId(event.target.value)}
          helperText={t(
            'room.proposals.create.lawPackId.help',
            'From the law-pack history (registration publishes the id).',
          )}
          maxLength={36}
          required
        />
      ) : null}
      {isCharter
        ? CHARTER_SECTIONS.map((section) => (
            <TextArea
              key={section}
              label={t(
                `room.proposals.create.charter.${section}`,
                `Charter — ${section.replaceAll('_', ' ')}`,
              )}
              value={charterSections[section] ?? ''}
              onChange={(event) =>
                setCharterSections((current) => ({ ...current, [section]: event.target.value }))
              }
              rows={3}
              minLength={20}
              maxLength={10_000}
              helperText={t(
                'room.proposals.create.charter.help',
                'Plain language, at least 20 characters.',
              )}
              required
            />
          ))
        : null}
      {budget !== null ? (
        <p className="text-sm text-ink-muted">
          {t(
            'room.proposals.create.budget',
            'Opening it uses {cost} of your {available} action units in this room.',
            { cost: budget.cost, available: budget.available_units },
          )}
        </p>
      ) : null}
      <div>
        <Button type="submit" disabled={create.isPending || createSim.isPending || !complete}>
          {t('room.proposals.create.submit', 'Open proposal')}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-error-on-soft">
          {error}
        </p>
      ) : null}
    </form>
  );
}

export interface ProposalsPanelProps {
  roomId: string;
  joined: boolean;
  isRoomSteward: boolean;
  roomName?: string;
  /** The room's server-derived governance mode — a `simulated` room posts the
   *  WS-L.4 template create shape (the same path parses strictly per mode). */
  governanceMode?: string;
  enabled?: boolean;
}

export function ProposalsPanel({
  roomId,
  joined,
  isRoomSteward,
  roomName,
  governanceMode,
  enabled = true,
}: ProposalsPanelProps): React.ReactElement {
  const t = useT();
  const [showCreate, setShowCreate] = useState(false);
  const proposals = useProposalListQuery(roomId, enabled);
  const treasuryTab = useTreasuryTabQuery(roomId, enabled);
  const treasury =
    treasuryTab.data === undefined || isSimTreasury(treasuryTab.data)
      ? null
      : treasuryTab.data.treasury;
  const room: LedgerRoomContext | null =
    treasury === null
      ? null
      : {
          roomId,
          roomName,
          deploymentId: treasury.deployment_id,
          treasuryAccount: treasury.treasury_account,
        };

  if (proposals.isLoading) {
    return <LoadingState label={t('room.proposals.loading', 'Loading proposals')} />;
  }
  if (proposals.isError || proposals.data === undefined) {
    return (
      <ErrorState
        title={t('room.proposals.error.title', "Couldn't load proposals")}
        description={t('room.proposals.error.desc', 'Proposals are unavailable right now.')}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {joined && room !== null ? (
        <VoterRegistrationCard roomId={roomId} deploymentId={room.deploymentId} />
      ) : null}
      {joined ? (
        <div>
          <Button variant="ghost" onClick={() => setShowCreate((open) => !open)}>
            {showCreate
              ? t('room.proposals.create.hide', 'Hide the proposal form')
              : t('room.proposals.create.show', 'Open a proposal')}
          </Button>
        </div>
      ) : null}
      {showCreate ? (
        <CreateProposalForm
          roomId={roomId}
          simulated={governanceMode === 'simulated'}
          budget={proposals.data.budget}
          onCreated={() => setShowCreate(false)}
        />
      ) : null}

      {proposals.data.proposals.length === 0 ? (
        <EmptyState
          title={t('room.proposals.none.title', 'No proposals yet')}
          description={t(
            'room.proposals.none.desc',
            'Members can open a proposal once the room has an adopted law-pack.',
          )}
        />
      ) : (
        <ul
          className="flex flex-col gap-3"
          aria-label={t('room.proposals.list.label', 'Governance proposals')}
        >
          {proposals.data.proposals.map((item) =>
            isProductionProposal(item) ? (
              <ProductionProposalCard
                key={item.proposal_id}
                roomId={roomId}
                proposal={item}
                joined={joined}
                isRoomSteward={isRoomSteward}
                room={room}
              />
            ) : (
              <SimProposalCard key={item.proposal_id} proposal={item} />
            ),
          )}
        </ul>
      )}
    </div>
  );
}
