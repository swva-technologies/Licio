// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { DEFAULT_FEED_MODE, LEGACY_FEED_MODES, normalizeFeedMode } from '../schemas/feed.js';
import {
  defaultPersonalizationSettings,
  defaultPrivacySettings,
  migratePersonalizationSettings,
  migratePrivacySettings,
  PRIVACY_SETTINGS_VERSION,
  personalizationSettingsSchema,
  privacySettingsSchema,
} from '../schemas/privacy-settings.js';
import { DEFAULT_USER_SETTINGS } from '../schemas/profile.js';

describe('defaultPrivacySettings', () => {
  it('is a valid, current-version PrivacySettings', () => {
    const d = defaultPrivacySettings();
    expect(() => privacySettingsSchema.parse(d)).not.toThrow();
    expect(d.schema_version).toBe(PRIVACY_SETTINGS_VERSION);
  });

  it('is privacy-protective by default (sharing OFF, local, strict, sync OFF)', () => {
    const d = defaultPrivacySettings();
    expect(d.data_sharing_preferences.analytics_opt_in).toBe(false);
    expect(d.data_sharing_preferences.aggregate_signal_opt_in).toBe(false);
    expect(d.local_vs_server_personalization).toBe('local');
    expect(d.sensitive_topic_handling).toBe('strict');
    expect(d.cross_device_sync).toBe(false);
  });
});

describe('privacySettingsSchema validation', () => {
  it('rejects an unknown key (.strict blocks mass-assignment)', () => {
    const withExtra = { ...defaultPrivacySettings(), injected: true };
    expect(() => privacySettingsSchema.parse(withExtra)).toThrow();
  });

  it('rejects an out-of-range quiet-hours time', () => {
    const bad = {
      ...defaultPrivacySettings(),
      notification_preferences: {
        ...defaultPrivacySettings().notification_preferences,
        quiet_hours_start: '25:00',
      },
    };
    expect(() => privacySettingsSchema.parse(bad)).toThrow();
  });

  it('rejects a bad enum value', () => {
    const bad = { ...defaultPrivacySettings(), attention_retention_preference: 'forever' };
    expect(() => privacySettingsSchema.parse(bad)).toThrow();
  });
});

describe('migratePrivacySettings', () => {
  it('fills a legacy blob (no schema_version) with current defaults', () => {
    const legacy = { personalization_enabled: false, cross_device_sync: true };
    const migrated = migratePrivacySettings(legacy);
    expect(migrated.schema_version).toBe(PRIVACY_SETTINGS_VERSION);
    expect(migrated.personalization_enabled).toBe(false);
    expect(migrated.cross_device_sync).toBe(true);
    // Untouched fields take the current defaults — including the
    // identification floor added after the first at-rest blobs were written.
    expect(migrated.sensitive_topic_handling).toBe('strict');
    expect(migrated.attention_privacy_level).toBe('standard');
  });

  it('preserves a stored identification floor through migration', () => {
    const migrated = migratePrivacySettings({ attention_privacy_level: 'minimum' });
    expect(migrated.attention_privacy_level).toBe('minimum');
  });

  it('drops unknown keys rather than smuggling them through', () => {
    const migrated = migratePrivacySettings({ evil: 'payload' });
    expect('evil' in migrated).toBe(false);
  });

  it('returns defaults for a non-object blob', () => {
    expect(migratePrivacySettings(null)).toEqual(defaultPrivacySettings());
    expect(migratePrivacySettings('string')).toEqual(defaultPrivacySettings());
    expect(migratePrivacySettings([1, 2, 3])).toEqual(defaultPrivacySettings());
  });

  it('stays total: repairs invalid stored values from the privacy-safe defaults', () => {
    // A malformed at-rest blob must never make the helper throw (which would
    // 500 every read of the affected user); the offending field falls back to
    // its default instead.
    const bad = migratePrivacySettings({ cross_device_sync: 'yes' });
    expect(bad.cross_device_sync).toBe(defaultPrivacySettings().cross_device_sync);
    expect(
      migratePrivacySettings({ attention_retention_preference: 'forever' })
        .attention_retention_preference,
    ).toBe('default');
    // An invalid NESTED value resets its whole block to the privacy-safe default.
    const nested = migratePrivacySettings({
      notification_preferences: { digest_mode: 'hourly-nonsense' },
    });
    expect(nested.notification_preferences).toEqual(
      defaultPrivacySettings().notification_preferences,
    );
  });

  it('deep-merges nested notification/data-sharing blocks', () => {
    const migrated = migratePrivacySettings({
      notification_preferences: { push_enabled: true },
      data_sharing_preferences: { analytics_opt_in: true },
    });
    expect(migrated.notification_preferences.push_enabled).toBe(true);
    // The unspecified nested fields come from defaults.
    expect(migrated.notification_preferences.digest_mode).toBe('daily');
    expect(migrated.data_sharing_preferences.analytics_opt_in).toBe(true);
    expect(migrated.data_sharing_preferences.aggregate_signal_opt_in).toBe(false);
  });
});

describe('personalization settings', () => {
  it('defaults are valid and bounded', () => {
    const d = defaultPersonalizationSettings();
    expect(() => personalizationSettingsSchema.parse(d)).not.toThrow();
    expect(d.topic_preferences).toEqual([]);
  });

  it('the DEFAULT feed_mode stays legacy-parseable until the compat cut', () => {
    // Rollout compat: the defaults are SEEDED into new accounts and EMITTED
    // on `/v1/privacy/settings`, `/v1/feed/preferences`, and `/v1/settings`
    // (for users with no stored row) — a pre-redesign cached bundle validates
    // those responses against the OLD mode enum, so a canonical default would
    // break every settings read on stale bundles. Consumers normalize
    // (`normalizeFeedMode`). Delete this pin together with LEGACY_FEED_MODES.
    expect(LEGACY_FEED_MODES).toContain(defaultPersonalizationSettings().feed_mode);
    expect(LEGACY_FEED_MODES).toContain(DEFAULT_USER_SETTINGS.feed_mode);
    // …and both normalize to the canonical default for the new client.
    expect(normalizeFeedMode(defaultPersonalizationSettings().feed_mode)).toBe(DEFAULT_FEED_MODE);
    expect(normalizeFeedMode(DEFAULT_USER_SETTINGS.feed_mode)).toBe(DEFAULT_FEED_MODE);
  });

  it('rejects more than the bounded number of topic preferences', () => {
    const tooMany = {
      ...defaultPersonalizationSettings(),
      topic_preferences: Array.from({ length: 51 }, (_, i) => `t${i}`),
    };
    expect(() => personalizationSettingsSchema.parse(tooMany)).toThrow();
  });

  it('migrates a legacy personalization blob', () => {
    const migrated = migratePersonalizationSettings({ feed_mode: 'chronological' });
    expect(migrated.schema_version).toBe(PRIVACY_SETTINGS_VERSION);
    expect(migrated.feed_mode).toBe('chronological');
  });

  it('stays total: repairs an invalid personalization value from the default', () => {
    const migrated = migratePersonalizationSettings({ feed_mode: 'nonexistent' });
    expect(migrated.feed_mode).toBe(defaultPersonalizationSettings().feed_mode);
  });

  it('returns defaults for a non-object personalization blob', () => {
    expect(migratePersonalizationSettings(undefined)).toEqual(defaultPersonalizationSettings());
  });
});
