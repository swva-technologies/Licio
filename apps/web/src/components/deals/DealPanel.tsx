// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A grant the ledger holds until the work is delivered, and the dispute about it
// (docs/planning/25-deals-and-juries.md).  Everybody who may read it sees the same
// terms and rulings; the sides and the jurors also get what they can do now.

import {
  DEAL_FILE_MAX_CHARS,
  DEAL_REPLY_MAX_CHARS,
  type DealStage,
  type DealView,
  formatMinorUnits,
  KNOMOSIS_ASSET_DECIMALS,
  type LedgerSide,
  parseHumanAmountToMinorUnits,
  REASONS_MAX_CHARS,
  REASONS_MIN_CHARS,
} from '@licio/shared';
import { useState } from 'react';
import { useT } from '../../i18n/index.js';
import { useDealFileMutation, useDealReplyMutation, useRefreshDeals } from '../../lib/queries.js';
import { useRoomAction } from '../treasury/useRoomAction.js';
import { Badge } from '../ui/Badge/index.js';
import { Button } from '../ui/Button/index.js';
import { Input } from '../ui/Input/index.js';
import { TextArea } from '../ui/TextArea/index.js';
import { failureText } from '../wallet/useSignedAction.js';

const STAGE_LABEL: Readonly<Record<DealStage, string>> = {
  unavailable: 'Ledger unavailable',
  unopened: 'Not set aside yet',
  open: 'Waiting for the payee',
  running: 'Work in progress',
  answering: 'One offer made',
  drawing: 'Drawing the jury',
  voting: 'The jury is deciding',
  ruled: 'Decided, can be appealed',
  final: 'Can be paid out',
  closed: 'Paid out',
};

/** What happens if nobody does anything more, at the end of each stage. */
const STAGE_NEXT: Readonly<Partial<Record<DealStage, string>>> = {
  open: 'The payee can accept it until about {when}. After that the money goes back to the room.',
  running:
    'The room can pay it in full at any time. If nobody has made an offer by about {when}, the payee gets {fallback}.',
  answering:
    'The other side can answer until about {when}. Without an answer, the offer that was made counts.',
  drawing: 'The jurors are drawn from the pool, about {when}.',
  voting:
    'Each juror picks one of the two offers. The side whose offer is not picked pays them. The ones drawn first have a week; then others are asked too. It ends about {when}.',
  ruled: 'The side that lost can appeal until about {when}. Fifteen jurors then decide for good.',
  final: 'The result is final. Anybody can have it paid out.',
};

const SIDE_LABEL: Readonly<Record<LedgerSide, string>> = { payer: 'The room', payee: 'The payee' };

const WARNING_LABEL: Readonly<Record<DealView['pool_warnings'][number], string>> = {
  small: 'The pool of jurors is small, so the same people are drawn often and may know each other.',
  young:
    'Few people had been jurors for four weeks when this grant was set aside, and only they can decide it, so a jury may not meet. The payee then gets the share agreed for that case.',
  private: 'Only Licio knows who the jurors are. You rely on it to have checked them.',
};

