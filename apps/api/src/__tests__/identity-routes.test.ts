// SPDX-License-Identifier: AGPL-3.0-or-later
import { defaultPersonalizationSettings, defaultPrivacySettings } from '@licio/shared';
import { privateKeyToAccount } from 'viem/accounts';
import { createSiweMessage } from 'viem/siwe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { SoftwareAuthenticator } from '../identity/__tests__/software-authenticator.js';
import { InMemoryEphemeralStore } from '../identity/ephemeral-store.js';
import {
  createInMemoryIdentityServices,
  type IdentityConfig,
  type IdentityServices,
  type RecordingMailer,
  setIdentityServices,
} from '../identity/services.js';
import { createRegistrationOptions, verifyRegistration } from '../identity/webauthn.js';
import { accountRefForEmail } from '../routes/auth-support.js';
import { cookieOf, redeemEmailSignup, requestEmailSignup } from './email-signup-helpers.js';
import { signupCaptcha } from './pow-test-helpers.js';

const CONFIG: IdentityConfig = {
  masterSecret: 'test-master-secret-at-least-32-characters-long',
  webauthn: { rpName: 'Licio', rpID: 'localhost', origin: 'http://localhost' },
  siwe: { domain: 'localhost', uri: 'http://localhost', chainAllowlist: [1] },
  signupPow: { maxNumber: 16 },
};

let services: IdentityServices;

/** Typed JSON reader (Node undici types Response.json() as unknown). */
async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function jsonHeaders(cookie?: string): Record<string, string> {
  return { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) };
}
function extractCookie(res: Response, name: string): string | undefined {
  for (const sc of res.headers.getSetCookie()) {
    const value = sc.match(new RegExp(`^${name}=([^;]*)`))?.[1];
    if (value) return `${name}=${value}`;
  }
  return undefined;
}

async function seedVerifiedUser(overrides: { email?: string; handle?: string } = {}) {
  const user = await services.store.createUser({
    handle: overrides.handle ?? 'user1',
    displayName: 'User One',
    email: overrides.email ?? 'user@example.com',
    accountState: 'active',
    locale: null,
    privacySettings: defaultPrivacySettings(),
    personalizationSettings: defaultPersonalizationSettings(),
    roles: ['user'],
  });
  await services.store.setAuth(user.userId, {
    emailVerified: true,
    emailVerifiedAt: new Date().toISOString(),
  });
  return user;
}

/** Drive the email-OTP login and return the session cookie. */
async function loginViaEmail(app: ReturnType<typeof createApp>, email: string): Promise<string> {
  const start = await app.request('/v1/auth/email/start', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ email }),
  });
  const attempt = extractCookie(start, '__Host-otp') as string;
  const code = (services.mailer as RecordingMailer).codes.at(-1)?.code as string;
  const verify = await app.request('/v1/auth/email/verify-login', {
    method: 'POST',
    headers: jsonHeaders(attempt),
    body: JSON.stringify({ code }),
  });
  expect(verify.status).toBe(200);
  return extractCookie(verify, '__Host-sid') as string;
}

beforeEach(async () => {
  services = createInMemoryIdentityServices(CONFIG);
  setIdentityServices(services);
});
afterEach(async () => {
  await services.store.clear();
});

