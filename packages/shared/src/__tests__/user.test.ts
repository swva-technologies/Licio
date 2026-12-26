// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  defaultPersonalizationSettings,
  defaultPrivacySettings,
} from '../schemas/privacy-settings.js';
import {
  HANDLE_PATTERN,
  handleSchema,
  USER_ACCOUNT_STATES,
  userAccountStateSchema,
  userCreateSchema,
  userPublicSchema,
  userRecordSchema,
  userUpdateSchema,
} from '../schemas/user.js';

describe('handle validation', () => {
  it('accepts valid handles and rejects invalid ones', () => {
    for (const ok of ['abc', 'User_123', 'a'.repeat(30)]) {
      expect(HANDLE_PATTERN.test(ok)).toBe(true);
      expect(() => handleSchema.parse(ok)).not.toThrow();
    }
    for (const bad of ['ab', 'a'.repeat(31), 'has space', 'dot.dot', 'emoji😀', '']) {
      expect(() => handleSchema.parse(bad)).toThrow();
    }
  });
});

describe('userCreateSchema', () => {
  it('parses a valid passkey-only registration (no email, no password)', () => {
    const parsed = userCreateSchema.parse({
      handle: 'newuser',
      display_name: 'New User',
      primary_credential: 'webauthn',
    });
    expect(parsed.email).toBeUndefined();
  });

  it('has NO password field anywhere in its shape (structural)', () => {
    const shapeKeys = Object.keys(userCreateSchema.shape);
    expect(shapeKeys).not.toContain('password');
    expect(shapeKeys.some((k) => /pass(word|phrase|code)/i.test(k))).toBe(false);
  });

  it('rejects an unknown key (e.g. a smuggled password)', () => {
    expect(() =>
      userCreateSchema.parse({
        handle: 'newuser',
        display_name: 'New User',
        primary_credential: 'webauthn',
        password: 'hunter2',
      }),
    ).toThrow();
  });

  it('requires a primary credential method', () => {
    expect(() => userCreateSchema.parse({ handle: 'newuser', display_name: 'New User' })).toThrow();
  });

  it('validates email format when an email is supplied', () => {
    expect(() =>
      userCreateSchema.parse({
        handle: 'newuser',
        display_name: 'New User',
        email: 'not-an-email',
        primary_credential: 'email_otp',
      }),
    ).toThrow();
  });
});

describe('userUpdateSchema', () => {
  it('accepts a partial update', () => {
    expect(() => userUpdateSchema.parse({ display_name: 'Renamed' })).not.toThrow();
    expect(() => userUpdateSchema.parse({})).not.toThrow();
  });

  it('rejects unknown keys', () => {
    expect(() => userUpdateSchema.parse({ account_state: 'deleted' })).toThrow();
  });
});

describe('account_state domain (WS-J restricted)', () => {
  it('includes the restricted sanction and parses it', () => {
    expect(USER_ACCOUNT_STATES).toContain('restricted');
    expect(userAccountStateSchema.parse('restricted')).toBe('restricted');
    // The full DB domain (superset of the client schema, which omits `deleted`).
    expect([...USER_ACCOUNT_STATES]).toEqual([
      'active',
      'suspended',
      'restricted',
      'deactivated',
      'deleted',
    ]);
  });
});

describe('userPublicSchema leak guard', () => {
  const fullRecord = {
    user_id: '11111111-1111-4111-8111-111111111111',
    handle: 'someone',
    display_name: 'Some One',
    email: 'private@example.com',
    account_state: 'active' as const,
    locale: 'en-US',
    privacy_settings: defaultPrivacySettings(),
    personalization_settings: defaultPersonalizationSettings(),
    steward_roles: [],
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
  };

  it('is a valid full record to begin with', () => {
    expect(() => userRecordSchema.parse(fullRecord)).not.toThrow();
  });

  it('strips every private field when parsing a full record', () => {
    const pub = userPublicSchema.parse(fullRecord) as Record<string, unknown>;
    for (const secret of [
      'email',
      'privacy_settings',
      'personalization_settings',
      'steward_roles',
      'updated_at',
    ]) {
      expect(secret in pub).toBe(false);
    }
    // Public fields survive.
    expect(pub['handle']).toBe('someone');
    expect(pub['user_id']).toBe(fullRecord.user_id);
  });
});
