// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Canonical User entity (SPEC §22.1) plus the registration/profile zod schemas
// (WS-D.1.1a/b/d).  No schema here carries an age: Licio is for adults only
// (SPEC §19.4), the first-entry gate asks once, and a sign-up repeats the answer
// as a declaration that is checked and not stored.
//
// WebAuthn-first, passwordless ALWAYS: there is no password field anywhere in
// this surface (WS-D overview).  `userCreateSchema` names exactly one primary
// credential method and carries no shared secret.  A structural test asserts no
// key named `password` exists on any User schema, so a password login path can
// never be built against these types.
//
// `userPublicSchema` is built by `.pick()`-ing an ALLOWLIST of fields off the
// full record (fail-closed: a newly added private field is excluded by default,
// WS-D.1.1d), never by `.omit()`-ing a denylist.
import { z } from 'zod';
import { isoTimestampSchema, uuidSchema } from './common.js';
import { personalizationSettingsSchema, privacySettingsSchema } from './privacy-settings.js';
import { stewardRoleIdSchema } from './steward-roles.js';

// ---------------------------------------------------------------------------
// Enumerations (the §22.1 column domains).
// ---------------------------------------------------------------------------

/**
 * Account lifecycle (§22.1 account_state).  The canonical DB domain.  It is a
 * superset of the WS-C client-facing `accountStateSchema` in `profile.ts`: it
 * adds `deleted` (a tombstone the client never renders), and shares `restricted`
 * — the WS-J moderation sanction under which a user may read + self-serve
 * (profile, data-rights, appeals, block/mute) but not publicly contribute.  The
 * enum deliberately has no `pending`/`unverified` value — verification lives in a
 * separate column (WS-D.1.4a), so an unverified account is still `active` with
 * reduced capabilities (WS-D.1.1a Security/Privacy note).
 */
export const USER_ACCOUNT_STATES = [
  'active',
  'suspended',
  'restricted',
  'deactivated',
  'deleted',
] as const;
export type UserAccountState = (typeof USER_ACCOUNT_STATES)[number];
export const userAccountStateSchema = z.enum(USER_ACCOUNT_STATES);

/**
 * The closed platform-RBAC role vocabulary (WS-D.1.6b, §25.4).  This tuple is
 * the SSOT: the server policy table (`apps/api/src/identity/rbac.ts` ROLES /
 * POLICY) derives its `Role` type from it, so the wire vocabulary and the
 * authorization table can never drift.  Distinct from the WS-J doctrine
 * steward roles (`steward-roles.ts`) — those are per-console duty grants, not
 * platform capabilities.  A user's OWN roles appear on the auth-status
 * context (`userContextSchema.roles`) as a navigation hint; they are NEVER a
 * client-side authorization decision (every console endpoint re-authorizes
 * with the capability + step-up MFA) and never appear on `userPublicSchema`
 * (which compliance officers hold is not other-users' information).
 */
export const PLATFORM_ROLES = [
  'user',
  'expert',
  'moderator',
  'steward',
  'admin',
  'compliance',
  'counsel',
] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];
export const platformRoleSchema = z.enum(PLATFORM_ROLES);

/**
 * Navigation HINTS for the role-gated operator consoles — they mirror the
 * server's authorization derivations and an api-side test asserts the mirror
 * never drifts.  A wrong hint can reveal a LINK, never data: every console
 * endpoint re-authorizes (+ per-session MFA) on every request.
 *
 * The moderation console's real gate is `isStewardActor` (WS-J doctrine): ANY
 * doctrine steward-role grant, or the platform `admin` role (which holds all
 * five doctrine roles implicitly).  The platform `steward` role alone carries
 * NO console access — a doctrine-granted plain `user` does.  The compliance
 * console's gate is the `compliance.review` capability: `compliance`,
 * `counsel`, or — per the 2026-07 final-line-of-defense decision — `admin`.
 */
export function canAccessModerationConsole(
  roles: readonly PlatformRole[],
  stewardRoles: readonly string[],
): boolean {
  return roles.includes('admin') || stewardRoles.length > 0;
}
export function canAccessComplianceConsole(roles: readonly PlatformRole[]): boolean {
  return roles.includes('compliance') || roles.includes('counsel') || roles.includes('admin');
}

