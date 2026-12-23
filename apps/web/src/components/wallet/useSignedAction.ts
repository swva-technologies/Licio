// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One wallet-signed action from its preview to its submission: sign what the
// preview shows, preflight it, and submit it behind a step-up.  The caller
// makes the preview, shows it, and says what happens in between and after.

import type { KnomosisPreflightRequest, LedgerTypedData, TransactionPreview } from '@licio/shared';
import { useState } from 'react';
import { useT } from '../../i18n/index.js';
import { ApiClientError } from '../../lib/api.js';
import { preflightKnomosisAction, submitKnomosisAction } from '../../lib/wallet-api.js';
import { discoverProviders, requestAccount, signTypedData } from '../../lib/wallet-signing.js';
import { useStepUpGate } from '../security/StepUpDialog/index.js';

export interface PreparedAction {
  /** What the server is told. */
  request: Omit<KnomosisPreflightRequest, 'signature'>;
  /** The wallet that signs, and the ledger action it signs. */
  address: string;
  payload: LedgerTypedData;
  preview: TransactionPreview;
}

interface Attempt extends PreparedAction {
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
    prepare: (action: PreparedAction) => setAttempt({ ...action, submitKey: crypto.randomUUID() }),
    cancel: () => setAttempt(null),

    /** The address the browser's wallet acts for. */
    async address(): Promise<string> {
      const address = await requestAccount(await browserWallet());
      if (address !== null) return address;
      throw new ActionStopped(t('wallet.sign.noProvider', 'No browser wallet is available.'));
    },

    /** Sign, preflight and submit; the id of the action the server recorded. */
    async send(beforeSubmit?: () => Promise<void>): Promise<string> {
      if (attempt === null) throw new Error('nothing was prepared');
      const { request, submitKey } = attempt;
      let { signed } = attempt;
      if (signed === undefined) {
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
      return submitted.action_record_id;
    },
  };
}
