// SPDX-License-Identifier: AGPL-3.0-or-later
//
// GL.7 — one of a member's actions in their room on the ledger, or a step of one
// of its held grants.  The server writes the message, this checks that it is the
// action the member asked for, and the preview shows every field the wallet will
// sign.

import {
  assembleTransactionPreview,
  formatMinorUnits,
  isDealStep,
  KNOMOSIS_ASSET_DECIMALS,
  LEDGER_SIDES,
  LEDGER_VOTE_CHOICES,
  type LedgerSide,
  type LedgerVoteChoice,
  ledgerTreasuryAccount,
  ledgerTypedDataFor,
  type RoomActionType,
} from '@licio/shared';
import { useState } from 'react';
import { useT } from '../../i18n/index.js';
import { draftDealStep } from '../../lib/deals-api.js';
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
  choice?: LedgerVoteChoice | LedgerSide;
  payeeShare?: string;
  exitAddress?: string;
  /** Why a juror votes so.  It is not part of what is signed. */
  reasons?: string;
}

/** A deployment, and the linked wallets that act on it. */
export function useLedgerWallets(deploymentId: string | null) {
  const manifest = useKnomosisManifestQuery(deploymentId).data;
  const wallets = useWalletsQuery(deploymentId !== null).data?.items ?? [];
  const linked = wallets.filter(
    (item) => item.unlink_state === 'active' && item.chain_id === manifest?.chain_id,
  );
  return { manifest, linked };
}

/** Have the server write the message for an action. */
function draft(
  room: LedgerRoomContext,
  action: RoomActionType,
  actor: string,
  { proposalId, choice, payeeShare, exitAddress, reasons }: RoomActionChoice,
): Promise<Record<string, string>> {
  if (isDealStep(action)) {
    return draftDealStep(proposalId ?? '', {
      action_type: action,
      actor,
      payee_share: payeeShare ?? null,
      choice: LEDGER_SIDES.find((side) => side === choice) ?? null,
      reasons: reasons ?? null,
    });
  }
  return draftRoomAction(room.roomId, {
    action_type: action,
    deployment_id: room.deploymentId,
    actor,
    proposal_id: proposalId ?? null,
    choice: LEDGER_VOTE_CHOICES.find((one) => one === choice) ?? null,
    exit_address: exitAddress ?? null,
  });
}

export function useRoomAction(
  room: LedgerRoomContext,
  onSent?: (message: Readonly<Record<string, string>>) => void,
) {
  const t = useT();
  const { manifest, linked } = useLedgerWallets(room.deploymentId);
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
      case 'deal_ballot':
        return t('room.ledger.final.vote', 'A vote cannot be changed once it is cast.');
      case 'proposal_cancel':
        return t('room.ledger.final.cancel', 'A cancelled proposal cannot be opened again.');
      case 'deal_accept':
        return t('deal.final.accept', 'Once accepted, the grant is settled by its terms alone.');
      case 'deal_offer':
        return t('deal.final.offer', 'An offer cannot be changed once it is made.');
      case 'deal_appeal':
        return t('deal.final.appeal', 'An appeal cannot be taken back.');
      case 'deal_opening':
        return t(
          'deal.final.opening',
          'The money then stays set aside until the grant is settled by its terms.',
        );
      case 'deal_close':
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
    await run(
      async () => {
        if (manifest === undefined) throw new Error('the ledger is not known yet');
        const { address, walletId } = await signing.account(linked);
        const drafted = await draft(room, action, address, chosen);
        const { reasons: _, ...signed } = chosen;
        const asked = { ...signed, roomId: room.roomId, actor: address };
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
        await signing.prepare({
          request: {
            action_type: action,
            room_id: room.roomId,
            deployment_id: room.deploymentId,
            wallet_account_id: walletId,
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
            conditions={signing.conditions}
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
            {t('room.ledger.sent', 'Sent. It shows here in a moment.')}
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
