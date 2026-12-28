// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One wallet-signed action from its preview to its submission: ask the ledger
// whether it would run, sign what the preview shows, preflight it, and submit it
// behind a step-up.  The caller makes the preview, shows it with the ledger's
// conditions, and says what happens in between and after.

import {
  type KnomosisCheckRequest,
  type LedgerCondition,
  type LedgerTypedData,
  type TransactionPreview,
  truncateForDisplay,
  type WalletSummary,
} from '@licio/shared';
import { useState } from 'react';
import { useT } from '../../i18n/index.js';
import { ApiClientError } from '../../lib/api.js';
import {
  checkKnomosisAction,
  preflightKnomosisAction,
  submitKnomosisAction,
} from '../../lib/wallet-api.js';
import { discoverProviders, requestAccount, signTypedData } from '../../lib/wallet-signing.js';
import { useStepUpGate } from '../security/StepUpDialog/index.js';

export interface PreparedAction {
  /** What the server is told. */
  request: KnomosisCheckRequest;
  /** The wallet that signs, and the ledger action it signs. */
  address: string;
  payload: LedgerTypedData;
  preview: TransactionPreview;
}

interface Attempt extends PreparedAction {
  /** What the ledger asks of it, as of the last time it was asked. */
  conditions: readonly LedgerCondition[];
  /** The submit's idempotency key (WS-L.3.2a): one for each attempt, so that a
   *  retry after a lost answer replays the one action. */
  submitKey: string;
  /** Set once a preflight has succeeded.  A retry sends this again instead of
   *  signing and preflighting anew: the first submit already holds the account's
   *  nonce, so a second preflight would be refused before the replay could
   *  recover the action. */
  signed?: { preflight_token: string; signature: string };
}

/** The action stopped for a reason that is already worded for the reader. */
class ActionStopped extends Error {}

/** The ledger declined the action for good; only a new one can do better. */
export class ActionDeclined extends ActionStopped {}

/** The words to show for a failure. */
export const failureText = (error: unknown, fallback: string): string =>
  error instanceof ActionStopped || error instanceof ApiClientError ? error.message : fallback;

export function useSignedAction() {
  const t = useT();
  const gate = useStepUpGate();
  const [attempt, setAttempt] = useState<Attempt | null>(null);

  async function browserWallet() {
    const [found] = await discoverProviders();
    if (found === undefined) {
      throw new ActionStopped(t('wallet.sign.noProvider', 'No browser wallet is available.'));
    }
    return found.provider;
  }

  return {
    preview: attempt?.preview ?? null,
    dialog: gate.dialog,
    conditions: attempt?.conditions ?? [],

    async prepare(action: PreparedAction): Promise<void> {
      const { conditions } = await checkKnomosisAction(action.request);
      setAttempt({ ...action, conditions, submitKey: crypto.randomUUID() });
    },
    cancel: () => setAttempt(null),

    /** The address the browser's wallet acts for, and which of the member's
     *  linked wallets that is. */
    async account(
      linked: readonly WalletSummary[],
    ): Promise<{ address: string; walletId: string }> {
      if (linked.length === 0) {
        throw new ActionStopped(
          t(
            'wallet.sign.noneLinked',
            'This needs a linked wallet on the room’s chain (Profile → Security).',
          ),
        );
      }
      const address = await requestAccount(await browserWallet());
      if (address === null) {
        throw new ActionStopped(t('wallet.sign.noProvider', 'No browser wallet is available.'));
      }
      // The server never sends a whole address.  Two that look alike are told
      // apart there, by the hash it keeps.
      const shown = truncateForDisplay(address.toLowerCase());
      const wallet = linked.find((item) => item.address_truncated.toLowerCase() === shown);
      if (wallet === undefined) {
        throw new ActionStopped(
          t(
            'wallet.sign.notLinked',
            'The account selected in your browser wallet is not one you have linked here. Select a linked one, or link it first (Profile → Security).',
          ),
        );
      }
      return { address, walletId: wallet.wallet_account_id };
    },

    /** Sign, preflight and submit; the id of the action the server recorded. */
    async send(beforeSubmit?: () => Promise<void>): Promise<string> {
      if (attempt === null) throw new Error('nothing was prepared');
      const { request, submitKey } = attempt;
      let { signed } = attempt;
      if (signed === undefined) {
        // The preview may be old, and a signature for nothing helps nobody.
        const { runs, conditions } = await checkKnomosisAction(request);
        setAttempt((current) => (current === null ? null : { ...current, conditions }));
        if (!runs) {
          throw new ActionStopped(
            t('wallet.sign.wouldRefuse', 'The ledger would refuse this now. Nothing was signed.'),
          );
        }
        const signature = await signTypedData({
          provider: await browserWallet(),
          address: attempt.address,
          payload: attempt.payload,
        });
        if (signature === null) {
          throw new ActionStopped(t('wallet.sign.rejected', 'The wallet did not sign it.'));
        }
        const preflight = await preflightKnomosisAction({ ...request, signature });
        if (preflight.result === 'fail') throw new ActionStopped(preflight.human_message);
        const kept = { preflight_token: preflight.preflight_token, signature };
        signed = kept;
        // Unless it was cancelled meanwhile.
        setAttempt((current) => (current === null ? null : { ...current, signed: kept }));
      }
      const submission = { ...request, ...signed, idempotency_key: submitKey };
      await beforeSubmit?.();
      const submitted = await gate.guard(() => submitKnomosisAction(submission));
      if (submitted.submission_state === 'failed') {
        // This attempt's key would only replay the refusal.
        setAttempt(null);
        throw new ActionDeclined(
          submitted.human_message ??
            t('wallet.sign.declined', 'The ledger declined this action. Nothing was changed.'),
        );
      }
      return submitted.action_record_id;
    },
  };
}
