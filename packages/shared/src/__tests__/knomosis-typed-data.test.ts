// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.2.4d + WS-L.2.6a/c — the shared EIP-712 struct registry and the
// transaction-preview derivation.  The anti-blind-signing core: stable type
// hashes (snapshot), uniform anti-replay quartet, fail-closed lookup, preview
// fields structurally EQUAL to the signed message fields, exact-outcome button
// labels, and the no-custody sweep (no schema anywhere carries key material).

import { describe, expect, it } from 'vitest';
import {
  assembleTransactionPreview,
  buildTypedDataPayload,
  encodeStructType,
  formatMinorUnits,
  getTypedDataStruct,
  isLedgerSignedActionType,
  KNOMOSIS_SIGNED_ACTION_TYPES,
  KNOMOSIS_TYPED_DATA_REGISTRY,
  KNOMOSIS_TYPED_DATA_REGISTRY_VERSION,
  type KnomosisEip712Domain,
  type KnomosisSignedActionType,
  LEDGER_SIGNED_ACTION_TYPES,
  LEDGER_TREASURY_BASE,
  ledgerTypedDataFor,
  PUBLIC_VISIBILITY_DISCLOSURE,
  primaryButtonLabel,
  type SignableTypedData,
  truncateForDisplay,
} from '../knomosis/index.js';
import { knomosisSubmitRequestSchema } from '../schemas/knomosis-api.js';
import { walletLinkRequestSchema, walletSummarySchema } from '../schemas/wallet-api.js';

const UUID = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const ADDR = '0x1111111111111111111111111111111111111111';
const DOMAIN: KnomosisEip712Domain = {
  name: 'Licio',
  version: '1',
  chainId: 11155111,
  verifyingContract: '0x0000000000000000000000000000000000000002',
};

const binding = {
  actor: ADDR,
  nonce: '7',
  expiration: '1799999999',
  deploymentId: UUID2,
};

/** What a ledger action's message carries instead: the account that signs it. */
const ledgerBinding = { actor: ADDR, signer: '4', nonce: '7', deploymentId: UUID2 };

/** Ledger room 7, where USDC is resource 2. */
const LEDGER = {
  resources: { USDC: '2' },
  treasuryAccount: String(LEDGER_TREASURY_BASE + 7n),
  salt: `0x${'5a'.repeat(32)}`,
};

const signable = (actionType: KnomosisSignedActionType): SignableTypedData => {
  const message = MESSAGES[actionType] ?? {};
  return isLedgerSignedActionType(actionType)
    ? ledgerTypedDataFor(actionType, message, LEDGER)
    : buildTypedDataPayload(actionType, DOMAIN, message);
};

const MESSAGES: Record<string, Record<string, string>> = {
  proposal_sign: {
    roomId: UUID,
    proposalId: UUID2,
    purpose: 'vote',
    choice: 'approve',
    ...binding,
  },
  treasury_deposit: {
    roomId: UUID,
    treasuryId: UUID2,
    asset: 'USDC',
    amount: '10000000',
    ...ledgerBinding,
  },
  grant_payout: {
    roomId: UUID,
    grantId: UUID2,
    ledgerProposal: '0',
    recipient: ADDR,
    recipientAccount: '5',
    asset: 'USDC',
    amount: '5',
    ...ledgerBinding,
  },
  charter_update: {
    roomId: UUID,
    charterVersionId: UUID2,
    contentHash: `0x${'ab'.repeat(32)}`,
    ...binding,
  },
  bounty_contribution: {
    roomId: UUID,
    bountyId: UUID2,
    asset: 'USDC',
    amount: '42',
    ...ledgerBinding,
  },
  steward_rotation: { roomId: UUID, incomingUserId: UUID2, outgoingUserId: UUID, ...binding },
};

