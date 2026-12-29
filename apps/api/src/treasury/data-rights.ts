// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A person's data in the treasuries (GDPR): what the export has, and what the
// deletion of an account takes away.  A room's financial history stays, without
// saying whose it was; what the ledger has is public for good.

import { KNOMOSIS_PIN } from '../knomosis/pin.js';
import type { TreasuryServices } from './services.js';

export async function exportTreasuryData(
  { dealFiles, jurors, duty }: Pick<TreasuryServices, 'dealFiles' | 'jurors' | 'duty'>,
  userId: string,
): Promise<
  Record<
    'deal_files' | 'juror_places' | 'juror_draws' | 'juror_votes' | 'practice' | 'juror_history',
    unknown[]
  >
> {
  const files = await dealFiles.listByAuthor(userId);
  const places = await Promise.all(
    KNOMOSIS_PIN.deployments.map((one) => jurors.listByUser(one.deployment_id, userId)),
  );
  return {
    deal_files: files.map((file) => ({
      proposal_id: file.proposalId,
      side: file.side,
      // The account of a side can change hands, so another person may have written one.
      body: file.authorUserId === userId ? file.body : null,
      summary: file.authorUserId === userId ? file.summary : null,
      filed: file.filed,
      reply: file.replyAuthorUserId === userId ? file.reply : null,
      offer: file.offer,
      updated_at: file.updatedAt,
    })),
    juror_places: places.flat().map((juror) => ({
      deployment_id: juror.deploymentId,
      wallet_account_id: juror.walletAccountId,
      ledger_account: juror.actorId,
      wanted: juror.wanted,
      place: juror.place,
      updated_at: juror.updatedAt,
    })),
    juror_draws: (await duty.drawsOf(userId)).map((id) => ({ proposal_id: id })),
    juror_votes: (await duty.opinionsBy(userId)).map((one) => ({
      proposal_id: one.proposalId,
      on_appeal: one.onAppeal,
      choice: one.choice,
      reasons: one.reasons,
      cast: one.cast,
      updated_at: one.updatedAt,
    })),
    practice: (await duty.asked(userId)).map((one) => ({
      case_id: one.caseId,
      week: one.week,
      asked_at: one.askedAt,
      choice: one.choice,
      answered_at: one.answeredAt,
    })),
    juror_history: (await duty.eventsOf(userId)).map(({ kind, week, note, at }) => ({
      kind,
      week,
      note,
      at,
    })),
  };
}

export async function eraseTreasuryData(
  services: Pick<TreasuryServices, 'intents' | 'voters' | 'dealFiles' | 'jurors' | 'duty' | 'now'>,
  userId: string,
): Promise<void> {
  // The tombstoned users row never fires payment_intent's SET NULL.
  await services.intents.anonymizeUser(userId);
  // The registrar takes the accounts off the lists of voters and jurors.
  await services.voters.withdrawUser(userId);
  await services.jurors.withdrawUser(userId, new Date(services.now()).toISOString());
  // What this person wrote goes, also where it became a practice case, or becomes
  // one while this runs: no case is made of a file that is erased.
  const files = await services.dealFiles.listByAuthor(userId);
  const withhold = async () => {
    for (const { proposalId } of files) await services.duty.withholdCase(proposalId);
  };
  await withhold();
  await services.dealFiles.eraseAuthor(userId);
  await withhold();
  await services.duty.eraseUser(userId);
}
