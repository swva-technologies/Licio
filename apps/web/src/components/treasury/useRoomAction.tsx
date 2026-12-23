// SPDX-License-Identifier: AGPL-3.0-or-later
//
// GL.7 — one of a member's actions in their room on the ledger.  The server
// writes the message, this checks that it is the action the member asked for,
// and the preview shows every field the wallet will sign.

import {
  assembleTransactionPreview,
  formatMinorUnits,
  KNOMOSIS_ASSET_DECIMALS,
  type LedgerVoteChoice,
  ledgerTreasuryAccount,
  ledgerTypedDataFor,
  type RoomActionType,
} from '@licio/shared';
import { useState } from 'react';
import { useT } from '../../i18n/index.js';
import {
  useKnomosisManifestQuery,
  useRefreshRoomGovernance,
  useWalletsQuery,
} from '../../lib/queries.js';
import { draftRoomAction } from '../../lib/treasury-api.js';
import { StepUpDialog } from '../security/StepUpDialog/index.js';
import { TransactionPreviewCard } from '../wallet/TransactionPreview.js';
import { failureText, useSignedAction } from '../wallet/useSignedAction.js';

export interface LedgerRoomContext {
  roomId: string;
  roomName?: string | undefined;
  deploymentId: string;
  /** Null while the room is not open on the ledger. */
  treasuryAccount: string | null;
}

export interface RoomActionChoice {
  proposalId?: string;
  choice?: LedgerVoteChoice;
  exitAddress?: string;
}

/** The linked wallet that acts on a deployment, if there is one. */
export function useLedgerWallet(deploymentId: string | null) {
  const manifest = useKnomosisManifestQuery(deploymentId).data;
  const wallets = useWalletsQuery(deploymentId !== null).data?.items ?? [];
  const wallet = wallets.find(
    (item) => item.unlink_state === 'active' && item.chain_id === manifest?.chain_id,
  );
  return { manifest, wallet };
}

export function useRoomAction(
  room: LedgerRoomContext,
  onSent?: (message: Readonly<Record<string, string>>) => void,
) {
  const t = useT();
  const { manifest, wallet } = useLedgerWallet(room.deploymentId);
  const signing = useSignedAction();
  const refresh = useRefreshRoomGovernance(room.roomId);
  const [message, setMessage] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  async function run(work: () => Promise<void>, fallback: string): Promise<void> {
    setError(null);
    setSent(false);
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(failureText(e, fallback));
    } finally {
      setBusy(false);
    }
  }

  const reversibility = (action: RoomActionType): string => {
    switch (action) {
      case 'proposal_vote':
        return t('room.ledger.final.vote', 'A vote cannot be changed once it is cast.');
      case 'proposal_cancel':
        return t('room.ledger.final.cancel', 'A cancelled proposal cannot be opened again.');
      case 'grant_payout':
        return t('room.ledger.final.payout', 'A payout cannot be taken back.');
      default:
        return t(
          'room.ledger.final.other',
          'This cannot be undone; only a later vote can change it.',
        );
    }
  };

  async function prepare(action: RoomActionType, chosen: RoomActionChoice): Promise<void> {
    if (manifest === undefined || wallet === undefined) {
      setError(
        t(
          'room.ledger.noWallet',
          'This needs a linked wallet on the room’s chain (Profile → Security).',
        ),
      );
      return;
    }
    await run(
      async () => {
        const address = await signing.address();
        const drafted = await draftRoomAction(room.roomId, {
          action_type: action,
          deployment_id: room.deploymentId,
          actor: address,
          proposal_id: chosen.proposalId ?? null,
          choice: chosen.choice ?? null,
          exit_address: chosen.exitAddress ?? null,
        });
        const asked = { ...chosen, roomId: room.roomId, actor: address };
        for (const [name, value] of Object.entries(asked)) {
          if (drafted[name]?.toLowerCase() !== value.toLowerCase()) {
            throw new Error(`the server wrote another ${name}`);
          }
        }
        const payload = ledgerTypedDataFor(action, drafted, {
          resources: manifest.resources,
          treasuryAccount:
            room.treasuryAccount ?? ledgerTreasuryAccount(drafted['ledgerRoom'] ?? ''),
          salt: manifest.ledger_salt,
        });
        const { asset, amount } = drafted;
        const decimals = KNOMOSIS_ASSET_DECIMALS[asset ?? ''];
        const preview = assembleTransactionPreview(action, payload, drafted, {
          roomName: room.roomName ?? room.roomId,
          estimatedFee: t('room.ledger.fee', 'None; it uses your account’s action budget'),
          reversibilityStatement: reversibility(action),
          timelock: null,
          jurisdictionStatus: t('room.deposit.jurisdiction', 'Checked at preflight'),
          riskLabel: 'normal',
          chainName: manifest.chain_name,
          relatedLink: null,
          supportContact: 'https://licio.app/help',
          displayAmount:
            amount === undefined || decimals === undefined
              ? null
              : formatMinorUnits(amount, decimals),
        });
        setMessage(drafted);
        signing.prepare({
          request: {
            action_type: action,
            room_id: room.roomId,
            deployment_id: room.deploymentId,
            wallet_account_id: wallet.wallet_account_id,
            typed_data_message: drafted,
          },
          address,
          payload,
          preview,
        });
      },
      t('room.ledger.prepareError', 'This could not be prepared.'),
    );
  }

  const send = (): Promise<void> =>
    run(
      async () => {
        await signing.send();
        signing.cancel();
        setSent(true);
        refresh();
        onSent?.(message);
      },
      t('room.ledger.sendError', 'This could not be sent to the ledger.'),
    );

  return {
    busy,
    start: (action: RoomActionType, chosen: RoomActionChoice = {}) => void prepare(action, chosen),
    /** The preview to sign, in place of the buttons; null while there is none. */
    preview:
      signing.preview === null ? null : (
        <>
          <TransactionPreviewCard
            preview={signing.preview}
            onSign={() => void send()}
            onCancel={() => {
              signing.cancel();
              setError(null);
            }}
            signing={busy}
          />
          <StepUpDialog {...signing.dialog} />
        </>
      ),
    status: (
      <>
        {sent ? (
          <p role="status" className="text-sm text-ink-muted">
            {t('room.ledger.sent', 'Sent. It shows here once the ledger has it.')}
          </p>
        ) : null}
        {error !== null ? (
          <p role="alert" className="text-sm text-error-on-soft">
            {error}
          </p>
        ) : null}
      </>
    ),
  };
}
