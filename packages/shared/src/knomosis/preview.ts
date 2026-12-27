// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.2.6a/b/c — transaction-preview assembly (SPEC §17.8).  The preview is
// DERIVED from the exact typed data the wallet will be asked to sign, and from
// the message it was built from — never from a parallel object — so what is
// displayed structurally CANNOT diverge from the signed payload (the
// anti-bait-and-switch property, tested by field equality).
//
// UX constraints (WS-L.2.6c) are encoded here as data: the primary button label
// states the exact outcome (never "Confirm"/"Continue"), and the preview object
// has no field a countdown timer, scarcity banner, or hidden fee could render
// from.  Reversibility wording comes from the validated finality memo via the
// pinned deployment (WS-L.1.1b-1), never guessed at the call site.

import { z } from 'zod';
import type { LedgerSide, LedgerTypedData, LedgerVoteChoice } from './ledger-action.js';
import { KNOMOSIS_SIGNED_ACTIONS, type KnomosisSignedActionType } from './typed-data.js';

/** Plain-language labels for the fields a wallet shows (WS-L.2.6a). */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  resource: 'Asset number on the ledger',
  sender: 'From account',
  recipient: 'To account',
  amount: 'Amount (minor units)',
  room: 'Room number on the ledger',
  proposal: 'Proposal number on the ledger',
  choice: 'Your vote',
  agreement: 'What was agreed (hash)',
  payer: 'Account that pays',
  agent: 'Account that acts for the payer',
  payee: 'Account that is paid',
  deal: 'Deal number on the ledger',
  pool: 'Jury pool',
  fallbackShare: 'What the payee gets if nobody decides (minor units)',
  contestBefore: 'Turn of the ledger from which that applies',
  minJurorPay: 'The least a juror is paid (minor units)',
  payeeShare: 'What the payee would get (minor units)',
  file: 'Your side’s file (hash)',
  deposit: 'Your deposit for the jury (minor units)',
  onAppeal: 'On the appeal',
  seat: 'Your seat on the jury',
  place: 'Your place in the jury pool',
  period: 'Period of the draw',
  random: 'The number that was drawn',
  pay: 'What you are paid for voting (minor units)',
  bond: 'What the appeal costs at most (minor units)',
  appellant: 'Account that appealed',
  toPayer: 'Goes back to the payer (minor units)',
  toPayee: 'Goes to the payee (minor units)',
  toAppellant: 'Goes back to whoever appealed (minor units)',
  registrar: 'Account that registers voters',
  steward: 'Steward’s account',
  charterHash: 'Charter and law pack (hash)',
  exitAddress: 'L1 address the money goes to if the ledger stops',
  charterQuorumBps: 'Charter votes: share of voters needed (1/100 %)',
  charterThresholdBps: 'Charter votes: approval to exceed (1/100 %)',
  charterMinApprovals: 'Charter votes: least number of approvals',
  charterWindow: 'Charter votes: turns to vote',
  charterDelay: 'Charter votes: turns to wait afterwards',
  charterGrace: 'Charter votes: turns to act on the result',
  payoutQuorumBps: 'Payout votes: share of voters needed (1/100 %)',
  payoutThresholdBps: 'Payout votes: approval to exceed (1/100 %)',
  payoutMinApprovals: 'Payout votes: least number of approvals',
  payoutWindow: 'Payout votes: turns to vote',
  payoutDelay: 'Payout votes: turns to wait afterwards',
  payoutGrace: 'Payout votes: turns to act on the result',
  signer: 'Signing account',
  nonce: 'Account nonce',
  maxCharge: 'Most it may cost (gwei of the action budget)',
  lastTurn: 'Last turn of the ledger it may run in',
  relayOnly: 'Only through a relay',
};

/** Risk labels shown on the preview (WS-L.2.6b; from wallet risk state + action). */
export const PREVIEW_RISK_LABELS = ['normal', 'elevated', 'high'] as const;
export type PreviewRiskLabel = (typeof PREVIEW_RISK_LABELS)[number];
export const previewRiskLabelSchema = z.enum(PREVIEW_RISK_LABELS);

