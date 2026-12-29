// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What Licio's staff do about the juries (docs/planning/25-deals-and-juries.md,
// section 7): look again at a place that ended, read the votes behind a ruling that
// nearly everybody disagrees with, end a place for a proven bribe, and see who earned
// the bonus of the last quarter.

import type { JurorDecisionRequest, JuryOversight } from '@licio/shared';
import { useState } from 'react';
import { useT } from '../../i18n/index.js';
import { useJurorDecisionMutation, useJuryOversightQuery } from '../../lib/queries.js';
import { Button } from '../ui/Button/index.js';
import { Input } from '../ui/Input/index.js';
import { LoadingState } from '../ui/LoadingState/index.js';
import { TextArea } from '../ui/TextArea/index.js';
import { failureText } from '../wallet/useSignedAction.js';

export function JuryOversightPanel({
  Failure,
}: {
  Failure: React.ComponentType<{ error: unknown; onRetry: () => void }>;
}): React.ReactElement {
  const t = useT();
  const report = useJuryOversightQuery();
  if (report.isPending) return <LoadingState label={t('console.loading', 'Loading…')} />;
  if (report.isError) {
    return <Failure error={report.error} onRetry={() => void report.refetch()} />;
  }
  const { reviews, doubtful, bonus, quarter } = report.data;
  const day = (at: string) => new Date(at).toLocaleDateString();
  const offers = {
    payer: t('juries.payer', 'the room’s'),
    payee: t('juries.payee', 'the payee’s'),
  };
  return (
    <div className="flex flex-col gap-4">
      <Group
        heading={t('juries.reviews', 'Jurors who ask for a review')}
        none={t('juries.reviews.none', 'Nobody has asked for one.')}
        items={reviews.map((one) => ({
          key: one.user_id,
          content: <Review one={one} />,
        }))}
      />
      <Group
        heading={t('juries.doubtful', 'Rulings that nearly all others disagree with')}
        none={t('juries.doubtful.none', 'There are none from the last half year.')}
        items={doubtful.map((one) => ({
          key: one.proposal_id,
          content: (
            <>
              <h3 className="text-sm font-semibold">{one.title}</h3>
              <p className="text-sm">
                {t(
                  'juries.doubtful.text',
                  'The jury picked {ruled} offer. At least eleven of the fifteen who practised on it picked {answer}. That alone proves nothing about anybody.',
                  { ruled: offers[one.ruled], answer: offers[one.answer] },
                )}
              </p>
              <ul className="flex flex-col gap-1 text-sm">
                {one.votes.map((vote) => (
                  <li key={`${vote.user_id}/${vote.on_appeal}`} className="break-words">
                    {t('juries.vote', '{who} picked {choice} offer: {reasons}', {
                      who: vote.user_id,
                      choice: offers[vote.choice],
                      reasons: vote.reasons,
                    })}
                  </li>
                ))}
              </ul>
            </>
          ),
        }))}
      />
      <Removal />
      <Group
        heading={t('juries.bonus', 'Bonus for {from} to {to}', {
          from: day(quarter.from),
          to: day(quarter.to),
        })}
        none={t('juries.bonus.none', 'No juror did enough duty days.')}
        items={bonus.map((one) => ({
          key: one.user_id,
          content: (
            <p className="break-words text-sm">
              {one.ledger_account === null
                ? t('juries.bonus.left', '{who}: {days} duty days, no longer a juror', {
                    who: one.user_id,
                    days: one.duty_days,
                  })
                : t('juries.bonus.line', '{who}: {days} duty days, ledger account {account}', {
                    who: one.user_id,
                    days: one.duty_days,
                    account: one.ledger_account,
                  })}
            </p>
          ),
        }))}
      />
    </div>
  );
}

function Group({
  heading,
  none,
  items,
}: {
  heading: string;
  none: string;
  items: readonly { key: string; content: React.ReactNode }[];
}): React.ReactElement {
  return (
    <section aria-label={heading} className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{heading}</h2>
      {items.length === 0 ? (
        <p className="text-sm text-ink-muted">{none}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map(({ key, content }) => (
            <li key={key} className="neu-inset flex flex-col gap-2 rounded-lg p-3">
              {content}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Review({ one }: { one: JuryOversight['reviews'][number] }): React.ReactElement {
  const t = useT();
  const wrong = one.results.filter((result) => result.choice !== result.answer).length;
  return (
    <>
      <p className="break-words text-sm font-medium">{one.user_id}</p>
      <p className="text-sm">
        {one.barred === 'bribery'
          ? t('juries.review.bribery', 'Ended for a bribe: {why}', { why: one.ended_because ?? '' })
          : t(
              'juries.review.points',
              'Ended with {points} points: {wrong} of {all} answers were against a clear one.',
              { points: one.points, wrong, all: one.results.length },
            )}
      </p>
      <p className="whitespace-pre-wrap break-words text-sm">{one.statement}</p>
      <Decision
        userId={one.user_id}
        choices={[
          ['cleared', t('juries.clear', 'Let them back in')],
          ['upheld', t('juries.uphold', 'The decision stands')],
        ]}
      />
    </>
  );
}

function Removal(): React.ReactElement {
  const t = useT();
  const [userId, setUserId] = useState('');
  const heading = t('juries.bribe', 'End a place for a proven bribe');
  return (
    <section aria-label={heading} className="neu-inset flex flex-col gap-2 rounded-lg p-3">
      <h2 className="text-base font-semibold">{heading}</h2>
      <p className="text-sm">
        {t(
          'juries.bribe.text',
          'Only with evidence, such as a message or a payment. How somebody voted is not evidence.',
        )}
      </p>
      <Input
        label={t('juries.bribe.who', 'The juror’s user id')}
        value={userId}
        onChange={(event) => setUserId(event.target.value)}
        maxLength={36}
      />
      <Decision
        userId={userId.trim()}
        choices={[['bribery', t('juries.bribe.submit', 'End their place')]]}
      />
    </section>
  );
}

/** A decision about a juror, with the reason that is kept with it. */
function Decision({
  userId,
  choices,
}: {
  userId: string;
  choices: readonly (readonly [JurorDecisionRequest['decision'], string])[];
}): React.ReactElement {
  const t = useT();
  const decide = useJurorDecisionMutation();
  const [note, setNote] = useState('');
  return (
    <div className="flex flex-col gap-2">
      <TextArea
        label={t('juries.note', 'Why; the juror can ask for it')}
        value={note}
        onChange={(event) => setNote(event.target.value)}
        rows={3}
        maxLength={2000}
      />
      <div className="flex flex-wrap gap-2">
        {choices.map(([decision, label]) => (
          <Button
            key={decision}
            disabled={decide.isPending || note.trim() === '' || userId === ''}
            onClick={() => decide.mutate({ user_id: userId, decision, note: note.trim() })}
          >
            {label}
          </Button>
        ))}
      </div>
      {decide.isError ? (
        <p role="alert" className="text-sm text-error-on-soft">
          {failureText(decide.error, t('juries.error', 'This could not be decided right now.'))}
        </p>
      ) : null}
      {decide.isSuccess ? (
        <p role="status" className="text-sm">
          {t('juries.done', 'Done.')}
        </p>
      ) : null}
    </div>
  );
}
