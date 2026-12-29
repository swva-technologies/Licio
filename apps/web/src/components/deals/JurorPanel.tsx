// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A person's place in the pool of jurors, the cases they are drawn for, and the
// held grants they are a side of.

import {
  formatMinorUnits,
  type JurorService,
  type JurorStatus,
  KNOMOSIS_ASSET_DECIMALS,
  type LedgerSide,
} from '@licio/shared';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../i18n/index.js';
import {
  useJurorMutation,
  useJurorServiceMutation,
  useKnomosisDeploymentsQuery,
} from '../../lib/queries.js';
import { useLedgerWallets } from '../treasury/useRoomAction.js';
import { Button } from '../ui/Button/index.js';
import { Checkbox } from '../ui/Checkbox/index.js';
import { TextArea } from '../ui/TextArea/index.js';
import { failureText, useSignedAction } from '../wallet/useSignedAction.js';

export function JurorPanel({ juror }: { juror: JurorStatus }): React.ReactElement {
  const t = useT();
  return (
    <div className="flex flex-col gap-4">
      <DealList
        heading={t('juror.cases', 'Cases for you to decide')}
        none={t('juror.cases.none', 'You are not drawn for a case now.')}
        items={juror.cases.map((one) => {
          const decimals = KNOMOSIS_ASSET_DECIMALS[one.asset];
          const pay = decimals === undefined ? one.pay : formatMinorUnits(one.pay, decimals);
          return {
            id: one.proposal_id,
            title: one.title,
            note: t('juror.cases.note', 'Decide before about {when}. You get {pay} {asset}.', {
              when: new Date(one.decide_before).toLocaleString(),
              pay,
              asset: one.asset,
            }),
          };
        })}
      />
      <DealList
        heading={t('juror.sides', 'Your held grants')}
        none={t('juror.sides.none', 'You have no grant that is held.')}
        items={juror.sides.map((one) => ({
          id: one.proposal_id,
          title: one.title,
          note:
            one.side === 'payee'
              ? t('juror.sides.payee', 'It is paid to you.')
              : t('juror.sides.payer', 'You act for the room.'),
        }))}
      />
      <Service juror={juror} />
      <Place juror={juror} />
    </div>
  );
}