describe('POST /v1/auth/register (18+ declaration)', () => {
  it.each([undefined, false, 'true'])('refuses %s and creates NO user', async (declared) => {
    const app = createApp();
    const res = await app.request('/v1/auth/register', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        handle: 'undeclared',
        display_name: 'Undeclared',
        email: 'undeclared@example.com',
        adult_declared: declared,
        captcha: await signupCaptcha(app),
      }),
    });
    expect(res.status).toBe(400);
    expect(await services.store.getUserByHandle('undeclared')).toBeNull();
  });

  it('creates the account, verified and signed in, only when the emailed code is entered', async () => {
    const app = createApp();
    const mailer = services.mailer as RecordingMailer;
    const accepted = await requestEmailSignup(app, {
      email: 'adult@example.com',
      handle: 'adult1',
    });
    expect(accepted.status).toBe(200);
    expect(await services.store.getUserByHandle('adult1')).toBeNull();

    const wrong = await redeemEmailSignup(app, accepted, 'AAAAAAAA');
    expect(wrong.status).toBe(400);
    const code = mailer.codes.at(-1)?.code as string;
    const elsewhere = await app.request('/v1/auth/register/verify', {
      method: 'POST',
      headers: jsonHeaders(), // the right code, in another browser
      body: JSON.stringify({ code }),
    });
    expect(elsewhere.status).toBe(400);

    const redeemed = await redeemEmailSignup(app, accepted, code);
    expect(redeemed.status).toBe(200);
    const user = await services.store.getUserByHandle('adult1');
    expect(user?.email).toBe('adult@example.com');
    expect((await services.store.getAuth(user?.userId as string))?.emailVerified).toBe(true);
    const sid = cookieOf(redeemed, '__Host-sid');
    expect((await app.request('/v1/privacy/settings', { headers: { cookie: sid } })).status).toBe(
      200,
    );
    // Single use.
    expect((await redeemEmailSignup(app, accepted, code)).status).toBe(400);
  });

  it('leaves no account behind when the audit row cannot be written', async () => {
    const app = createApp();
    const mailer = services.mailer as RecordingMailer;
    const accepted = await requestEmailSignup(app, { email: 'torn@example.com', handle: 'torn' });
    services.audit.append = async () => {
      throw new Error('audit store down');
    };
    const res = await redeemEmailSignup(app, accepted, mailer.codes.at(-1)?.code as string);
    expect(res.status).toBe(500);
    expect(await services.store.getUserByHandle('torn')).toBeNull();
  });

  it.each([
    ['handle_taken', { handle: 'raced', email: 'other@example.com' }],
    ['email_taken', { handle: 'other', email: 'raced@example.com' }],
  ])('answers %s when the name went to someone else in the meantime', async (code, winner) => {
    const app = createApp();
    const mailer = services.mailer as RecordingMailer;
    const accepted = await requestEmailSignup(app, { email: 'raced@example.com', handle: 'raced' });
    const emailed = mailer.codes.at(-1)?.code as string;
    await seedVerifiedUser(winner);
    const res = await redeemEmailSignup(app, accepted, emailed);
    expect(res.status).toBe(409);
    expect((await readJson<{ error: { code: string } }>(res)).error.code).toBe(code);
  });
});

describe('registration does not say whether an email has an account (JUL-068)', () => {
  const KNOWN = 'dup@example.com';
  const UNKNOWN = 'new@example.com';

  /** Everything the caller can see, with the random ids (attempt, request) blanked. */
  async function observable(res: Response): Promise<string> {
    const headers = [...res.headers].map(([name, value]) => `${name}: ${value}`);
    return [res.status, ...headers, await res.text()]
      .join('\n')
      .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '<id>');
  }

  it('gives the same bytes at every step for a known and an unknown address', async () => {
    await seedVerifiedUser({ email: KNOWN, handle: 'owner' });
    const app = createApp();
    const transcript = async (email: string, handle: string) => {
      const accepted = await requestEmailSignup(app, { email, handle });
      const steps = [await observable(accepted.clone())];
      // Straight away again: the cooldown must not differ either.
      steps.push(await observable(await requestEmailSignup(app, { email, handle })));
      // One more wrong code than the attempt cap.
      for (let i = 0; i < 6; i += 1) {
        steps.push(await observable(await redeemEmailSignup(app, accepted, 'AAAAAAAA')));
      }
      // Asking again must not find the handle claimed by the first request.
      const other = await requestEmailSignup(app, { email: `x-${email}`, handle });
      steps.push(await observable(other));
      return steps;
    };
    const known = await transcript(KNOWN, 'probe_one');
    expect(known).toEqual(await transcript(UNKNOWN, 'probe_two'));
    expect(known[0]).toContain('__Host-emsignup=<id>');
    expect(known[0]).not.toContain('__Host-sid');
    expect(known[1]).toContain('cooldown');
  });

  it('writes the same records for both, and mails the owner instead of a code', async () => {
    await seedVerifiedUser({ email: KNOWN, handle: 'owner' });
    const app = createApp();
    const writes: string[][] = [];
    for (const [email, handle] of [
      [KNOWN, 'probe_one'],
      [UNKNOWN, 'probe_two'],
    ] as const) {
      const keys: string[] = [];
      for (const store of [services.challenges, services.otp]) {
        const set = InMemoryEphemeralStore.prototype.set.bind(store);
        store.set = async (key, value, ttl) => {
          keys.push(key.replace(/:.*/, ''));
          return set(key, value, ttl);
        };
      }
      await requestEmailSignup(app, { email, handle });
      writes.push(keys);
    }
    expect(writes[0]).toEqual(writes[1]);
    const mailer = services.mailer as RecordingMailer;
    await vi.waitFor(() =>
      expect(mailer.notices.map((n) => [n.to, n.kind])).toEqual([
        [KNOWN, 'duplicate_registration'],
      ]),
    );
    expect(mailer.codes.map((sent) => sent.to)).toEqual([UNKNOWN]);
  });
});