/** Handle policy: ASCII alphanumeric + underscore, 3–30 chars (matches the DB CHECK). */
export const HANDLE_PATTERN = /^[A-Za-z0-9_]{3,30}$/;
export const handleSchema = z
  .string()
  .regex(HANDLE_PATTERN, { message: 'handle must be 3–30 chars: letters, digits, underscore' });

/** Email — optional everywhere (passkey/wallet-only accounts carry none, §19.1). */
export const emailSchema = z.string().email().max(254);

/** BCP-47 language tag (loose bounds; full validation is a WS-i18n concern). */
export const localeSchema = z.string().min(2).max(35);

/**
 * The 18+ declaration every account creation must carry (SPEC §19.4).  A literal
 * `true`: a request without it, or with any other value, never reaches a handler,
 * so an account's existence is the record that its owner declared it.
 */
export const adultDeclarationSchema = z.literal(true);

// ---------------------------------------------------------------------------
// Registration / profile schemas (WS-D.1.1d).
// ---------------------------------------------------------------------------

/** Primary credential methods (no password — WebAuthn-first, passwordless). */
export const PRIMARY_CREDENTIAL_METHODS = ['webauthn', 'email_otp', 'wallet'] as const;
export type PrimaryCredentialMethod = (typeof PRIMARY_CREDENTIAL_METHODS)[number];
export const primaryCredentialMethodSchema = z.enum(PRIMARY_CREDENTIAL_METHODS);

/**
 * Fields needed to create an account.  Email is OPTIONAL; `primary_credential`
 * names exactly one method (the proof itself is carried by the method-specific
 * registration route).  There is NO password field, by construction.
 */
export const userCreateSchema = z
  .object({
    handle: handleSchema,
    display_name: z.string().min(1).max(80),
    email: emailSchema.optional(),
    primary_credential: primaryCredentialMethodSchema,
  })
  .strict();
export type UserCreate = z.infer<typeof userCreateSchema>;

/** Partial profile update (self-service).  Privacy/personalization included. */
export const userUpdateSchema = z
  .object({
    display_name: z.string().min(1).max(80),
    locale: localeSchema,
    privacy_settings: privacySettingsSchema,
    personalization_settings: personalizationSettingsSchema,
  })
  .partial()
  .strict();
export type UserUpdate = z.infer<typeof userUpdateSchema>;

/** The full persisted User row (§22.1), the source for the public/private views. */
export const userRecordSchema = z
  .object({
    user_id: uuidSchema,
    handle: handleSchema,
    display_name: z.string().min(1).max(80),
    email: emailSchema.nullable(),
    account_state: userAccountStateSchema,
    locale: localeSchema.nullable(),
    privacy_settings: privacySettingsSchema,
    personalization_settings: personalizationSettingsSchema,
    /** Doctrine steward-role grants (WS-J / STEWARD_ROLES.md); empty for a
     *  non-steward.  Private — excluded from `userPublicSchema` by allowlist. */
    steward_roles: z.array(stewardRoleIdSchema).default([]),
    created_at: isoTimestampSchema,
    updated_at: isoTimestampSchema,
  })
  .strict();
export type UserRecord = z.infer<typeof userRecordSchema>;

/**
 * Fields safe to expose to OTHER users.  Built by allowlisting via `.pick()` so a
 * future private field is excluded by default (fail-closed leak prevention).
 * Explicitly excludes email, privacy_settings, and personalization_settings.
 */
export const userPublicSchema = userRecordSchema
  .pick({
    user_id: true,
    handle: true,
    display_name: true,
    locale: true,
    account_state: true,
    created_at: true,
  })
  // `.pick()` inherits the record's `.strict()`; `.strip()` makes parsing a full
  // record DROP the unlisted private fields instead of throwing — the leak guard.
  .strip();
export type UserPublic = z.infer<typeof userPublicSchema>;

/** The authenticated user's own full record (all private fields included). */
export const userPrivateSchema = userRecordSchema;
export type UserPrivate = z.infer<typeof userPrivateSchema>;
