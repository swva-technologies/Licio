// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.2.4d + WS-L.2.6a/c — the registry of signed actions, the ledger action
// each one is, and the preview made from it.  The anti-blind-signing core: a
// message has every field its ledger action needs and no other, the preview
// shows every signed field, button labels state the exact outcome, and no
// schema anywhere carries key material.

import { describe, expect, it } from 'vitest';
import {
  assembleTransactionPreview,
  formatMinorUnits,
  isKnomosisSignedActionType,
  isRoomActionType,
  KNOMOSIS_SIGNED_ACTION_TYPES,
  KNOMOSIS_SIGNED_ACTIONS,
  type KnomosisSignedActionType,
  LEDGER_TREASURY_BASE,
  ledgerTypedDataFor,
  PUBLIC_VISIBILITY_DISCLOSURE,
  primaryButtonLabel,
  truncateForDisplay,
  uint64StringSchema,
  uint256StringSchema,
} from '../knomosis/index.js';
import { knomosisSubmitRequestSchema } from '../schemas/knomosis-api.js';
import { walletLinkRequestSchema, walletSummarySchema } from '../schemas/wallet-api.js';

const UUID = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const ADDR = '0x1111111111111111111111111111111111111111';

/** Ledger room 7, where USDC is resource 2. */
const LEDGER = {
  resources: { USDC: '2' },
  treasuryAccount: String(LEDGER_TREASURY_BASE + 7n),
  salt: `0x${'5a'.repeat(32)}`,
};

const signedBy = { signer: '4', nonce: '7', maxCharge: '115220', lastTurn: '90' };
const envelope = { roomId: UUID, actor: ADDR, ...signedBy, deploymentId: UUID2 };
const proposal = { proposalId: UUID2, ledgerProposal: '9' };
const payout = { recipient: ADDR, recipientAccount: '5', asset: 'USDC', amount: '5' };
const officers = { registrar: '3', steward: '4' };
/** The charter's fields have the same names on the ledger. */
const charter = {
  charterHash: `0x${'ab'.repeat(32)}`,
  exitAddress: `0x${'cd'.repeat(20)}`,
  charterQuorumBps: '4000',
  charterThresholdBps: '6000',
  charterMinApprovals: '3',
  charterWindow: '240',
  charterDelay: '20',
  charterGrace: '480',
  payoutQuorumBps: '2000',
  payoutThresholdBps: '5000',
  payoutMinApprovals: '2',
  payoutWindow: '120',
  payoutDelay: '10',
  payoutGrace: '240',
};
const onLedger = { room: '7', proposal: '9' };
const terms = {
  agreement: `0x${'ef'.repeat(32)}`,
  agent: '4',
  pool: '1',
  fallbackShare: '5',
  contestBefore: '900',
  minJurorPay: '1',
};
const deal = { ...proposal, pool: '1' };
const dealOnLedger = { payer: LEDGER.treasuryAccount, deal: '9', pool: '1' };
const { recipientAccount: payeeAccount } = payout;
const termsOnLedger = {
  ...onLedger,
  ...terms,
  resource: '2',
  payer: LEDGER.treasuryAccount,
  payee: payeeAccount,
  amount: '5',
};
const paid = { ...onLedger, resource: '2', recipient: '5', amount: '5' };

const BALLOT = { seat: '2', place: '8', period: '3', random: '77', choice: 'payee', pay: '1' };
const PAID = {
  appellant: '5',
  toPayer: '3',
  toPayee: '4',
  toAppellant: '0',
};

/** Each action's message, and the fields its ledger action must then have. */
const ACTIONS: Record<
  KnomosisSignedActionType,
  { message: Record<string, string>; signed: Record<string, string | boolean> }