describe('email-OTP login', () => {
  it('returns 202 with a uniform body whether or not the email exists', async () => {
    const app = createApp();
    const unknown = await app.request('/v1/auth/email/start', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ email: 'nobody@example.com' }),
    });
    expect(unknown.status).toBe(202);
    expect(await unknown.json()).toEqual({ status: 'accepted' });
    // No code is minted for a non-account.
    expect((services.mailer as RecordingMailer).codes).toHaveLength(0);
  });

  it('logs a verified user in and sets the __Host-sid session cookie', async () => {
    await seedVerifiedUser({ email: 'login@example.com', handle: 'loginuser' });
    const app = createApp();
    const start = await app.request('/v1/auth/email/start', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ email: 'login@example.com' }),
    });
    const attempt = extractCookie(start, '__Host-otp') as string;
    const code = (services.mailer as RecordingMailer).codes.at(-1)?.code as string;
    const verify = await app.request('/v1/auth/email/verify-login', {
      method: 'POST',
      headers: jsonHeaders(attempt),
      body: JSON.stringify({ code }),
    });
    expect(verify.status).toBe(200);
    const sidCookie = verify.headers.getSetCookie().find((c) => c.startsWith('__Host-sid='));
    expect(sidCookie).toContain('HttpOnly');
    expect(sidCookie).toContain('Secure');
    expect(sidCookie).toContain('SameSite=Strict');
  });

  it('rejects a correct code presented WITHOUT the matching attempt cookie (browser binding)', async () => {
    await seedVerifiedUser({ email: 'bind@example.com', handle: 'binduser' });
    const app = createApp();
    await app.request('/v1/auth/email/start', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ email: 'bind@example.com' }),
    });
    const code = (services.mailer as RecordingMailer).codes.at(-1)?.code as string;
    const verify = await app.request('/v1/auth/email/verify-login', {
      method: 'POST',
      headers: jsonHeaders(), // no attempt cookie
      body: JSON.stringify({ code }),
    });
    expect(verify.status).toBe(400);
  });
});

describe('sign-in does not say whether an email has an account', () => {
  it('locks out wrong codes for an unknown address exactly as for a known one', async () => {
    await seedVerifiedUser({ email: 'known@example.com', handle: 'knownuser' });
    const app = createApp();
    const probe = async (email: string) => {
      const statuses: number[] = [];
      for (let round = 0; round < 3; round += 1) {
        const start = await app.request('/v1/auth/email/start', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({ email }),
        });
        const attempt = extractCookie(start, '__Host-otp') as string;
        for (let guess = 0; guess < 5; guess += 1) {
          const res = await app.request('/v1/auth/email/verify-login', {
            method: 'POST',
            headers: jsonHeaders(attempt),
            body: JSON.stringify({ code: 'AAAAAAAA' }),
          });
          statuses.push(res.status);
        }
        // Past the mailbox cooldown, inside the lockout.
        await services.otp.delete(`emailresend:login:${accountRefForEmail(services, email)}`);
      }
      return statuses;
    };
    const known = await probe('known@example.com');
    expect(known).toContain(429);
    expect(await probe('unknown@example.com')).toEqual(known);
  });
});

