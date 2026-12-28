// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { createDrizzleComplianceStores } from '../compliance/drizzle-compliance-stores.js';
import {
  createInMemoryComplianceServices,
  type InMemoryComplianceOptions,
} from '../compliance/services.js';
import { InMemoryPwattConfigStore } from '../events/stores.js';
import { installStores } from '../lib/install-stores.js';

describe('installing durable stores into a container', () => {
  it('replaces the adapters in place and leaves the rest', () => {
    const container = { store: 'memory', limit: () => 1 };
    installStores(container, { store: 'postgres' });
    expect(container.store).toBe('postgres');
    expect(container.limit()).toBe(1);
  });

  it('refuses a bundle whose key means something else', () => {
    const container = { config: () => 1 };
    // @ts-expect-error -- `config` is a function in the container and a store here
    installStores(container, { config: { get: () => 1 } });
  });

  // The production server read `config()` right after this call and crashed.
  it('the durable compliance stores leave the config reader callable', () => {
    const options: InMemoryComplianceOptions = { configStore: new InMemoryPwattConfigStore() };
    const services = createInMemoryComplianceServices(options);
    const before = services.cases;
    installStores(services, createDrizzleComplianceStores({} as never));
    expect(services.config().eventRetentionOverrides).toEqual({});
    expect(services.cases).not.toBe(before);
  });
});
