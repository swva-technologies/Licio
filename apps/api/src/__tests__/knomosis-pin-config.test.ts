// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.1.1a/1.1a-1 pin loader + WS-L runtime config: the pin file validates,
// sentinel commit/hash values are LOCAL-only (fail-closed for testnet/prod),
// and the runtime config is fail-closed (defaults kept on invalid stored values; crypto never flips ON
// on a read error).

import { KNOMOSIS_SIGNED_ACTION_TYPES } from '@licio/shared';
import { describe, expect, it } from 'vitest';
import { InMemoryPwattConfigStore } from '../events/stores.js';
import {
  DEFAULT_KNOMOSIS_CONFIG,
  loadKnomosisConfig,
  storeKnomosisConfigValue,
  validateKnomosisConfigValue,
} from '../knomosis/config.js';
import { KNOMOSIS_PIN, parsePinConfig, pinnedDeployment } from '../knomosis/pin.js';

describe('WS-L.1.1a pin loader', () => {
  it('the shipped pin file validates and carries the local deployment', () => {
    expect(KNOMOSIS_PIN.deployments.length).toBeGreaterThan(0);
    const local = KNOMOSIS_PIN.deployments[0];
    expect(local?.environment).toBe('local');
    // The dev deployment settles to Sepolia, never to mainnet.
    expect(local?.chain_id).toBe(11155111);
    // Every registered action type has a reversibility statement (WS-L.2.6a).
    // Iterated from the registry tuple, not a hand-copy of it: a seventh signed
    // action must make this loop demand a statement for it, which a literal
    // list here could never do.
    for (const actionType of KNOMOSIS_SIGNED_ACTION_TYPES) {
      expect(local?.reversibility[actionType]).toBeDefined();
    }
  });

  it('rejects a pin whose typed_data_registry_version diverges from the code SSOT', () => {
    // The shipped file pins the SAME version the EIP-712 signer/verifier uses; a
    // divergent version must fail closed at parse time (boot + CI).
    expect(() => parsePinConfig({ ...KNOMOSIS_PIN, typed_data_registry_version: '999' })).toThrow();
  });

  it('accepts sentinel commit/hashes ONLY for environment=local (fail closed)', () => {
    const base = KNOMOSIS_PIN.deployments[0];
    if (!base) throw new Error('no local deployment');
    // Same sentinel values but environment=testnet must be rejected.
    expect(() =>
      parsePinConfig({
        ...KNOMOSIS_PIN,
        deployments: [{ ...base, environment: 'testnet' }],
      }),
    ).toThrow();
  });

  it.each([
    ['ledger_deployment_id', 'local'], // a word, not the hex of one
    ['resources', { USDC: '02' }],
  ])('refuses a %s the ledger could not mean', (field, value) => {
    const [base] = KNOMOSIS_PIN.deployments;
    expect(() =>
      parsePinConfig({ ...KNOMOSIS_PIN, deployments: [{ ...base, [field]: value }] }),
    ).toThrow();
  });

  it('rejects two NON-RETIRED deployments for the same (environment, chain_id) (G2)', () => {
    const base = KNOMOSIS_PIN.deployments[0];
    if (!base) throw new Error('no local deployment');
    // Two active rows for the same env/chain (distinct ids) → collides with the DB
    // active-only partial unique index; the pin validator must reject it.
    expect(() =>
      parsePinConfig({
        ...KNOMOSIS_PIN,
        deployments: [base, { ...base, deployment_id: crypto.randomUUID() }],
      }),
    ).toThrow();
    // A RETIRED duplicate alongside the active one is allowed (the index excludes
    // retired), so a rotated-away deployment can stay pinned for audit.
    expect(() =>
      parsePinConfig({
        ...KNOMOSIS_PIN,
        deployments: [base, { ...base, deployment_id: crypto.randomUUID(), status: 'retired' }],
      }),
    ).not.toThrow();
  });

  it('pinnedDeployment returns undefined for an unknown id (fail closed)', () => {
    expect(pinnedDeployment('00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });
});

describe('WS-L runtime config (fail-closed)', () => {
  it('defaults have the crypto/governance flags OFF', () => {
    expect(DEFAULT_KNOMOSIS_CONFIG.cryptoEnabled).toBe(false);
    expect(DEFAULT_KNOMOSIS_CONFIG.governanceEnabled).toBe(false);
  });

  it('a valid stored value overrides the default; an invalid one is ignored', async () => {
    const store = new InMemoryPwattConfigStore();
    await storeKnomosisConfigValue(store, 'cryptoEnabled', true);
    await storeKnomosisConfigValue(store, 'maxWalletsPerUser', 'not-a-number');
    const rejected: string[] = [];
    const config = await loadKnomosisConfig(store, (key) => rejected.push(key));
    expect(config.cryptoEnabled).toBe(true);
    expect(config.maxWalletsPerUser).toBe(DEFAULT_KNOMOSIS_CONFIG.maxWalletsPerUser);
    expect(rejected).toContain('maxWalletsPerUser');
  });

  it('a config-store read failure keeps crypto OFF (never flips ON)', async () => {
    const failing = {
      get: async () => {
        throw new Error('store outage');
      },
      set: async () => {},
      clear: async () => {},
    };
    const config = await loadKnomosisConfig(failing);
    expect(config.cryptoEnabled).toBe(false);
    expect(config.governanceEnabled).toBe(false);
  });

  it('validateKnomosisConfigValue rejects unknown keys and bad values', () => {
    expect(validateKnomosisConfigValue('cryptoEnabled', true)).toBeNull();
    expect(validateKnomosisConfigValue('cryptoEnabled', 'yes')).not.toBeNull();
    expect(validateKnomosisConfigValue('unknown_key', 1)).not.toBeNull();
    expect(validateKnomosisConfigValue('highValueThresholdMinorUnits', '100')).toBeNull();
    expect(validateKnomosisConfigValue('highValueThresholdMinorUnits', '-5')).not.toBeNull();
  });
});
