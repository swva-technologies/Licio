// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The wallet-signed Knomosis action types (WS-L.2.4d; SPEC §17.3.2/§17.3.3),
// alone in a module that imports NOTHING.  `scripts/knomosis-pin-checks.ts` is
// deliberately dependency-free and reads the list from here by relative path,
// so the CI pin gate and the registry in `typed-data.ts` cannot disagree on it.

/** Each is one action of the ledger's. */
export const KNOMOSIS_SIGNED_ACTION_TYPES = [
  'treasury_deposit',
  'bounty_contribution',
  'room_open',
  'payout_proposal',
  'charter_proposal',
  'officers_proposal',
  'proposal_vote',
  'proposal_cancel',
  'grant_payout',
  'charter_update',
  'steward_rotation',
  'deal_proposal',
  'deal_opening',
  'deal_accept',
  'deal_offer',
  'deal_ballot',
  'deal_appeal',
  'deal_close',
] as const;

export type KnomosisSignedActionType = (typeof KNOMOSIS_SIGNED_ACTION_TYPES)[number];
