// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M.5.2b — the accounting/tax export.  Rows are generated ONLY from
// settled history (finalized deposits, payouts the ledger made); assets whose LATEST reconciliation snapshot is divergent are
// EXCLUDED and counted in `excluded_unreconciled` — flagged, never silently
// included.  Values are event-time records (the quote captured on the intent),
// never live rates; USD equivalents are null until a rate oracle ships (an
// honest null beats a fabricated valuation).  Access control (stewards +
// authorized finance/compliance staff) is enforced at the route.

import type { AccountingExportResponse, AccountingExportRow } from '@licio/shared';
import type { GovernanceProposalStore } from '../knomosis/stores.js';
import { effectOf, givenBack, takenBy } from './payouts-made.js';
import { type TreasuryGovernanceError, tgErr } from './profile.js';
import type { PaymentIntentStore, SnapshotStore, TreasuryStore } from './stores.js';
import { allIntentsForTreasury } from './treasury-reconciliation.js';

export interface ExportDeps {
  treasuries: TreasuryStore;
  intents: PaymentIntentStore;
  snapshots: SnapshotStore;
  proposals: GovernanceProposalStore;
  now: () => number;
}

export async function buildAccountingExport(
  deps: ExportDeps,
  input: { roomId: string; periodStartIso: string; periodEndIso: string },
): Promise<TreasuryGovernanceError | { ok: true; export: AccountingExportResponse }> {
  const treasury = await deps.treasuries.getByRoom(input.roomId);
  if (treasury === null) return tgErr(404, 'no_treasury', 'This room has no treasury.');
  const startMs = Date.parse(input.periodStartIso);
  const endMs = Date.parse(input.periodEndIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) {
    return tgErr(400, 'invalid_period', 'The export period is invalid.');
  }

  // Reconciliation status per asset (the latest snapshot decides inclusion).
  const assetResult = new Map<string, 'synced' | 'explained' | 'divergent'>();
  // The FULL history via keyset pages — a newest-N slice would silently drop
  // rows from older export periods on busy treasuries (tax records must be
  // complete or explicitly excluded, never truncated).
  const intents = await allIntentsForTreasury(deps.intents, treasury.treasuryId);
  const payouts = (
    await deps.proposals.listLedgerPayouts(input.roomId, input.periodStartIso)
  ).filter((row) => row.executedAt !== null);
  for (const asset of new Set([...intents, ...payouts].map((row) => row.asset ?? ''))) {
    const latest = await deps.snapshots.latestByTreasuryAsset(treasury.treasuryId, asset);
    // NO snapshot yet ⇒ the asset has never passed zero-or-explained
    // reconciliation: its rows are EXCLUDED + counted, never exported on faith.
    assetResult.set(asset, latest?.result ?? 'divergent');
  }

  const rows: AccountingExportRow[] = [];
  let excluded = 0;
  const add = (row: Omit<AccountingExportRow, 'reconciliation_result'>): void => {
    const at = Date.parse(row.occurred_at);
    if (at < startMs || at >= endMs) return;
    const result = assetResult.get(row.asset) ?? 'divergent';
    // Flagged via excluded_unreconciled, never silently included.
    if (result === 'divergent') excluded += 1;
    else rows.push({ ...row, reconciliation_result: result });
  };
  for (const intent of intents) {
    if (intent.executionState !== 'finalized') continue;
    add({
      event_kind: 'deposit',
      receipt_id: intent.receiptId,
      tx_hash: null, // populated once the indexer exposes per-intent hashes
      asset: intent.asset,
      amount: intent.amount,
      usd_equivalent_at_event: null,
      category: null,
      occurred_at: intent.updatedAt,
    });
  }
  for (const payout of payouts) {
    // A held grant leaves the treasury whole, and what its closing gives back
    // returns at that time: a period that is over stays as it was reported.
    const movements = [
      ['disbursement', takenBy(effectOf(payout)), payout.executedAt],
      ['return', givenBack(payout), payout.ledgerResultAt],
    ] as const;
    for (const [event_kind, amount, occurred_at] of movements) {
      if (occurred_at == null || amount === '0') continue;
      add({
        event_kind,
        receipt_id: null,
        tx_hash: null,
        // An asset Licio has no name for was never reconciled, so it is excluded.
        asset: payout.asset ?? '',
        amount,
        usd_equivalent_at_event: null,
        category: payout.proposalType,
        occurred_at,
      });
    }
  }
  rows.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  return {
    ok: true,
    export: {
      treasury_id: treasury.treasuryId,
      period_start: new Date(startMs).toISOString(),
      period_end: new Date(endMs).toISOString(),
      export_schema_version: 1,
      rows,
      excluded_unreconciled: excluded,
    },
  };
}
