// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A person's place in the pool of jurors, the cases they are drawn for, and the
// held grants they are a side of.

import { formatMinorUnits, type JurorStatus, KNOMOSIS_ASSET_DECIMALS } from '@licio/shared';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../i18n/index.js';
import { useJurorMutation, useKnomosisDeploymentsQuery } from '../../lib/queries.js';
import { useLedgerWallets } from '../treasury/useRoomAction.js';
import { Button } from '../ui/Button/index.js';
import { Checkbox } from '../ui/Checkbox/index.js';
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

function Place({ juror }: { juror: JurorStatus }): React.ReactElement {
  const t = useT();
  const change = useJurorMutation();
  const deployment = useKnomosisDeploymentsQuery(true).data?.deployments[0]?.deployment_id ?? null;
  const { linked } = useLedgerWallets(deployment);
  const { account } = useSignedAction();
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { state, ineligible_reason: objection } = juror;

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
      ) : objection === null ? (
        <>
          <Checkbox
            label={t(
              'juror.public',
              'I know that the ledger is public: anyone can see that my wallet is a juror’s and how it votes, for good.',
            )}
            checked={accepted}
            onCheckedChange={setAccepted}
          />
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
