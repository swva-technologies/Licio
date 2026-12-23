// SPDX-License-Identifier: AGPL-3.0-or-later
//
// GL.7 — a member joins or leaves the room's list of voters.  The list and every
// vote are public for good, so nobody joins without being told that first.

import { useState } from 'react';
import { useT } from '../../i18n/index.js';
import { useVoterMutation, useVoterRegistrationQuery } from '../../lib/queries.js';
import { Button } from '../ui/Button/index.js';
import { Checkbox } from '../ui/Checkbox/index.js';
import { failureText, useSignedAction } from '../wallet/useSignedAction.js';
import { useLedgerWallet } from './useRoomAction.js';

export function VoterRegistrationCard({
  roomId,
  deploymentId,
}: {
  roomId: string;
  deploymentId: string;
}): React.ReactElement | null {
  const t = useT();
  const registration = useVoterRegistrationQuery(roomId, true).data;
  const change = useVoterMutation(roomId);
  const { wallet } = useLedgerWallet(deploymentId);
  const { address } = useSignedAction();
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (registration === undefined) return null;
  const { state, ineligible_reason: objection } = registration;

  async function run(work: () => Promise<unknown>): Promise<void> {
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(failureText(e, t('room.voter.error', 'This could not be changed right now.')));
    }
  }

  const join = () =>
    run(async () => {
      if (wallet === undefined) {
        setError(
          t(
            'room.ledger.noWallet',
            'This needs a linked wallet on the room’s chain (Profile → Security).',
          ),
        );
        return;
      }
      await change.mutateAsync({
        wallet_account_id: wallet.wallet_account_id,
        actor: await address(),
        accepts_public_record: true,
      });
    });

  const words = {
    none: t('room.voter.none', 'You are not a voter in this room.'),
    registering: t('room.voter.registering', 'You are being added to the list of voters.'),
    registered: t(
      'room.voter.registered',
      'You are a voter in this room, for votes opened after you joined.',
    ),
    leaving: t('room.voter.leaving', 'You are being taken off the list of voters.'),
  };

  return (
    <section
      className="neu-inset flex flex-col gap-2 rounded-lg p-3"
      aria-label={t('room.voter.heading', 'Voting')}
    >
      <h3 className="text-sm font-medium">{t('room.voter.heading', 'Voting')}</h3>
      <p className="text-sm text-ink-muted" role="status">
        {words[state]}
      </p>
      {objection !== null ? <p className="text-sm text-ink-muted">{objection}</p> : null}
      {state === 'registered' || state === 'registering' ? (
        <div>
          <Button
            variant="ghost"
            disabled={change.isPending}
            onClick={() => void run(() => change.mutateAsync(null))}
          >
            {t('room.voter.leave', 'Stop being a voter')}
          </Button>
        </div>
      ) : objection === null ? (
        <>
          <Checkbox
            label={t(
              'room.voter.public',
              'I know that the ledger is public: anyone can see that my wallet votes here and how, for good.',
            )}
            checked={accepted}
            onCheckedChange={setAccepted}
          />
          <div>
            <Button disabled={!accepted || change.isPending} onClick={() => void join()}>
              {t('room.voter.join', 'Become a voter')}
            </Button>
          </div>
        </>
      ) : null}
      {error !== null ? (
        <p role="alert" className="text-sm text-error-on-soft">
          {error}
        </p>
      ) : null}
    </section>
  );
}