/** The §19.5 disclosure shown on EVERY on-chain action preview (WS-L.2.6b). */
export const PUBLIC_VISIBILITY_DISCLOSURE =
  'This action will be recorded in the public audit log and on a public chain; on-chain records are durable and cannot be erased by Licio.';

/** Caller-supplied context the preview needs beyond the signed fields. */
export interface PreviewContext {
  readonly roomName: string;
  /** Estimated network fee as a display string (all fees upfront, WS-L.2.6c). */
  readonly estimatedFee: string;
  /** Reversibility statement from the WS-L.1.1b-1 memo for this action type. */
  readonly reversibilityStatement: string;
  /** Human-readable timelock/challenge period, when the action has one. */
  readonly timelock: string | null;
  readonly jurisdictionStatus: string;
  readonly riskLabel: PreviewRiskLabel;
  readonly chainName: string;
  /** Deep link to the related proposal/bounty, when applicable. */
  readonly relatedLink: string | null;
  readonly supportContact: string;
  /** Display form of the amount (derived via {@link formatMinorUnits}). */
  readonly displayAmount: string | null;
}

/** The assembled full-disclosure preview (the §17.8 field list). */
export interface TransactionPreview {
  readonly action_name: string;
  readonly room_name: string;
  readonly room_id: string;
  readonly recipient_or_contract: string;
  readonly asset: string | null;
  readonly amount: string | null;
  readonly estimated_fee: string;
  /** The most the ledger may charge for it, as signed. */
  readonly max_cost: string;
  readonly reversibility_statement: string;
  readonly timelock: string | null;
  readonly public_visibility_disclosure: typeof PUBLIC_VISIBILITY_DISCLOSURE;
  readonly jurisdiction_status: string;
  readonly risk_label: PreviewRiskLabel;
  readonly wallet_address_truncated: string;
  readonly chain_name: string;
  readonly contract_domain: string;
  readonly nonce: string;
  readonly related_link: string | null;
  readonly support_contact: string;
  /** Exact-outcome primary button label (WS-L.2.6c). */
  readonly primary_button_label: string;
  /** Field-by-field disclosure of EVERY signed field with its label. */
  readonly signed_fields: ReadonlyArray<{ label: string; name: string; value: string }>;
}

/** Truncate an address/id for display: first 6 + last 4 (WS-L.2.5c format).  A
 *  wallet's summary holds this instead of its address. */
export function truncateForDisplay(value: string): string {
  return value.length <= 12 ? value : `${value.slice(0, 6)}…${value.slice(-4)}`;
}

/**
 * Format a minor-unit uint256 decimal string as a display amount with
 * `decimals` fractional digits, exactly (pure string math — no floats, no
 * precision loss; e.g. ("1050000", 6) → "1.05").
 */
export function formatMinorUnits(amount: string, decimals: number): string {
  if (!/^(0|[1-9]\d*)$/.test(amount)) throw new Error('amount must be a decimal integer string');
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 77) {
    throw new Error('decimals out of range');
  }
  if (decimals === 0) return amount;
  const padded = amount.padStart(decimals + 1, '0');
  const whole = padded.slice(0, -decimals);
  const frac = padded.slice(-decimals).replace(/0+$/, '');
  return frac.length > 0 ? `${whole}.${frac}` : whole;
}

const VOTE_LABELS: Readonly<Record<LedgerVoteChoice, string>> = {
  approve: 'Vote to approve',
  reject: 'Vote to reject',
  abstain: 'Abstain',
};

const BALLOT_LABELS: Readonly<Record<LedgerSide, string>> = {
  payer: 'Vote for the room’s offer',
  payee: 'Vote for the payee’s offer',
};

