// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A person's data in the treasuries (GDPR): what the export has, and what the
// deletion of an account takes away.  A room's financial history stays, without
// saying whose it was; what the ledger has is public for good.

import { KNOMOSIS_PIN } from '../knomosis/pin.js';
import type { TreasuryServices } from './services.js';

export async function exportTreasuryData(
  { dealFiles, jurors }: Pick<TreasuryServices, 'dealFiles' | 'jurors'>,
  userId: string,
): Promise<{ deal_files: unknown[]; juror_places: unknown[] }> {
  const files = await dealFiles.listByAuthor(userId);
  const places = await Promise.all(
    KNOMOSIS_PIN.deployments.map((one) => jurors.getByUser(one.deployment_id, userId)),
  );
  return {
    deal_files: files.map((file) => ({
      proposal_id: file.proposalId,
      side: file.side,
      body: file.body,
      summary: file.summary,
      filed: file.filed,
      updated_at: file.updatedAt,
    })),
    juror_places: places
      .filter((juror) => juror !== null)
      .map((juror) => ({
        deployment_id: juror.deploymentId,
        wallet_account_id: juror.walletAccountId,
        ledger_account: juror.actorId,
        wanted: juror.wanted,
        place: juror.place,
        updated_at: juror.updatedAt,
      })),
  };
}

export async function eraseTreasuryData(
  services: Pick<TreasuryServices, 'intents' | 'voters' | 'dealFiles' | 'jurors'>,
  userId: string,
): Promise<void> {
  // The tombstoned users row never fires payment_intent's SET NULL.
  await services.intents.anonymizeUser(userId);
  // The registrar takes the accounts off the lists of voters and jurors.
  await services.voters.withdrawUser(userId);
  await services.jurors.withdrawUser(userId);
  await services.dealFiles.eraseAuthor(userId);
}