describe('GET /v1/auth/status', () => {
  it('is unauthenticated without a session and authenticated with one', async () => {
    await seedVerifiedUser({ email: 's@example.com', handle: 'statususer' });
    const app = createApp();
    const anon = await app.request('/v1/auth/status');
    expect((await readJson<{ authenticated: boolean }>(anon)).authenticated).toBe(false);

    const sid = await loginViaEmail(app, 's@example.com');
    const authed = await app.request('/v1/auth/status', { headers: { cookie: sid } });
    const body = await readJson<{
      authenticated: boolean;
      user: { handle: string; roles: string[]; steward_roles: string[] };
    }>(authed);
    expect(body.authenticated).toBe(true);
    expect(body.user.handle).toBe('statususer');
    // The user's OWN roles + doctrine grants ride the status context (the
    // console-nav hints; deliberately NOT on the strict login echo —
    // bundle-rollout compat).
    expect(body.user.roles).toEqual(['user']);
    expect(body.user.steward_roles).toEqual([]);
  });

  it('reports a RESTRICTED account as authenticated, with its real state', async () => {
    // The restrict sanction costs the write paths, not the account: the login
    // path mints a session for it and `requireAuth` admits it so the member can
    // appeal and exercise data rights.  This projection reporting
    // `authenticated: false` was a lockout the API never imposed — the client's
    // route guard reads it, so every self-service page bounced to /login while
    // the session behind it was perfectly valid.
    const user = await seedVerifiedUser({ email: 'restr@example.com', handle: 'restruser' });
    const app = createApp();
    const sid = await loginViaEmail(app, 'restr@example.com');
    await services.store.updateUser(user.userId, { accountState: 'restricted' });
    const res = await app.request('/v1/auth/status', { headers: { cookie: sid } });
    const body = await readJson<{
      authenticated: boolean;
      user: { account_state: string };
    }>(res);
    expect(body.authenticated).toBe(true);
    // …and the state is REPORTED, not flattened to 'active' — the restricted
    // banner and the disabled write affordances are rendered from it.
    expect(body.user.account_state).toBe('restricted');
  });

  it('reports a SUSPENDED account as unauthenticated', async () => {
    const user = await seedVerifiedUser({ email: 'suspst@example.com', handle: 'suspstuser' });
    const app = createApp();
    const sid = await loginViaEmail(app, 'suspst@example.com');
    await services.store.updateUser(user.userId, { accountState: 'suspended' });
    const res = await app.request('/v1/auth/status', { headers: { cookie: sid } });
    expect((await readJson<{ authenticated: boolean }>(res)).authenticated).toBe(false);
  });
});

describe('active sessions', () => {
  it('lists, revokes by ref, and 404s a cross-user ref', async () => {
    await seedVerifiedUser({ email: 'sess@example.com', handle: 'sessuser' });
    const app = createApp();
    const sid = await loginViaEmail(app, 'sess@example.com');

    const list = await app.request('/v1/auth/sessions', { headers: { cookie: sid } });
    const { sessions } = await readJson<{
      sessions: Array<{ current: boolean; session_ref: string }>;
    }>(list);
    expect(sessions).toHaveLength(1);
    const only = sessions[0];
    if (!only) throw new Error('expected one session');
    expect(only.current).toBe(true);

    // A made-up ref belonging to no session of this user → 404 (no oracle).
    const bad = await app.request('/v1/auth/sessions/deadbeefdead', {
      method: 'DELETE',
      headers: { cookie: sid },
    });
    expect(bad.status).toBe(404);

    const del = await app.request(`/v1/auth/sessions/${only.session_ref}`, {
      method: 'DELETE',
      headers: { cookie: sid },
    });
    expect(del.status).toBe(200);
    // The session is gone → subsequent requests are unauthenticated.
    const after = await app.request('/v1/auth/sessions', { headers: { cookie: sid } });
    expect(after.status).toBe(401);
  });

  it('rejects protected routes with no session (fail-closed)', async () => {
    const app = createApp();
    const res = await app.request('/v1/auth/sessions');
    expect(res.status).toBe(401);
  });

  it('denies a suspended account', async () => {
    const user = await seedVerifiedUser({ email: 'susp@example.com', handle: 'suspuser' });
    const app = createApp();
    const sid = await loginViaEmail(app, 'susp@example.com');
    await services.store.updateUser(user.userId, { accountState: 'suspended' });
    const res = await app.request('/v1/auth/sessions', { headers: { cookie: sid } });
    expect(res.status).toBe(403);
  });
});

