// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L test fixtures: a fresh in-memory knomosis container installed as the
// module singleton (over the shared identity/event fixtures), the local pinned
// deployment synced, a deterministic fake gateway, and REAL-crypto wallet
// helpers (viem test accounts sign real EIP-4361 / EIP-712 payloads — nothing
// in the verification path is stubbed).

import type { GovernanceMode, LedgerSignedActionType, LedgerTypedData } from '@licio/shared';
import {
  KNOMOSIS_EIP712_DOMAIN_NAME,
  KNOMOSIS_TYPED_DATA_REGISTRY,
  type KnomosisEip712Domain,
  type KnomosisSignedActionType,
  ledgerTreasuryAccount,
  ledgerTypedDataFor,
} from '@licio/shared';
import { type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts';
import { createSiweMessage } from 'viem/siwe';
import { hashFinancialWalletAddress } from '../identity/siwe.js';
import { storeKnomosisConfigValue } from '../knomosis/config.js';
import { FakeKnomosisGateway, type KnomosisGateway } from '../knomosis/gateway.js';
import { KNOMOSIS_PIN, ledgerBinding } from '../knomosis/pin.js';
import {
  createInMemoryKnomosisServices,
  type KnomosisServices,
  resetKnomosisServicesForTests,
  setKnomosisServices,
} from '../knomosis/services.js';
import { ledgerPayload } from '../knomosis/signatures.js';
import type { FinancialWalletStore, KnomosisActionRecordEntity } from '../knomosis/stores.js';
import { syncPinnedDeployments } from '../knomosis/wiring.js';
import { type EventServicesFixture, freshEventServices } from './event-test-helpers.js';

/** Anvil dev key #1 — a well-known throwaway, never a secret. */
export const TEST_KEY =
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d' as const;
/** Anvil dev key #2 — a second actor for cross-wallet tests. */
export const TEST_KEY_2 =
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a' as const;

export const testAccount: PrivateKeyAccount = privateKeyToAccount(TEST_KEY);
export const testAccount2: PrivateKeyAccount = privateKeyToAccount(TEST_KEY_2);

const localDeployment = KNOMOSIS_PIN.deployments[0];
if (!localDeployment) throw new Error('pin.config.json must carry the local deployment');
export const LOCAL_DEPLOYMENT = localDeployment;

export const LOCAL_DOMAIN: KnomosisEip712Domain = {
  name: KNOMOSIS_EIP712_DOMAIN_NAME,
  version: LOCAL_DEPLOYMENT.eip712_domain_version,
  chainId: LOCAL_DEPLOYMENT.chain_id,
  verifyingContract: LOCAL_DEPLOYMENT.verifying_contract_address,
};

/** Every test room's treasury: ledger room 7 on the local deployment. */
export const TEST_TREASURY_ID = '44444444-4444-4444-8444-444444444444';
export const TEST_TREASURY_ACCOUNT = ledgerTreasuryAccount('7');
/** The local deployment's USDC, by its number on the ledger. */
export const USDC = LOCAL_DEPLOYMENT.resources['USDC'] ?? '';

export interface KnomosisFixture extends EventServicesFixture {
  knomosis: KnomosisServices;
  gateway: FakeKnomosisGateway;
}

export interface KnomosisFixtureOptions {
  cryptoEnabled?: boolean;
  governanceEnabled?: boolean;
  now?: () => number;
  /** Forum-backed room facts for the preflight/simulation surfaces. */
  rooms?: {
    mode?: GovernanceMode;
    name?: string;
    members?: Set<string>;
    stewards?: Set<string>;
  };
}

/** Fresh module singletons: identity + events + knomosis (flags ON unless told otherwise). */
export async function freshKnomosisServices(
  options: KnomosisFixtureOptions = {},
): Promise<KnomosisFixture> {
  const base = freshEventServices();
  const gateway = new FakeKnomosisGateway();
  const knomosis = createInMemoryKnomosisServices({
    configStore: base.events.configStore,
    ephemeral: base.identity.challenges,
    audit: base.identity.audit,
    masterSecret: base.identity.config.masterSecret,
    siweBase: {
      domain: base.identity.config.siwe.domain,
      uri: base.identity.config.siwe.uri,
    },
    gateway,
    ...(options.now ? { now: options.now } : {}),
  });
  if (options.rooms) {
    const members = options.rooms.members ?? new Set<string>();
    const stewards = options.rooms.stewards ?? new Set<string>();
    knomosis.rooms = {
      roomGovernance: async () => ({
        mode: options.rooms?.mode ?? 'testnet',
        name: options.rooms?.name ?? 'Test Room',
      }),
      isMember: async (_roomId, userId) => members.has(userId) || stewards.has(userId),
      isSteward: async (_roomId, userId) => stewards.has(userId),
      // Test rooms model a content-visible (public/testnet) room; a private-room
      // read gate is exercised explicitly in knomosis-governance-routes.test.ts.
      contentVisibleToUser: async () => true,
    };
  }
  knomosis.roomTreasuries = {
    treasuryFor: async (_roomId, deploymentId) =>
      deploymentId === LOCAL_DEPLOYMENT.deployment_id
        ? { treasuryId: TEST_TREASURY_ID, account: TEST_TREASURY_ACCOUNT }
        : null,
  };
  await storeKnomosisConfigValue(
    base.events.configStore,
    'cryptoEnabled',
    options.cryptoEnabled ?? true,
  );
  await storeKnomosisConfigValue(
    base.events.configStore,
    'governanceEnabled',
    options.governanceEnabled ?? true,
  );
  await knomosis.reloadConfig();
  await syncPinnedDeployments(knomosis);
  setKnomosisServices(knomosis);
  return { ...base, knomosis, gateway };
}

export function resetKnomosisFixture(): void {
  resetKnomosisServicesForTests();
}

/** Build + REALLY sign an EIP-4361 link message for the local test config.
 *  `nowMs` lets a clock-pinned suite stamp `issuedAt`/`expirationTime` relative
 *  to its mock clock so the message is fresh when the service verifies it. */
export async function signedSiweLink(
  nonce: string,
  account: PrivateKeyAccount = testAccount,
  overrides: Partial<{ domain: string; uri: string; chainId: number; nowMs: number }> = {},
): Promise<{ message: string; signature: string }> {
  const nowMs = overrides.nowMs ?? Date.now();
  const message = createSiweMessage({
    address: account.address,
    chainId: overrides.chainId ?? LOCAL_DEPLOYMENT.chain_id,
    domain: overrides.domain ?? 'localhost',
    uri: overrides.uri ?? 'http://localhost',
    nonce,
    version: '1',
    statement: 'Link this wallet to your Licio account',
    issuedAt: new Date(nowMs),
    expirationTime: new Date(nowMs + 5 * 60_000),
  });
  const signature = await account.signMessage({ message });
  return { message, signature };
}

/** A deposit into the test treasury, from the account the ledger knows this key by. */
export async function depositMessage(
  gateway: FakeKnomosisGateway,
  overrides: Record<string, string> = {},
  account: PrivateKeyAccount = testAccount,
): Promise<Record<string, string>> {
  const read = await gateway.getAccountByAddress(account.address);
  if (read.kind !== 'ok') throw new Error('the test ledger has no such account');
  return {
    roomId: '33333333-3333-4333-8333-333333333333',
    treasuryId: TEST_TREASURY_ID,
    asset: 'USDC',
    amount: '1000000',
    actor: account.address,
    signer: read.value.actorId,
    nonce: read.value.nextNonce,
    deploymentId: LOCAL_DEPLOYMENT.deployment_id,
    ...overrides,
  };
}

const testBinding = ledgerBinding(LOCAL_DEPLOYMENT, TEST_TREASURY_ACCOUNT);

/** REALLY sign the ledger action a message stands for, in the test treasury. */
export function signedLedgerAction(
  actionType: LedgerSignedActionType,
  message: Record<string, string>,
  account: PrivateKeyAccount = testAccount,
): Promise<string> {
  return signLedgerTypedData(ledgerTypedDataFor(actionType, message, testBinding), account);
}

function signLedgerTypedData(
  { domain, types, primaryType, message }: LedgerTypedData,
  account: PrivateKeyAccount,
): Promise<string> {
  return account.signTypedData({
    domain: { ...domain, salt: domain.salt as `0x${string}` },
    types,
    primaryType,
    message,
  });
}

/** A stored action: a deposit just forwarded, unless told otherwise.  Its ledger
 *  half is built from the message, so the two always agree. */
export function actionRecord(
  message: Record<string, string>,
  overrides: Partial<KnomosisActionRecordEntity> = {},
): KnomosisActionRecordEntity {
  const actionType = (overrides.actionType ?? 'treasury_deposit') as LedgerSignedActionType;
  const { ledger, typedDataHash } = ledgerPayload(actionType, message, testBinding);
  const now = new Date().toISOString();
  return {
    actionRecordId: crypto.randomUUID(),
    deploymentId: LOCAL_DEPLOYMENT.deployment_id,
    actionType,
    roomId: message['roomId'] ?? '',
    actorWalletAccountId: crypto.randomUUID(),
    actorUserId: crypto.randomUUID(),
    payloadHash: typedDataHash,
    typedDataHash,
    signedAction: { message, signature: `0x${'11'.repeat(64)}1b`, ledger },
    submissionState: 'submitted',
    failureReason: null,
    indexedEventRef: null,
    reconciliationState: 'pending',
    idempotencyKey: crypto.randomUUID(),
    paymentIntentId: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/** Give a user the wallet that is a ledger room's steward, as attaching its
 *  treasury requires.  The address is no other test's. */
export async function linkLedgerSteward(
  deps: {
    gateway: () => KnomosisGateway | null;
    wallets: FinancialWalletStore;
    masterSecret: string;
  },
  userId: string,
  ledgerRoom = '7',
): Promise<void> {
  const gateway = deps.gateway();
  if (!(gateway instanceof FakeKnomosisGateway)) throw new Error('not the test ledger');
  const address = `0x${'5e'.repeat(20)}`;
  const steward = await gateway.getAccountByAddress(address);
  if (steward.kind !== 'ok') throw new Error('the test ledger is away');
  gateway.openRoom(ledgerRoom, steward.value.actorId);
  const addressHashHex = hashFinancialWalletAddress(deps.masterSecret, address);
  const linked = await deps.wallets.listByUser(userId, false);
  if (linked.some((wallet) => wallet.addressHashHex === addressHashHex)) return;
  await deps.wallets.insert({
    walletAccountId: crypto.randomUUID(),
    userId,
    addressHashHex,
    addressTruncated: '0x5e5e…5e5e',
    chainId: LOCAL_DEPLOYMENT.chain_id,
    walletType: 'eoa',
    unlinkState: 'active',
    riskState: 'normal',
    label: null,
    linkedAt: new Date(0).toISOString(),
    lastUsedAt: null,
    unlinkRequestedAt: null,
    unlinkFinalizeAfter: null,
    unlinkedAt: null,
  });
}

let spentNonces = 0;

/** What a stored action carries, for tests that read only some of its message:
 *  each one spends a ledger nonce of its own. */
export function storedAction(
  message: Record<string, string> = {},
): KnomosisActionRecordEntity['signedAction'] {
  spentNonces += 1;
  return {
    message,
    signature: '0xsig',
    ledger: { kind: 'transfer', message: { signer: '100', nonce: String(spentNonces) } },
  };
}

/** Build + REALLY sign one of Licio's own registry structs (EIP-712). */
export async function signedTypedData(
  actionType: KnomosisSignedActionType,
  message: Record<string, string>,
  account: PrivateKeyAccount = testAccount,
  domain: KnomosisEip712Domain = LOCAL_DOMAIN,
): Promise<string> {
  const struct = KNOMOSIS_TYPED_DATA_REGISTRY[actionType];
  return account.signTypedData({
    domain: {
      name: domain.name,
      version: domain.version,
      chainId: domain.chainId,
      verifyingContract: domain.verifyingContract as `0x${string}`,
    },
    types: { [struct.primaryType]: struct.fields.map(({ name, type }) => ({ name, type })) },
    primaryType: struct.primaryType,
    message: message as Record<string, unknown>,
  });
}

/** Vote a payout through in a room of the test ledger, opening the room if it
 *  is not there; returns the proposal's number, ready to enact. */
export function passPayout(
  gateway: FakeKnomosisGateway,
  room: string,
  paid: { resource: string; recipient: string; amount: string },
): string {
  const { rooms } = gateway;
  const officer = '9001';
  const member = '9002';
  if (!rooms.has(room)) gateway.openRoom(room, officer);
  const ids = { room: BigInt(room), proposal: 0n };
  while (rooms.proposal(room, `${ids.proposal}`) !== null) ids.proposal += 1n;
  const act = (signer: string, action: Parameters<typeof rooms.apply>[1]) => {
    const refused = rooms.apply(signer, action, () => true);
    if (refused !== null) throw new Error(`the test ledger refused: ${JSON.stringify(refused)}`);
  };
  const registrar = rooms.room(room)?.registrar ?? '';
  act(registrar, { kind: 'setRole', room: ids.room, actor: BigInt(member), member: true });
  rooms.turn += 1n;
  act(member, {
    kind: 'proposePayout',
    ...ids,
    resource: BigInt(paid.resource),
    recipient: BigInt(paid.recipient),
    amount: BigInt(paid.amount),
  });
  act(member, { kind: 'castVote', ...ids, choice: 'approve' });
  act(registrar, { kind: 'setRole', room: ids.room, actor: BigInt(member), member: false });
  const rule = rooms.proposal(room, `${ids.proposal}`)?.rule;
  if (rule === undefined) throw new Error('no proposal');
  rooms.turn += rule.window + rule.delay;
  return `${ids.proposal}`;
}