export function DealPanel({ deal }: { deal: DealView }): React.ReactElement {
  const t = useT();
  const refresh = useRefreshDeals();
  const action = useRoomAction(
    {
      roomId: deal.room_id,
      deploymentId: deal.deployment_id,
      treasuryAccount: deal.treasury_account,
    },
    refresh,
  );
  const money = (amount: string): string => {
    const decimals = KNOMOSIS_ASSET_DECIMALS[deal.asset];
    return `${decimals === undefined ? amount : formatMinorUnits(amount, decimals)} ${deal.asset}`;
  };
  const start = (
    type: DealView['steps'][number],
    chosen: { payeeShare?: string; choice?: LedgerSide; reasons?: string } = {},
  ) => action.start(type, { proposalId: deal.proposal_id, ...chosen });
  const can = (step: DealView['steps'][number]) => deal.steps.includes(step);
  const next = STAGE_NEXT[deal.stage];
  const side = deal.viewer === 'juror' ? null : deal.viewer;
  const { offers } = deal;
  const both = offers.payer !== null && offers.payee !== null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="info">{t(`deal.stage.${deal.stage}`, STAGE_LABEL[deal.stage])}</Badge>
        {deal.on_appeal ? <Badge tone="warning">{t('deal.appeal', 'On appeal')}</Badge> : null}
        {deal.confirming ? (
          <Badge tone="neutral">{t('room.ledger.confirming', 'Confirming on Ethereum')}</Badge>
        ) : null}
      </div>
      {next === undefined ? null : (
        <p className="text-sm">
          {t(`deal.next.${deal.stage}`, next, {
            when: deal.stage_ends_at === null ? '' : new Date(deal.stage_ends_at).toLocaleString(),
            fallback: money(deal.fallback_share),
          })}
        </p>
      )}

      <section
        className="neu-inset flex flex-col gap-2 rounded-lg p-3"
        aria-label={t('deal.terms', 'What was agreed')}
      >
        <h2 className="text-base font-semibold">{t('deal.terms', 'What was agreed')}</h2>
        <p className="text-sm">{deal.plain_language_summary}</p>
        <p className="text-sm">
          {t('deal.deliverable', 'To be delivered: {what}', { what: deal.expected_deliverable })}
        </p>
        {deal.checks.length === 0 ? null : (
          <div className="text-sm">
            <p>{t('deal.checks', 'It is done when:')}</p>
            <ul className="list-disc pl-5">
              {deal.checks.map((check) => (
                <li key={check}>{check}</li>
              ))}
            </ul>
          </div>
        )}
        <p className="text-sm">
          {t(
            'deal.amount',
            'The grant is {amount}. If nobody decides, the payee gets {fallback}.',
            {
              amount: money(deal.amount),
              fallback: money(deal.fallback_share),
            },
          )}
        </p>
      </section>

      <Rulings deal={deal} />

      {offers.payer !== null || offers.payee !== null ? (
        <Offers deal={deal} money={money} hidden={side !== null && !both} />
      ) : null}

      {deal.can_reply ? <ReplyForm proposalId={deal.proposal_id} /> : null}

      {side !== null && can('deal_offer') && action.preview === null ? (
        <OfferForm
          key={side}
          deal={deal}
          side={side}
          money={money}
          busy={action.busy}
          onOffer={(payeeShare) => start('deal_offer', { payeeShare })}
        />
      ) : null}

      {action.preview ?? (
        <div className="flex flex-col gap-3">
          {can('deal_accept') ? (
            <Step
              text={t(
                'deal.accept.text',
                'By accepting, you agree that jurors decide if you and the room cannot. An offer of yours then takes a deposit of {deposit}, which you get back unless you lose.',
                { deposit: money(deal.deposit) },
              )}
              label={t('deal.accept', 'Accept the grant')}
              busy={action.busy}
              onClick={() => start('deal_accept')}
            />
          ) : null}
          {can('deal_ballot') ? (
            <Ballot
              deal={deal}
              money={money}
              busy={action.busy}
              onVote={(choice, reasons) => start('deal_ballot', { choice, reasons })}
            />
          ) : null}
          {can('deal_appeal') ? (
            <Step
              text={t(
                'deal.appeal.text',
                'You pay the fifteen jurors of the appeal from a bond of {bond}, whoever wins. What is left of it comes back to you.',
                { bond: money(deal.bond) },
              )}
              label={t('deal.appeal.button', 'Appeal')}
              busy={action.busy}
              onClick={() => start('deal_appeal')}
            />
          ) : null}
          {can('deal_close') ? (
            <Close
              deal={deal}
              money={money}
              busy={action.busy}
              onClose={() => start('deal_close')}
            />
          ) : null}
        </div>
      )}
      {action.status}

      {deal.result === null ? null : (
        <p className="text-sm">
          {t('deal.result', 'The payee got {payee}, and {payer} went back to the room.', {
            payee: money(deal.result.to_payee),
            payer: money(deal.result.to_payer),
          })}
        </p>
      )}

      <section aria-label={t('deal.pool', 'About the jurors')} className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">{t('deal.pool', 'About the jurors')}</h2>
        <ul className="list-disc pl-5 text-sm text-ink-muted">
          {deal.pool_warnings.map((warning) => (
            <li key={warning}>{t(`deal.pool.${warning}`, WARNING_LABEL[warning])}</li>
          ))}
          <li>
            {t(
              'deal.pool.scope',
              'A ruling only divides this grant. It punishes nobody and changes no rule of Licio.',
            )}
          </li>
        </ul>
      </section>
    </div>
  );
}