describe('WebAuthn passkey login (real assertion)', () => {
  it('authenticates a registered passkey end-to-end', async () => {
    const user = await seedVerifiedUser({ email: 'pk@example.com', handle: 'pkuser' });
    // Seed a credential by running the registration ceremony through the service.
    const authenticator = new SoftwareAuthenticator();
    const regOptions = await createRegistrationOptions(services.challenges, CONFIG.webauthn, {
      userId: user.userId,
      userName: 'pkuser',
      userDisplayName: 'PK',
      existingCredentials: [],
    });
    const reg = await verifyRegistration(services.challenges, CONFIG.webauthn, {
      userId: user.userId,
      response: authenticator.register(
        regOptions.challenge,
        CONFIG.webauthn.rpID,
        CONFIG.webauthn.origin,
      ),
    });
    if (!reg.ok) throw new Error('seed registration failed');
    await services.store.addWebauthn({
      credentialId: reg.credential.credentialId,
      userId: user.userId,
      publicKey: reg.credential.publicKey,
      counter: reg.credential.counter,
      deviceType: reg.credential.deviceType,
      deviceName: 'Test Key',
      transports: reg.credential.transports,
      backedUp: reg.credential.backedUp,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
    });

    const app = createApp();
    const optRes = await app.request('/v1/auth/webauthn/authenticate/options', {
      method: 'POST',
      headers: jsonHeaders(),
    });
    const attempt = extractCookie(optRes, '__Host-wa') as string;
    const options = await readJson<{ challenge: string }>(optRes);
    const assertion = authenticator.authenticate(
      options.challenge,
      CONFIG.webauthn.rpID,
      CONFIG.webauthn.origin,
      7,
    );
    const verify = await app.request('/v1/auth/webauthn/authenticate/verify', {
      method: 'POST',
      headers: jsonHeaders(attempt),
      body: JSON.stringify({ response: assertion }),
    });
    expect(verify.status).toBe(200);
    expect((await readJson<{ status: string }>(verify)).status).toBe('authenticated');
  });
});

describe('Sign-In with Ethereum (first-time signup)', () => {
  const key = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d' as const;
  const account = privateKeyToAccount(key);

  async function walletAttempt(app: ReturnType<typeof createApp>, declared: boolean) {
    const nonceRes = await app.request('/v1/auth/wallet/nonce', {
      method: 'POST',
      headers: jsonHeaders(),
    });
    const attempt = extractCookie(nonceRes, '__Host-siwe') as string;
    const { nonce } = await readJson<{ nonce: string }>(nonceRes);
    const message = createSiweMessage({
      address: account.address,
      domain: CONFIG.siwe.domain,
      uri: CONFIG.siwe.uri,
      version: '1',
      chainId: 1,
      nonce,
      issuedAt: new Date(),
    });
    const signature = await account.signMessage({ message });
    return app.request('/v1/auth/wallet/verify', {
      method: 'POST',
      headers: jsonHeaders(attempt),
      body: JSON.stringify({
        message,
        signature,
        handle: 'walletuser',
        display_name: 'Wallet',
        ...(declared ? { adult_declared: true } : {}),
        // The account-minting branch requires the sign-up proof-of-work.
        captcha: await signupCaptcha(app),
      }),
    });
  }

  it('creates an account on first wallet sign-in', async () => {
    const app = createApp();
    const res = await walletAttempt(app, true);
    expect(res.status).toBe(200);
    expect((await readJson<{ status: string }>(res)).status).toBe('authenticated');
    expect(await services.store.getUserByHandle('walletuser')).not.toBeNull();
  });

  it('refuses a wallet signup without the 18+ declaration', async () => {
    const app = createApp();
    const res = await walletAttempt(app, false);
    expect(res.status).toBe(400);
    expect(await services.store.getUserByHandle('walletuser')).toBeNull();
  });

  it('resolves an EXISTING auth-wallet on a second sign-in (no signup details needed)', async () => {
    const app = createApp();
    expect((await walletAttempt(app, true)).status).toBe(200);
    const userId = (await services.store.getUserByHandle('walletuser'))?.userId;

    // A second nonce+verify with the same wallet and NO profile fields resolves
    // the existing credential rather than creating a duplicate account.
    const nonceRes = await app.request('/v1/auth/wallet/nonce', {
      method: 'POST',
      headers: jsonHeaders(),
    });
    const attempt = extractCookie(nonceRes, '__Host-siwe') as string;
    const { nonce } = await readJson<{ nonce: string }>(nonceRes);
    const message = createSiweMessage({
      address: account.address,
      domain: CONFIG.siwe.domain,
      uri: CONFIG.siwe.uri,
      version: '1',
      chainId: 1,
      nonce,
      issuedAt: new Date(),
    });
    const signature = await account.signMessage({ message });
    const res = await app.request('/v1/auth/wallet/verify', {
      method: 'POST',
      headers: jsonHeaders(attempt),
      body: JSON.stringify({ message, signature }),
    });
    expect(res.status).toBe(200);
    // Same account — no second user created.
    expect((await services.store.getUserByHandle('walletuser'))?.userId).toBe(userId);
    expect(await services.store.listWalletAuth(userId as string)).toHaveLength(1);
  });
});