function DealList({
  heading,
  none,
  items,
}: {
  heading: string;
  none: string;
  items: readonly { id: string; title: string; note: string }[];
}): React.ReactElement {
  return (
    <section aria-label={heading} className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{heading}</h2>
      {items.length === 0 ? (
        <p className="text-sm text-ink-muted">{none}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((item) => (
            <li key={item.id} className="neu-inset flex flex-col gap-1 rounded-lg p-3">
              <Link
                to="/deals/$proposalId"
                params={{ proposalId: item.id }}
                className="min-h-touch text-sm font-medium underline"
              >
                {item.title}
              </Link>
              <p className="text-sm text-ink-muted">{item.note}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Service({ juror }: { juror: JurorStatus }): React.ReactElement | null {
  const t = useT();
  const send = useJurorServiceMutation();
  const { service, state } = juror;
  const { day, cases } = service;
  const time = (at: string) => new Date(at).toLocaleString();
  if (service.barred === null && !service.passed && juror.ineligible_reason !== null) return null;
  const heading =
    service.barred !== null
      ? t('juror.ended', 'Your place as a juror was ended')
      : service.passed
        ? t('juror.duty', 'Your duty day')
        : t('juror.entry', 'Before you join');
  return (
    <section className="neu-inset flex flex-col gap-3 rounded-lg p-3" aria-label={heading}>
      <h2 className="text-base font-semibold">{heading}</h2>
      {service.barred !== null ? (
        <Ended
          service={service}
          busy={send.isPending}
          onAsk={(statement) => send.mutate({ kind: 'review', statement })}
        />
      ) : service.passed ? (
        <>
          <p className="text-sm">
            {t(
              'juror.duty.text',
              'Every weekend you practise on two short cases, mostly real disputes that are over. Missing two weekends in a row ends your place.',
            )}
          </p>
          <p className="text-sm" role="status">
            {!day.open || state !== 'juror'
              ? t('juror.duty.next', 'The next duty day begins {when}.', {
                  when: time(day.opens_at),
                })
              : cases.length === 0
                ? t('juror.duty.done', 'You have nothing left to do this weekend.')
                : t('juror.duty.until', 'Answer before {when}.', { when: time(day.closes_at) })}
          </p>
          {service.missed > 0 ? (
            <p className="text-sm text-warning-on-soft">
              {t('juror.missed', 'You missed the last duty day. Missing the next ends your place.')}
            </p>
          ) : null}
        </>
      ) : service.retry_at !== null ? (
        <p className="text-sm" role="status">
          {t(
            'juror.entry.retry',
            'One of your answers was not the fairer one. You can try three other cases from {when}.',
            { when: time(service.retry_at) },
          )}
        </p>
      ) : (
        <>
          <p className="text-sm">
            {t(
              'juror.entry.text',
              'Three short cases show what a juror does. Pick the fairer of the two offers in each. Later you practise every weekend, which takes about ten minutes.',
            )}
          </p>
          {cases.length === 0 ? (
            <div>
              <Button disabled={send.isPending} onClick={() => send.mutate({ kind: 'entry' })}>
                {t('juror.entry.start', 'Show me the cases')}
              </Button>
            </div>
          ) : null}
        </>
      )}
      {service.barred !== null || cases.length === 0 ? null : (
        <ul className="flex flex-col gap-3">
          {cases.map((one) => (
            <PracticeCase
              key={one.case_id}
              one={one}
              busy={send.isPending}
              onPick={(choice) => send.mutate({ kind: 'answer', caseId: one.case_id, choice })}
            />
          ))}
        </ul>
      )}
      {service.passed ? <Record service={service} /> : null}
      {send.isError ? (
        <p role="alert" className="text-sm text-error-on-soft">
          {failureText(send.error, t('juror.error', 'This could not be changed right now.'))}
        </p>
      ) : null}
    </section>
  );
}

function PracticeCase({
  one,
  busy,
  onPick,
}: {
  one: JurorService['cases'][number];
  busy: boolean;
  onPick: (choice: LedgerSide) => void;
}): React.ReactElement {
  const t = useT();
  const money = (amount: string): string => {
    const decimals = KNOMOSIS_ASSET_DECIMALS[one.asset];
    return `${decimals === undefined ? amount : formatMinorUnits(amount, decimals)} ${one.asset}`;
  };
  const parts = [
    [t('deal.terms', 'What was agreed'), one.agreed],
    [t('juror.case.payer', 'The room says'), one.payer_says],
    [t('juror.case.payee', 'The payee says'), one.payee_says],
  ] as const;
  return (
    <li className="flex flex-col gap-2 border-t border-line pt-3">
      <h3 className="text-sm font-semibold">{one.title}</h3>
      <p className="text-sm">
        {t('juror.case.amount', 'The grant is {amount}.', { amount: money(one.amount) })}
      </p>
      {parts.map(([heading, text]) => (
        <div key={heading}>
          <h4 className="text-sm font-medium">{heading}</h4>
          <p className="whitespace-pre-wrap break-words text-sm">{text}</p>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => onPick('payer')}>
          {t('deal.ballot.payer', 'The room’s offer: {amount}', { amount: money(one.payer_offer) })}
        </Button>
        <Button disabled={busy} onClick={() => onPick('payee')}>
          {t('deal.ballot.payee', 'The payee’s offer: {amount}', {
            amount: money(one.payee_offer),
          })}
        </Button>
      </div>
    </li>
  );
}

/** How a juror has done: the points, and the answers that there is a clear one for. */
function Record({ service }: { service: JurorService }): React.ReactElement {
  const t = useT();
  const warned = service.points >= service.warning_points;
  return (
    <>
      <p className={warned ? 'text-sm text-warning-on-soft' : 'text-sm'}>
        {t(
          'juror.points',
          'You have {points} points. An answer against what at least eleven of fifteen jurors say adds three; one that is with them takes one away. At {limit} your place ends.',
          { points: service.points, limit: service.out_points },
        )}
      </p>
      {service.results.length === 0 ? null : (
        <details>
          <summary className="min-h-touch cursor-pointer text-sm">
            {t('juror.results', 'Your last answers')}
          </summary>
          <ul className="list-disc pl-5 text-sm">
            {service.results.map((one, index) => (
              // Titles can repeat, and the list is never changed in place.
              <li key={index}>
                {one.choice === one.answer
                  ? t('juror.results.right', '{title}: right', { title: one.title })
                  : t('juror.results.wrong', '{title}: most jurors picked the other offer', {
                      title: one.title,
                    })}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function Ended({
  service,
  busy,
  onAsk,
}: {
  service: JurorService;
  busy: boolean;
  onAsk: (statement: string) => void;
}): React.ReactElement {
  const t = useT();
  const [statement, setStatement] = useState('');
  return (
    <>
      <p className="text-sm">
        {service.barred === 'points'
          ? t(
              'juror.ended.points',
              'Too many of your answers went against what nearly all other jurors said. That can happen in good faith.',
            )
          : t('juror.ended.bribery', 'Licio found that you took something for a vote.')}
      </p>
      {service.review !== 'none' ? (
        <p className="text-sm" role="status">
          {service.review === 'requested'
            ? t('juror.review.waiting', 'A person at Licio is going to look at it.')
            : t('juror.review.upheld', 'A person at Licio looked at it, and the decision stands.')}
        </p>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            onAsk(statement.trim());
          }}
        >
          <TextArea
            label={t('juror.review', 'Ask for a person to look at it')}
            value={statement}
            onChange={(event) => setStatement(event.target.value)}
            rows={4}
            maxLength={2000}
            helperText={t('juror.review.help', 'You can ask once. Say what they should know.')}
            required
          />
          <div>
            <Button type="submit" disabled={busy || statement.trim() === ''}>
              {t('juror.review.submit', 'Ask for a review')}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}

function Place({ juror }: { juror: JurorStatus }): React.ReactElement {
  const t = useT();
  const change = useJurorMutation();
  const deployment = useKnomosisDeploymentsQuery(true).data?.deployments[0]?.deployment_id ?? null;
  const { linked } = useLedgerWallets(deployment);
  const { account } = useSignedAction();
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { state, ineligible_reason: objection, service } = juror;
  const ready = objection === null && service.passed && service.barred === null;

  async function run(work: () => Promise<unknown>): Promise<void> {
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(failureText(e, t('juror.error', 'This could not be changed right now.')));
    }
  }
  const join = () =>
    run(async () => {
      const { address, walletId } = await account(linked);
      await change.mutateAsync({
        wallet_account_id: walletId,
        actor: address,
        accepts_public_record: true,
      });
    });

  const words = {
    none: t('juror.none', 'You are not a juror.'),
    joining: t('juror.joining', 'You are being added to the pool of jurors.'),
    juror: t(
      'juror.juror',
      'You are a juror. You can be drawn for grants that are set aside after about {when}.',
      {
        when: juror.drawn_from === null ? '' : new Date(juror.drawn_from).toLocaleDateString(),
      },
    ),
    leaving: t('juror.leaving', 'You are being taken out of the pool of jurors.'),
  };
  return (
    <section
      className="neu-inset flex flex-col gap-2 rounded-lg p-3"
      aria-label={t('juror.heading', 'Being a juror')}
    >
      <h2 className="text-base font-semibold">{t('juror.heading', 'Being a juror')}</h2>
      <p className="text-sm">
        {t(
          'juror.text',
          'Jurors are drawn by chance to settle disputes about held grants. You read what both sides wrote and pick the fairer of their two offers. You are paid for each vote, and never sit in a case of your own.',
        )}
      </p>
      <p className="text-sm text-ink-muted" role="status">
        {words[state]}
      </p>
      {objection === null ? null : <p className="text-sm text-ink-muted">{objection}</p>}
      {state === 'juror' || state === 'joining' ? (
        <div>
          <Button
            variant="ghost"
            disabled={change.isPending}
            onClick={() => void run(() => change.mutateAsync(null))}
          >
            {t('juror.leave', 'Stop being a juror')}
          </Button>
        </div>
      ) : ready ? (
        <>
          <Checkbox
            label={t(
              'juror.public',
              'I know that the ledger is public: anyone can see that my wallet is a juror’s and how it votes, for good.',
            )}
            checked={accepted}
            onCheckedChange={setAccepted}
          />
          <p className="text-sm text-ink-muted">
            {t(
              'juror.wallet',
              'Use a wallet of its own for this, so that nobody can link your votes to your other money.',
            )}
          </p>
          <div>
            <Button disabled={!accepted || change.isPending} onClick={() => void join()}>
              {t('juror.join', 'Become a juror')}
            </Button>
          </div>
        </>
      ) : null}
      {error === null ? null : (
        <p role="alert" className="text-sm text-error-on-soft">
          {error}
        </p>
      )}
    </section>
  );
}
