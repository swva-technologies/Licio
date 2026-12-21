// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Transport hints at registration.  `@simplewebauthn/server` 14 reports
// `response.transports` as the raw strings the browser sent (13 typed them as
// a closed union), so `verifyRegistration` keeps only the hints the credential
// store's `webauthnTransportSchema` accepts.  An unknown hint is advisory and
// unsigned: it is dropped, never allowed to fail the stored record's enum on
// insert, and never allowed to fail the registration either.

import { beforeEach, describe, expect, it } from 'vitest';
import { InMemoryEphemeralStore } from '../ephemeral-store.js';
import { createRegistrationOptions, verifyRegistration, type WebAuthnConfig } from '../webauthn.js';
import { SoftwareAuthenticator } from './software-authenticator.js';

const CONFIG: WebAuthnConfig = {
  rpName: 'Licio',
  rpID: 'licio.app',
  origin: 'https://licio.app',
};
const USER = '22222222-2222-4222-8222-222222222222';

describe('registration transport hints', () => {
  let store: InMemoryEphemeralStore;
  let authenticator: SoftwareAuthenticator;

  beforeEach(() => {
    store = new InMemoryEphemeralStore();
    authenticator = new SoftwareAuthenticator();
  });

  async function registerWithTransports(transports: string[]) {
    const options = await createRegistrationOptions(store, CONFIG, {
      userId: USER,
      userName: 'u',
      userDisplayName: 'U',
      existingCredentials: [],
    });
    const response = authenticator.register(options.challenge, CONFIG.rpID, CONFIG.origin);
    return verifyRegistration(store, CONFIG, {
      userId: USER,
      response: { ...response, response: { ...response.response, transports } },
    });
  }

  it('keeps every hint the credential store knows, in order', async () => {
    const result = await registerWithTransports(['internal', 'hybrid', 'cable']);
    if (!result.ok) throw new Error('registration failed');
    expect(result.credential.transports).toEqual(['internal', 'hybrid', 'cable']);
  });

  it('drops a hint the store does not know instead of failing', async () => {
    const result = await registerWithTransports(['carrier-pigeon', 'usb']);
    if (!result.ok) throw new Error('registration failed');
    expect(result.credential.transports).toEqual(['usb']);
  });
});