describe('cloned-authenticator detection (counter regression)', () => {
  it('rejects a regressed counter and records a cloned-authenticator alert', async () => {
    const user = await seedVerifiedUser({ email: 'clone@example.com', handle: 'cloneuser' });
    const authenticator = new SoftwareAuthenticator();
    const regOptions = await createRegistrationOptions(services.challenges, CONFIG.webauthn, {
      userId: user.userId,
      userName: 'cloneuser',
      userDisplayName: 'Clone',
      existingCredentials: [],
    });
    const reg = await verifyRegistration(services.challenges, CONFIG.webauthn, {
      userId: user.userId,
      response: authenticator.register(
        regOptions.challenge,
        CONFIG.webauthn.rpID,
        CONFIG.webauthn.origin,
      ),
    });
    if (!reg.ok) throw new Error('seed failed');
    await services.store.addWebauthn({
      credentialId: reg.credential.credentialId,
      userId: user.userId,
      publicKey: reg.credential.publicKey,
      counter: reg.credential.counter,
      deviceType: reg.credential.deviceType,
      deviceName: null,
      transports: reg.credential.transports,
      backedUp: reg.credential.backedUp,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
    });

    const app = createApp();
    // First authentication advances the stored counter to 9.
    const opt1 = await app.request('/v1/auth/webauthn/authenticate/options', {
      method: 'POST',
      headers: jsonHeaders(),
    });
    const attempt1 = extractCookie(opt1, '__Host-wa') as string;
    const o1 = await readJson<{ challenge: string }>(opt1);
    await app.request('/v1/auth/webauthn/authenticate/verify', {
      method: 'POST',
      headers: jsonHeaders(attempt1),
      body: JSON.stringify({
        response: authenticator.authenticate(
          o1.challenge,
          CONFIG.webauthn.rpID,
          CONFIG.webauthn.origin,
          9,
        ),
      }),
    });

    // A "clone" presents the SAME counter (9) — a regression.
    const opt2 = await app.request('/v1/auth/webauthn/authenticate/options', {
      method: 'POST',
      headers: jsonHeaders(),
    });
    const attempt2 = extractCookie(opt2, '__Host-wa') as string;
    const o2 = await readJson<{ challenge: string }>(opt2);
    const cloned = await app.request('/v1/auth/webauthn/authenticate/verify', {
      method: 'POST',
      headers: jsonHeaders(attempt2),
      body: JSON.stringify({
        response: authenticator.authenticate(
          o2.challenge,
          CONFIG.webauthn.rpID,
          CONFIG.webauthn.origin,
          9,
        ),
      }),
    });
    expect(cloned.status).toBe(400);
    const activity = await services.audit.securityActivityForUser(user.userId);
    expect(activity.some((e) => e.event_type === 'suspicious_login')).toBe(true);
  });
});

describe('no password-reset route exists', () => {
  it('returns 404 for a forgot/reset-password path', async () => {
    const app = createApp();
    for (const path of [
      '/v1/auth/forgot-password',
      '/v1/auth/reset-password',
      '/v1/auth/password',
    ]) {
      const res = await app.request(path, { method: 'POST', headers: jsonHeaders(), body: '{}' });
      expect(res.status).toBe(404);
    }
  });
});