/** Exact-outcome primary button labels (WS-L.2.6c: never vague verbs). */
export function primaryButtonLabel(
  actionType: KnomosisSignedActionType,
  message: Readonly<Record<string, string>>,
  displayAmount: string | null,
): string {
  const asset = message['asset'];
  const amount = displayAmount !== null && asset !== undefined ? `${displayAmount} ${asset}` : null;
  switch (actionType) {
    case 'treasury_deposit':
      return amount !== null
        ? `Contribute ${amount} to the treasury`
        : 'Contribute to the treasury';
    case 'bounty_contribution':
      return amount !== null ? `Contribute ${amount} to the bounty` : 'Contribute to the bounty';
    case 'grant_payout':
      return amount !== null ? `Pay out ${amount}` : 'Execute the payout';
    case 'payout_proposal':
      return amount !== null ? `Open the vote on paying ${amount}` : 'Open the vote on the payout';
    case 'deal_proposal':
      return amount !== null
        ? `Open the vote on holding ${amount}`
        : 'Open the vote on the held grant';
    case 'deal_opening':
      return amount !== null ? `Set ${amount} aside` : 'Set the grant aside';
    case 'deal_ballot':
      return BALLOT_LABELS[message['choice'] as LedgerSide] ?? 'Cast this vote';
    case 'proposal_vote':
      return VOTE_LABELS[message['choice'] as LedgerVoteChoice] ?? 'Cast this vote';
    default:
      return KNOMOSIS_SIGNED_ACTIONS[actionType].actionName;
  }
}

const fieldValue = (message: Record<string, string>, name: string): string => {
  const value = message[name];
  if (value === undefined) throw new Error(`signed message is missing field "${name}"`);
  return value;
};

/**
 * Assemble the full-disclosure preview (WS-L.2.6a/b) of `signed`, the typed
 * data that goes to the wallet, which was built from `message`.  Every signed
 * field is shown with its label, read from `signed` itself.  Throws when the
 * two disagree on a field that both name.
 */
export function assembleTransactionPreview(
  actionType: KnomosisSignedActionType,
  signed: LedgerTypedData,
  message: Record<string, string>,
  context: PreviewContext,
): TransactionPreview {
  const { messageSchema, actionName } = KNOMOSIS_SIGNED_ACTIONS[actionType];
  const parsed = messageSchema.parse(message);
  for (const shared of ['amount', 'choice', 'nonce', 'maxCharge', 'lastTurn']) {
    if (signed.message[shared] !== parsed[shared]) {
      throw new Error(`the signed ${shared} is not the previewed one`);
    }
  }
  const amount = parsed['amount'] ?? null;
  const { domain } = signed;
  const { recipient, payee, room, deal } = signed.message;
  const paid = recipient ?? payee;

  return {
    action_name: actionName,
    room_name: context.roomName,
    room_id: fieldValue(parsed, 'roomId'),
    recipient_or_contract:
      paid !== undefined
        ? `Ledger account ${paid}`
        : room !== undefined
          ? `Ledger room ${room}`
          : `Ledger deal ${deal}`,
    asset: parsed['asset'] ?? null,
    // The user-facing amount is the HUMAN-READABLE display value (e.g. `1.05`),
    // not the raw minor-unit integer (`1050000`) — the raw value stays only in
    // `signed_fields` (the anti-confusion purpose of the preview, WS-L.2.6a/b).
    amount: amount === null ? null : (context.displayAmount ?? amount),
    estimated_fee: context.estimatedFee,
    max_cost: `${formatMinorUnits(fieldValue(parsed, 'maxCharge'), 9)} ETH`,
    reversibility_statement: context.reversibilityStatement,
    timelock: context.timelock,
    public_visibility_disclosure: PUBLIC_VISIBILITY_DISCLOSURE,
    jurisdiction_status: context.jurisdictionStatus,
    risk_label: context.riskLabel,
    wallet_address_truncated: truncateForDisplay(fieldValue(parsed, 'actor')),
    chain_name: context.chainName,
    contract_domain: `${domain.name} v${domain.version} @ ${truncateForDisplay(domain.salt)}`,
    nonce: fieldValue(parsed, 'nonce'),
    related_link: context.relatedLink,
    support_contact: context.supportContact,
    primary_button_label: primaryButtonLabel(actionType, parsed, context.displayAmount),
    signed_fields: (signed.types[signed.primaryType] ?? []).map(({ name }) => ({
      label: FIELD_LABELS[name] ?? name,
      name,
      value: String(signed.message[name]),
    })),
  };
}