describe('typed-data registry (WS-L.2.4d)', () => {
  it('has exactly one struct per signed action type', () => {
    expect(Object.keys(KNOMOSIS_TYPED_DATA_REGISTRY).sort()).toEqual(
      [...KNOMOSIS_SIGNED_ACTION_TYPES].sort(),
    );
  });

  it('every struct names its signer, its nonce and its deployment', () => {
    for (const actionType of KNOMOSIS_SIGNED_ACTION_TYPES) {
      const names = KNOMOSIS_TYPED_DATA_REGISTRY[actionType].fields.map((f) => f.name);
      // The ledger has no expiry: its nonce is the account's next one.
      const bound = isLedgerSignedActionType(actionType) ? 'signer' : 'expiration';
      for (const required of ['actor', 'nonce', bound, 'deploymentId']) {
        expect(names, actionType).toContain(required);
      }
      // Every field has a plain-language label (the preview disclosure).
      for (const field of KNOMOSIS_TYPED_DATA_REGISTRY[actionType].fields) {
        expect(field.label.length).toBeGreaterThan(0);
      }
    }
  });

  it('struct serializations are stable (NORMATIVE snapshot, keyed by registry version)', () => {
    const encoded = KNOMOSIS_SIGNED_ACTION_TYPES.map((t) =>
      encodeStructType(KNOMOSIS_TYPED_DATA_REGISTRY[t]),
    );
    // The snapshot is keyed by KNOMOSIS_TYPED_DATA_REGISTRY_VERSION: any change to
    // a normative struct field/order MUST bump the version in lockstep, or this
    // fails (the pin/CI cross-check binds the same constant to the deployment).
    expect({ [KNOMOSIS_TYPED_DATA_REGISTRY_VERSION]: encoded }).toEqual({
      // Registry v3: the actions the ledger carries name the account that signs.
      '3': [
        'ProposalSignature(string roomId,string proposalId,string purpose,string choice,address actor,uint256 nonce,uint256 expiration,string deploymentId)',
        'TreasuryDeposit(string roomId,string treasuryId,string asset,uint256 amount,address actor,uint256 signer,uint256 nonce,string deploymentId)',
        'GrantPayout(string roomId,string grantId,uint256 ledgerProposal,address recipient,uint256 recipientAccount,string asset,uint256 amount,address actor,uint256 signer,uint256 nonce,string deploymentId)',
        'CharterUpdate(string roomId,string charterVersionId,bytes32 contentHash,address actor,uint256 nonce,uint256 expiration,string deploymentId)',
        'BountyContribution(string roomId,string bountyId,string asset,uint256 amount,address actor,uint256 signer,uint256 nonce,string deploymentId)',
        'StewardRotation(string roomId,string incomingUserId,string outgoingUserId,address actor,uint256 nonce,uint256 expiration,string deploymentId)',
      ],
    });
    // Pin the constant itself so a bump can never silently orphan the snapshot key.
    expect(KNOMOSIS_TYPED_DATA_REGISTRY_VERSION).toBe('3');
  });

  it('fail-closed lookup: unknown action types have no struct', () => {
    expect(getTypedDataStruct('pay_to_rank')).toBeUndefined();
    expect(getTypedDataStruct('')).toBeUndefined();
    expect(getTypedDataStruct('proposal_sign')).toBeDefined();
  });

  it('builds a complete eth_signTypedData_v4 payload for what Licio verifies itself', () => {
    for (const actionType of ['proposal_sign', 'charter_update', 'steward_rotation'] as const) {
      const message = MESSAGES[actionType];
      const payload = buildTypedDataPayload(actionType, DOMAIN, message ?? {});
      expect(payload.types['EIP712Domain']).toHaveLength(4);
      expect(payload.primaryType).toBe(KNOMOSIS_TYPED_DATA_REGISTRY[actionType].primaryType);
      expect(payload.message).toEqual(message);
    }
  });

  it('signs the rest as the ledger’s own action, in the room treasury', () => {
    const [deposit, bounty, payout] = LEDGER_SIGNED_ACTION_TYPES.map(signable);
    expect(deposit).toMatchObject({
      domain: { name: 'Knomosis', version: '1', salt: LEDGER.salt },
      message: {
        resource: '2',
        sender: '4',
        recipient: LEDGER.treasuryAccount,
        amount: '10000000',
        signer: '4',
        nonce: '7',
      },
    });
    expect(bounty?.message).toMatchObject({ recipient: LEDGER.treasuryAccount, amount: '42' });
    expect(payout?.message).toEqual({
      room: '7',
      proposal: '0',
      resource: '2',
      recipient: '5',
      amount: '5',
      signer: '4',
      nonce: '7',
    });
  });

  it('builds no ledger action for an unlisted asset, or outside a treasury', () => {
    const deposit = MESSAGES['treasury_deposit'] ?? {};
    for (const [message, binding] of [
      [{ ...deposit, asset: 'EURC' }, LEDGER],
      [deposit, { ...LEDGER, treasuryAccount: '7' }],
      [{ ...deposit, signer: String(1n << 64n) }, LEDGER],
    ] as const) {
      expect(() => ledgerTypedDataFor('treasury_deposit', message, binding)).toThrow();
    }
  });

  it('rejects messages failing the strict struct schema (fail-closed)', () => {
    const { nonce: _, ...missingNonce } = MESSAGES['proposal_sign'] ?? {};
    for (const message of [
      { ...MESSAGES['proposal_sign'], choice: 'maybe' },
      { ...MESSAGES['proposal_sign'], extra_field: 'sneaky' },
      missingNonce,
    ]) {
      expect(() => buildTypedDataPayload('proposal_sign', DOMAIN, message)).toThrow();
    }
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

  it('preview fields are READ FROM the signed payload (structural equality)', () => {
    for (const actionType of KNOMOSIS_SIGNED_ACTION_TYPES) {
      const signed = signable(actionType);
      const message = MESSAGES[actionType] ?? {};
      const preview = assembleTransactionPreview(actionType, signed, message, context);
      expect(preview.nonce).toBe(message['nonce']);
      expect(preview.room_id).toBe(message['roomId']);
      expect(preview.wallet_address_truncated).toBe(truncateForDisplay(ADDR));
      // EVERY signed field is disclosed, each under a label of its own.
      expect(Object.fromEntries(preview.signed_fields.map((f) => [f.name, f.value]))).toEqual(
        signed.message,
      );
      for (const { label, name } of preview.signed_fields) expect(label, name).not.toBe(name);
    }
  });

  it('a ledger action names no chain and no expiry; Licio’s own structs name both', () => {
    const preview = (actionType: KnomosisSignedActionType) =>
      assembleTransactionPreview(
        actionType,
        signable(actionType),
        MESSAGES[actionType] ?? {},
        context,
      );
    expect(preview('treasury_deposit')).toMatchObject({
      chain_id: null,
      expiration: null,
      recipient_or_contract: `Ledger account ${LEDGER.treasuryAccount}`,
      // The HUMAN-READABLE value; the raw one is among the signed fields.
      amount: context.displayAmount,
    });
    expect(preview('proposal_sign')).toMatchObject({
      chain_id: DOMAIN.chainId,
      expiration: binding.expiration,
      recipient_or_contract: truncateForDisplay(DOMAIN.verifyingContract),
    });
  });

  it.each([
    ['amount', { amount: '20000000' }],
    ['nonce', { nonce: '8' }],
  ])('refuses to preview one %s and sign another', (_name, change) => {
    const message = { ...MESSAGES['treasury_deposit'], ...change };
    expect(() =>
      assembleTransactionPreview(
        'treasury_deposit',
        signable('treasury_deposit'),
        message,
        context,
      ),
    ).toThrow(/is not the previewed one/);
  });

  it('always carries the §19.5 public-visibility disclosure', () => {
    const preview = assembleTransactionPreview(
      'proposal_sign',
      signable('proposal_sign'),
      MESSAGES['proposal_sign'] ?? {},
      context,
    );
    expect(preview.public_visibility_disclosure).toBe(PUBLIC_VISIBILITY_DISCLOSURE);
    expect(PUBLIC_VISIBILITY_DISCLOSURE).toContain('cannot be erased');
  });

  it('grant payouts surface the RECIPIENT, not the contract', () => {
    const preview = assembleTransactionPreview(
      'grant_payout',
      signable('grant_payout'),
      MESSAGES['grant_payout'] ?? {},
      context,
    );
    expect(preview.recipient_or_contract).toBe('Ledger account 5');
  });

  it('primary button labels state the exact outcome (never vague verbs)', () => {
    expect(primaryButtonLabel('treasury_deposit', '10', 'USDC')).toBe(
      'Contribute 10 USDC to the treasury',
    );
    expect(primaryButtonLabel('grant_payout', '5', 'USDC')).toBe('Execute grant payout of 5 USDC');
    expect(primaryButtonLabel('proposal_sign', null, null)).toBe('Sign proposal');
    for (const actionType of KNOMOSIS_SIGNED_ACTION_TYPES) {
      const label = primaryButtonLabel(actionType, '1', 'USDC');
      expect(label.toLowerCase()).not.toMatch(/^(confirm|continue|ok|submit)$/);
    }
  });

  it('rejects a message that fails the struct schema (no preview for garbage)', () => {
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