> = {
  treasury_deposit: {
    message: { treasuryId: UUID2, asset: 'USDC', amount: '10000000' },
    signed: {
      resource: '2',
      sender: '4',
      recipient: LEDGER.treasuryAccount,
      amount: '10000000',
    },
  },
  bounty_contribution: {
    message: { bountyId: UUID2, asset: 'USDC', amount: '42' },
    signed: { resource: '2', sender: '4', recipient: LEDGER.treasuryAccount, amount: '42' },
  },
  room_open: {
    message: { ledgerRoom: '7', ...officers, ...charter },
    signed: { room: '7', ...officers, ...charter },
  },
  payout_proposal: { message: { ...proposal, ...payout }, signed: paid },
  charter_proposal: {
    message: { ...proposal, ...charter },
    signed: { ...onLedger, ...charter },
  },
  officers_proposal: {
    message: { ...proposal, ...officers },
    signed: { ...onLedger, ...officers },
  },
  proposal_vote: {
    message: { ...proposal, choice: 'reject' },
    signed: { ...onLedger, choice: 'reject' },
  },
  proposal_cancel: { message: proposal, signed: onLedger },
  grant_payout: { message: { ...proposal, ...payout }, signed: paid },
  charter_update: { message: { ...proposal, ...charter }, signed: { ...onLedger, ...charter } },
  steward_rotation: {
    message: { ...proposal, ...officers },
    signed: { ...onLedger, ...officers },
  },
  deal_proposal: { message: { ...proposal, ...payout, ...terms }, signed: termsOnLedger },
  deal_opening: { message: { ...proposal, ...payout, ...terms }, signed: termsOnLedger },
  deal_accept: { message: deal, signed: dealOnLedger },
  deal_offer: {
    message: {
      ...deal,
      payeeShare: '3',
      file: `0x${'aa'.repeat(32)}`,
      asset: 'USDC',
      deposit: '3',
    },
    signed: {
      ...dealOnLedger,
      payeeShare: '3',
      file: `0x${'aa'.repeat(32)}`,
      resource: '2',
      deposit: '3',
    },
  },
  deal_ballot: {
    message: { ...deal, ...BALLOT, onAppeal: 'true', asset: 'USDC' },
    signed: { ...dealOnLedger, ...BALLOT, onAppeal: true, resource: '2' },
  },
  deal_appeal: {
    message: { ...deal, asset: 'USDC', bond: '7' },
    signed: { ...dealOnLedger, resource: '2', bond: '7' },
  },
  deal_close: {
    message: {
      ...deal,
      recipient: ADDR,
      recipientAccount: '5',
      appellantAddress: ADDR,
      asset: 'USDC',
      ...PAID,
    },
    signed: { ...dealOnLedger, resource: '2', payee: '5', ...PAID },
  },
};

const messageOf = (actionType: KnomosisSignedActionType) => ({
  ...ACTIONS[actionType].message,
  ...envelope,
});
const signable = (actionType: KnomosisSignedActionType) =>
  ledgerTypedDataFor(actionType, messageOf(actionType), LEDGER);

describe('signed actions (WS-L.2.4d)', () => {
  it('has exactly one entry per signed action type, and none for anything else', () => {
    expect(Object.keys(KNOMOSIS_SIGNED_ACTIONS).sort()).toEqual(
      [...KNOMOSIS_SIGNED_ACTION_TYPES].sort(),
    );
    expect(isKnomosisSignedActionType('pay_to_rank')).toBe(false);
    expect(isRoomActionType('proposal_vote')).toBe(true);
    // A deposit's message is the client's own, so the server drafts none.
    expect(isRoomActionType('treasury_deposit')).toBe(false);
  });

  it.each(KNOMOSIS_SIGNED_ACTION_TYPES)('signs %s as the ledger’s own action', (actionType) => {
    const { domain, message } = signable(actionType);
    expect(domain).toEqual({ name: 'Knomosis', version: '1', salt: LEDGER.salt });
    expect(message).toEqual({ ...ACTIONS[actionType].signed, ...signedBy, relayOnly: false });
  });

  it.each(KNOMOSIS_SIGNED_ACTION_TYPES)('takes no %s with a field too many or too few', (type) => {
    const message = messageOf(type);
    expect(() => ledgerTypedDataFor(type, { ...message, extra: 'x' }, LEDGER)).toThrow();
    for (const name of Object.keys(message)) {
      const { [name as keyof typeof message]: _, ...rest } = message;
      expect(() => ledgerTypedDataFor(type, rest, LEDGER), name).toThrow();
    }
  });

  it('builds no ledger action for an unlisted asset, a wrong number or another room', () => {
    const deposit = messageOf('treasury_deposit');
    for (const [message, binding] of [
      [{ ...deposit, asset: 'EURC' }, LEDGER],
      [deposit, { ...LEDGER, treasuryAccount: '7' }],
      [{ ...deposit, signer: String(1n << 64n) }, LEDGER],
    ] as const) {
      expect(() => ledgerTypedDataFor('treasury_deposit', message, binding)).toThrow();
    }
    const elsewhere = { ...messageOf('room_open'), ledgerRoom: '8' };
    expect(() => ledgerTypedDataFor('room_open', elsewhere, LEDGER)).toThrow();
    const maybe = { ...messageOf('proposal_vote'), choice: 'maybe' };
    expect(() => ledgerTypedDataFor('proposal_vote', maybe, LEDGER)).toThrow();
  });
});

describe('formatMinorUnits (exact string math)', () => {
  it('formats without floats or precision loss', () => {
    expect(formatMinorUnits('1050000', 6)).toBe('1.05');
    expect(formatMinorUnits('1000000000000000000', 18)).toBe('1');
    expect(formatMinorUnits('1', 18)).toBe('0.000000000000000001');
    expect(formatMinorUnits('0', 6)).toBe('0');
    expect(formatMinorUnits('123', 0)).toBe('123');
  });

  it('rejects malformed inputs', () => {
    expect(() => formatMinorUnits('1.5', 6)).toThrow();
    expect(() => formatMinorUnits('-1', 6)).toThrow();
    expect(() => formatMinorUnits('1', -1)).toThrow();
  });
});