function Step(props: {
  text: string;
  label: string;
  busy: boolean;
  onClick: () => void;
}): React.ReactElement {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">{props.text}</p>
      <div>
        <Button disabled={props.busy} onClick={props.onClick}>
          {props.label}
        </Button>
      </div>
    </div>
  );
}

/** A vote, with the reasons that both sides read afterwards. */
function Ballot({
  deal,
  money,
  busy,
  onVote,
}: {
  deal: DealView;
  money: (amount: string) => string;
  busy: boolean;
  onVote: (choice: LedgerSide, reasons: string) => void;
}): React.ReactElement {
  const t = useT();
  const [reasons, setReasons] = useState('');
  const { offers } = deal;
  return (
    <section
      className="neu-inset flex flex-col gap-2 rounded-lg p-3"
      aria-label={t('deal.ballot', 'Your vote as a juror')}
    >
      <h2 className="text-base font-semibold">{t('deal.ballot', 'Your vote as a juror')}</h2>
      <p className="text-sm">
        {t(
          'deal.ballot.text',
          'Read both files, then pick the offer that is closer to what is fair. You get {pay} whichever you pick. Your vote is public for good and cannot be changed.',
          { pay: money(deal.juror_pay) },
        )}
      </p>
      <p className="text-sm">
        {t(
          'deal.ballot.bribe',
          'If anybody offers you something for your vote, report it to Licio. Taking it ends your place as a juror for good.',
        )}
      </p>
      <TextArea
        label={t('deal.ballot.reasons', 'Why, in about two sentences')}
        value={reasons}
        onChange={(event) => setReasons(event.target.value)}
        rows={4}
        minLength={REASONS_MIN_CHARS}
        maxLength={REASONS_MAX_CHARS}
        helperText={t(
          'deal.ballot.reasons.help',
          'At least {count} characters. Both sides read it, without your name, once the jury has decided.',
          { count: REASONS_MIN_CHARS },
        )}
        required
      />
      <div className="flex flex-wrap gap-2">
        {(['payer', 'payee'] as const).map((choice) => (
          <Button
            key={choice}
            disabled={busy || reasons.trim().length < REASONS_MIN_CHARS}
            onClick={() => onVote(choice, reasons.trim())}
          >
            {choice === 'payer'
              ? t('deal.ballot.payer', 'The room’s offer: {amount}', {
                  amount: money(offers.payer ?? '0'),
                })
              : t('deal.ballot.payee', 'The payee’s offer: {amount}', {
                  amount: money(offers.payee ?? '0'),
                })}
          </Button>
        ))}
      </div>
    </section>
  );
}

function Close({
  deal,
  money,
  busy,
  onClose,
}: {
  deal: DealView;
  money: (amount: string) => string;
  busy: boolean;
  onClose: () => void;
}): React.ReactElement | null {
  const t = useT();
  const payment = deal.closing ?? deal.gives_up;
  if (payment === null) return null;
  const amounts = { payee: money(payment.to_payee), payer: money(payment.to_payer) };
  const { offers, viewer } = deal;
  const full = viewer === 'payer' && offers.payee === null;
  const refuses = viewer === 'payee' && offers.payer === null;
  return (
    <Step
      text={t(
        'deal.close.text',
        'The payee gets {payee} and {payer} goes back to the room, deposits included. This ends the matter.',
        amounts,
      )}
      label={
        deal.closing !== null
          ? t('deal.close.final', 'Pay it out')
          : deal.stage === 'open'
            ? viewer === 'payer'
              ? t('deal.close.withdraw', 'Take the grant back')
              : t('deal.close.decline', 'Decline the grant')
            : full
              ? t('deal.close.full', 'Pay the grant in full')
              : refuses
                ? t('deal.close.refuse', 'Give up the grant')
                : t('deal.close.agree', 'Agree to the other side’s offer')
      }
      busy={busy}
      onClick={onClose}
    />
  );
}

