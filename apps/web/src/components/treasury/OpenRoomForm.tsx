// SPDX-License-Identifier: AGPL-3.0-or-later
//
// GL.7 — the steward opens the room on the ledger, then attaches it.  Two steps,
// because the ledger answers later: the wallet signs the room's charter, voting
// rules and officers, and once the ledger has the room Licio checks that they
// are this room's and records the treasury.

import {
  KNOMOSIS_ASSET_DECIMALS,
  type KnomosisManifestResponse,
  parseHumanAmountToMinorUnits,
} from '@licio/shared';
import { useState } from 'react';
import { useT } from '../../i18n/index.js';
import { useCreateTreasuryMutation } from '../../lib/queries.js';
import { Button } from '../ui/Button/index.js';
import { Input } from '../ui/Input/index.js';
import { Select } from '../ui/Select/index.js';
import { failureText } from '../wallet/useSignedAction.js';
import { useLedgerWallets, useRoomAction } from './useRoomAction.js';

export interface OpenRoomFormProps {
  roomId: string;
  roomName?: string | undefined;
  deploymentId: string;
}

export function OpenRoomForm({ roomId, roomName, deploymentId }: OpenRoomFormProps) {
  const t = useT();
  const [exitAddress, setExitAddress] = useState('');
  const [ledgerRoom, setLedgerRoom] = useState('');
  const { manifest } = useLedgerWallets(deploymentId);
  const action = useRoomAction({ roomId, roomName, deploymentId, treasuryAccount: null }, (sent) =>
    setLedgerRoom(sent['ledgerRoom'] ?? ''),
  );

  if (action.preview !== null) {
    return (
      <div className="flex flex-col gap-2">
        {action.preview}
        {action.status}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <form
        className="flex flex-col gap-3"
        aria-label={t('room.open.heading', 'Open the room on the ledger')}
        onSubmit={(event) => {
          event.preventDefault();
          action.start('room_open', { exitAddress: exitAddress.trim() });
        }}
      >
        <h3 className="text-sm font-medium">
          {t('room.open.heading', 'Open the room on the ledger')}
        </h3>
        <p className="text-sm text-ink-muted">
          {t(
            'room.open.body',
            'The room’s money and votes are kept on the Knomosis ledger. Your wallet signs the charter and the voting rules, and becomes the steward’s.',
          )}
        </p>
        <Input
          label={t('room.open.exit', 'Ethereum address the money goes to if the ledger stops')}
          value={exitAddress}
          onChange={(event) => setExitAddress(event.target.value)}
          pattern="0x[0-9a-fA-F]{40}"
          maxLength={42}
          required
        />
        <div>
          <Button type="submit" disabled={action.busy || exitAddress.trim() === ''}>
            {t('room.open.review', 'Review and sign')}
          </Button>
        </div>
        {action.status}
      </form>
      {manifest === undefined ? null : (
        <AttachForm
          roomId={roomId}
          manifest={manifest}
          ledgerRoom={ledgerRoom}
          onLedgerRoom={setLedgerRoom}
        />
      )}
    </div>
  );
}

const PERIODS = { day: '86400', week: '604800', month: '2592000' } as const;

function AttachForm({
  roomId,
  manifest,
  ledgerRoom,
  onLedgerRoom,
}: {
  roomId: string;
  manifest: KnomosisManifestResponse;
  ledgerRoom: string;
  onLedgerRoom: (room: string) => void;
}): React.ReactElement {
  const t = useT();
  const attach = useCreateTreasuryMutation(roomId);
  const assets = Object.keys(manifest.resources);
  const [asset, setAsset] = useState(assets[0] ?? '');
  const [perDeposit, setPerDeposit] = useState('');
  const [perMember, setPerMember] = useState('');
  const [perRoom, setPerRoom] = useState('');
  const [period, setPeriod] = useState<string>(PERIODS.month);
  const [invalid, setInvalid] = useState(false);

  function submit(): void {
    const decimals = KNOMOSIS_ASSET_DECIMALS[asset];
    const [deposit, member, room] = [perDeposit, perMember, perRoom].map((text) =>
      decimals === undefined ? text.trim() : parseHumanAmountToMinorUnits(text, decimals),
    );
    setInvalid(!deposit || !member || !room);
    if (!deposit || !member || !room) return;
    attach.mutate({
      deployment_id: manifest.deployment_id,
      ledger_room: ledgerRoom.trim(),
      accepted_assets: [asset],
      deposit_limits: {
        per_deposit_max: deposit,
        per_user_per_period: member,
        per_room_per_period: room,
        period_seconds: Number(period),
      },
    });
  }

  const limits = [
    [t('room.attach.perDeposit', 'Most in one deposit'), perDeposit, setPerDeposit],
    [t('room.attach.perMember', 'Most from one member in the period'), perMember, setPerMember],
    [t('room.attach.perRoom', 'Most from everybody in the period'), perRoom, setPerRoom],
  ] as const;

  return (
    <form
      className="flex flex-col gap-3"
      aria-label={t('room.attach.heading', 'Connect the ledger room')}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <h3 className="text-sm font-medium">{t('room.attach.heading', 'Connect the ledger room')}</h3>
      <p className="text-sm text-ink-muted">
        {t(
          'room.attach.body',
          'Once the ledger has the room, connect it here and set how much it takes in.',
        )}
      </p>
      <Input
        label={t('room.attach.number', 'Room number on the ledger')}
        value={ledgerRoom}
        onChange={(event) => onLedgerRoom(event.target.value)}
        inputMode="numeric"
        maxLength={20}
        required
      />
      <div className="flex flex-wrap gap-3">
        <Select
          label={t('room.deposit.asset', 'Asset')}
          value={asset}
          onValueChange={setAsset}
          options={assets.map((code) => ({ value: code, label: code }))}
          className="min-w-32"
        />
        <Select
          label={t('room.attach.period', 'Period')}
          value={period}
          onValueChange={setPeriod}
          options={[
            { value: PERIODS.day, label: t('room.attach.day', 'One day') },
            { value: PERIODS.week, label: t('room.attach.week', 'One week') },
            { value: PERIODS.month, label: t('room.attach.month', '30 days') },
          ]}
          className="min-w-32"
        />
      </div>
      {limits.map(([label, value, change]) => (
        <Input
          key={label}
          label={label}
          value={value}
          onChange={(event) => change(event.target.value)}
          inputMode="decimal"
          required
        />
      ))}
      <div>
        <Button type="submit" disabled={attach.isPending || ledgerRoom.trim() === ''}>
          {t('room.attach.submit', 'Connect')}
        </Button>
      </div>
      {invalid ? (
        <p role="alert" className="text-sm text-error-on-soft">
          {t('room.deposit.badAmount', 'Enter a valid amount for this asset.')}
        </p>
      ) : null}
      {attach.isError ? (
        <p role="alert" className="text-sm text-error-on-soft">
          {failureText(
            attach.error,
            t('room.attach.error', 'The ledger room could not be connected.'),
          )}
        </p>
      ) : null}
    </form>
  );
}