describe('truncateForDisplay', () => {
  it('formats long addresses as 0x…tail and passes short ones through', () => {
    expect(truncateForDisplay('0xabcdef0000000000000000000000000000001234')).toBe('0xabcd…1234');
    expect(truncateForDisplay('0x1234')).toBe('0x1234');
  });
});

describe('transaction preview derivation (WS-L.2.6a/b/c)', () => {
  const context = {
    roomName: 'Test Room',
    estimatedFee: '~0.0001 ETH',
    reversibilityStatement: 'Deposits are final once settled.',
    timelock: null,
    jurisdictionStatus: 'Available in your region',
    riskLabel: 'normal' as const,
    chainName: 'Licio local devnet',
    relatedLink: null,
    supportContact: 'support@licio.app',
    displayAmount: '10',
  };
  const previewOf = (actionType: KnomosisSignedActionType) =>
    assembleTransactionPreview(actionType, signable(actionType), messageOf(actionType), context);

  it.each(KNOMOSIS_SIGNED_ACTION_TYPES)('shows every field that %s signs', (actionType) => {
    const preview = previewOf(actionType);
    expect(preview).toMatchObject({
      nonce: '7',
      max_cost: '0.00011522 ETH',
      room_id: UUID,
      wallet_address_truncated: truncateForDisplay(ADDR),
      public_visibility_disclosure: PUBLIC_VISIBILITY_DISCLOSURE,
    });
    expect(Object.fromEntries(preview.signed_fields.map((f) => [f.name, f.value]))).toEqual(
      Object.fromEntries(
        Object.entries(signable(actionType).message).map(([name, value]) => [name, String(value)]),
      ),
    );
    for (const { label, name } of preview.signed_fields) expect(label, name).not.toBe(name);
  });

  it('names who is paid, or the ledger room when nobody is', () => {
    expect(previewOf('treasury_deposit')).toMatchObject({
      recipient_or_contract: `Ledger account ${LEDGER.treasuryAccount}`,
      // The HUMAN-READABLE value; the raw one is among the signed fields.
      amount: context.displayAmount,
    });
    expect(previewOf('grant_payout').recipient_or_contract).toBe('Ledger account 5');
    expect(previewOf('proposal_vote')).toMatchObject({
      recipient_or_contract: 'Ledger room 7',
      amount: null,
    });
  });

  it.each([
    ['treasury_deposit', 'amount', '20000000'],
    ['treasury_deposit', 'nonce', '8'],
    ['proposal_vote', 'choice', 'approve'],
  ] as const)('refuses to preview one %s %s and sign another', (actionType, name, value) => {
    const message = { ...messageOf(actionType), [name]: value };
    expect(() =>
      assembleTransactionPreview(actionType, signable(actionType), message, context),
    ).toThrow(/is not the previewed one/);
  });

  it('says that the public record cannot be erased', () => {
    expect(PUBLIC_VISIBILITY_DISCLOSURE).toContain('cannot be erased');
  });

  it('primary button labels state the exact outcome (never vague verbs)', () => {
    const label = (type: KnomosisSignedActionType) =>
      primaryButtonLabel(type, messageOf(type), '10');
    expect(label('treasury_deposit')).toBe('Contribute 10 USDC to the treasury');
    expect(label('bounty_contribution')).toBe('Contribute 10 USDC to the bounty');
    expect(label('payout_proposal')).toBe('Open the vote on paying 10 USDC');
    expect(label('grant_payout')).toBe('Pay out 10 USDC');
    expect(label('proposal_vote')).toBe('Vote to reject');
    for (const type of KNOMOSIS_SIGNED_ACTION_TYPES) {
      for (const text of [label(type), primaryButtonLabel(type, {}, null)]) {
        expect(text.toLowerCase()).not.toMatch(/^(confirm|continue|ok|submit)$/);
      }
    }
  });

  it('rejects a message that fails its schema (no preview for garbage)', () => {
    expect(() =>
      assembleTransactionPreview(
        'treasury_deposit',
        signable('treasury_deposit'),
        { junk: 'x' },
        context,
      ),
    ).toThrow();
  });
});

describe('no-custody sweep (WS-L DoD #13)', () => {
  it('no wallet/knomosis wire schema carries key or seed material', () => {
    const shapes = [walletLinkRequestSchema, walletSummarySchema, knomosisSubmitRequestSchema];
    for (const schema of shapes) {
      const shape = (schema as unknown as { shape?: Record<string, unknown> }).shape;
      expect(shape).toBeDefined();
      if (shape) {
        expect(
          Object.keys(shape).some((k) => /seed|private[_-]?key|mnemonic|passphrase/i.test(k)),
        ).toBe(false);
      }
    }
  });
});

describe('the number schemas', () => {
  it('refuse what is not a number instead of throwing', () => {
    for (const schema of [uint256StringSchema, uint64StringSchema]) {
      for (const value of ['x', '', '-1', '1.5', '9'.repeat(78)]) {
        expect(schema.safeParse(value).success).toBe(false);
      }
      expect(schema.safeParse('7').success).toBe(true);
    }
  });
});