function Rulings({ deal }: { deal: DealView }): React.ReactElement | null {
  const t = useT();
  const lines = [
    [t('deal.ruling.first', 'The jury'), deal.ruling],
    [t('deal.ruling.appeal', 'The jury on appeal'), deal.appeal],
  ] as const;
  if (deal.ruling_hidden) {
    return (
      <p className="text-sm">
        {t(
          'deal.ruling.hidden',
          'Another jury decided this before. You see what it picked once you have voted, so that you judge for yourself.',
        )}
      </p>
    );
  }
  if (deal.ruling === null && deal.reasons.length === 0) return null;
  return (
    <>
      <ul className="flex flex-col gap-1 text-sm">
        {lines.map(([jury, ruling]) =>
          ruling === null || ruling.winner === null ? null : (
            <li key={jury}>
              {ruling.winner === 'payer'
                ? t('deal.ruling.payer', '{jury} picked the room’s offer, by {for} to {against}.', {
                    jury,
                    for: ruling.for_payer,
                    against: ruling.for_payee,
                  })
                : t(
                    'deal.ruling.payee',
                    '{jury} picked the payee’s offer, by {for} to {against}.',
                    {
                      jury,
                      for: ruling.for_payee,
                      against: ruling.for_payer,
                    },
                  )}
            </li>
          ),
        )}
      </ul>
      {deal.reasons.length === 0 ? null : (
        <details>
          <summary className="min-h-touch cursor-pointer text-sm">
            {t('deal.reasons', 'Why the jurors voted as they did')}
          </summary>
          <ul className="flex flex-col gap-2 text-sm">
            {deal.reasons.map((one) => (
              <li key={`${one.on_appeal}/${one.text}`} className="whitespace-pre-wrap break-words">
                {one.choice === 'payer'
                  ? t('deal.reasons.payer', 'For the room’s offer: {text}', { text: one.text })
                  : t('deal.reasons.payee', 'For the payee’s offer: {text}', { text: one.text })}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** The offers, each with its side's file.  A side that has not answered yet gets
 *  the other's behind a disclosure: it is public on the ledger, and an offer made
 *  without it is the more honest one. */
function Offers({
  deal,
  money,
  hidden,
}: {
  deal: DealView;
  money: (amount: string) => string;
  hidden: boolean;
}): React.ReactElement {
  const t = useT();
  const list = (['payer', 'payee'] as const).map((side) => {
    const share = deal.offers[side];
    if (share === null) return null;
    const file = deal.files.find((one) => one.side === side && one.filed);
    const heading = t(`deal.side.${side}`, SIDE_LABEL[side]);
    const offer = (
      <p className="text-sm">
        {t('deal.offer.line', 'Offers that the payee gets {amount}.', { amount: money(share) })}
      </p>
    );
    return (
      <li key={side} className="neu-inset flex flex-col gap-2 rounded-lg p-3">
        <h3 className="text-sm font-semibold">{heading}</h3>
        {hidden && side !== deal.viewer ? (
          <details>
            <summary className="min-h-touch cursor-pointer text-sm">
              {t(
                'deal.offer.sealed',
                'This side has made its offer. It is fairer to make yours before you look; you see its file afterwards.',
              )}
            </summary>
            {offer}
          </details>
        ) : (
          offer
        )}
        {file === undefined ? null : (
          <>
            {file.summary === null ? null : (
              <>
                <p className="text-xs text-ink-muted">
                  {t(
                    'deal.file.short',
                    'Shortened by a machine, which has no vote and may be wrong. The file itself counts.',
                  )}
                </p>
                <p className="whitespace-pre-wrap text-sm">{file.summary}</p>
              </>
            )}
            <details open={file.summary === null}>
              <summary className="min-h-touch cursor-pointer text-sm">
                {t('deal.file.whole', 'The file of this side')}
              </summary>
              <p className="whitespace-pre-wrap break-words text-sm">{file.body}</p>
            </details>
            {file.reply === null ? null : (
              <p className="whitespace-pre-wrap break-words text-sm">
                {t('deal.reply.line', 'Its answer to the other side: {text}', { text: file.reply })}
              </p>
            )}
          </>
        )}
      </li>
    );
  });
  return (
    <section aria-label={t('deal.offers', 'The offers')} className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t('deal.offers', 'The offers')}</h2>
      <ul className="flex flex-col gap-3">{list}</ul>
    </section>
  );
}

/** One short answer to the other side's file, until the jurors are drawn. */
function ReplyForm({ proposalId }: { proposalId: string }): React.ReactElement {
  const t = useT();
  const save = useDealReplyMutation(proposalId);
  const [reply, setReply] = useState('');
  return (
    <form
      className="neu-inset flex flex-col gap-3 rounded-lg p-3"
      aria-label={t('deal.reply', 'Answer the other side')}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(reply.trim());
      }}
    >
      <TextArea
        label={t('deal.reply', 'Answer the other side')}
        value={reply}
        onChange={(event) => setReply(event.target.value)}
        rows={4}
        maxLength={DEAL_REPLY_MAX_CHARS}
        helperText={t(
          'deal.reply.help',
          'You can answer its file once, until the jurors are drawn. They read your answer too.',
        )}
        required
      />
      <div>
        <Button type="submit" disabled={save.isPending || reply.trim() === ''}>
          {t('deal.reply.submit', 'Send your answer')}
        </Button>
      </div>
      {save.isError ? (
        <p role="alert" className="text-sm text-error-on-soft">
          {failureText(save.error, t('deal.reply.error', 'Your answer could not be saved.'))}
        </p>
      ) : null}
    </form>
  );
}

function OfferForm({
  deal,
  side,
  money,
  busy,
  onOffer,
}: {
  deal: DealView;
  side: LedgerSide;
  money: (amount: string) => string;
  busy: boolean;
  onOffer: (payeeShare: string) => void;
}): React.ReactElement {
  const t = useT();
  const stored = deal.files.find((file) => file.side === side)?.body ?? '';
  const [body, setBody] = useState(stored);
  const [share, setShare] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useDealFileMutation(deal.proposal_id);
  const decimals = KNOMOSIS_ASSET_DECIMALS[deal.asset] ?? 0;
  const amount = share.trim() === '0' ? '0' : parseHumanAmountToMinorUnits(share, decimals);
  const valid = amount !== null && BigInt(amount) <= BigInt(deal.amount);

  /** The offer names the file by its hash, so the file is stored first. */
  async function file(): Promise<void> {
    if (amount === null || !valid) return;
    setError(null);
    try {
      if (body.trim() !== stored) await save.mutateAsync(body.trim());
      onOffer(amount);
    } catch (e) {
      setError(failureText(e, t('deal.offer.error', 'The file could not be saved.')));
    }
  }

  return (
    <form
      className="neu-inset flex flex-col gap-3 rounded-lg p-3"
      aria-label={t('deal.offer.heading', 'If you do not agree')}
      onSubmit={(event) => {
        event.preventDefault();
        void file();
      }}
    >
      <h2 className="text-base font-semibold">{t('deal.offer.heading', 'If you do not agree')}</h2>
      <p className="text-sm">
        {t(
          'deal.offer.text',
          'Say what the payee should get, and why. If the two offers are far apart, three jurors pick one of them as it stands, so the fairer offer wins. The side that loses pays them: about a tenth of the difference. You make one offer and cannot change it.',
        )}
      </p>
      {side === 'payee' ? (
        <p className="text-sm">
          {t('deal.offer.deposit', 'You pay in a deposit of {deposit} with it.', {
            deposit: money(deal.deposit),
          })}
        </p>
      ) : null}
      <Input
        label={t('deal.offer.share', 'What the payee should get, in {asset}', {
          asset: deal.asset,
        })}
        value={share}
        onChange={(event) => setShare(event.target.value)}
        inputMode="decimal"
        required
        {...(share.trim() === '' || valid
          ? {}
          : {
              error: t('deal.offer.share.error', 'Give an amount from 0 to {amount}.', {
                amount: money(deal.amount),
              }),
            })}
      />
      <TextArea
        label={t('deal.offer.file', 'What the jurors should know')}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        rows={8}
        maxLength={DEAL_FILE_MAX_CHARS}
        helperText={t(
          'deal.offer.file.help',
          'Once both sides have offered, the jurors and everybody who can read this room can read it. In a public room, other jurors may practise on it a month after the grant is settled, without names or real amounts. Leave out what is private.',
        )}
        required
      />
      <div>
        <Button type="submit" disabled={busy || save.isPending || !valid || body.trim() === ''}>
          {t('deal.offer.submit', 'File your offer')}
        </Button>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-sm text-error-on-soft">
          {error}
        </p>
      )}
    </form>
  );
}
