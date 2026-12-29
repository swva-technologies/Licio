// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { getIdentityServices } from '../identity/services.js';
import { createSession } from '../identity/sessions.js';
import {
  getTokenStore,
  MAX_TOKENS_PER_SESSION,
  setTokenStore,
  type TokenStore,
} from '../middleware/csrf.js';

/** Create a REAL session in the singleton (test-mode) identity store and return
 *  its `__Host-sid` cookie — the CSRF token route now mints only for a session
 *  that actually exists, so a forged cookie no longer works. */
async function sessionCookie(): Promise<string> {
  const { token } = await createSession(getIdentityServices().sessions, {
    userId: randomUUID(),
    authMethod: 'email_otp',
    deviceLabel: 'test',
    rememberMe: false,
  });
  return `__Host-sid=${token}`;
}

describe('CSRF protection', () => {
  // The swap test below installs a store that accepts ONE fixed token for any
  // session.  Leaving it installed silently disarmed the CSRF gate for every
  // later test in this file: they still passed, but a token-bearing request
  // would have been waved through by the stub rather than by the code under
  // test.  Capture the real store once and put it back after each test.
  const realTokenStore = getTokenStore();

  afterEach(async () => {
    setTokenStore(realTokenStore);
    await getTokenStore().clear();
  });

  it('allows GET requests without a CSRF token', async () => {
    const app = createApp();
    const res = await app.request('/health', { method: 'GET' });
    expect(res.status).toBe(200);
  });

  it('rejects POST without a session cookie', async () => {
    const app = createApp();
    const res = await app.request('/api/csrf-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(403);
  });

  it('rejects POST without a CSRF token', async () => {
    const app = createApp();
    const res = await app.request('/api/csrf-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: '__Host-sid=test-session-id',
      },
      body: '{}',
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('CSRF token required');
  });

  it('issues and accepts a valid CSRF token', async () => {
    const app = createApp();
    const cookie = await sessionCookie();

    const tokenRes = await app.request('/api/csrf-token', {
      method: 'GET',
      headers: { Cookie: cookie },
    });
    expect(tokenRes.status).toBe(200);
    // The minted token must never be cached by any intermediary (defense-in-depth).
    expect(tokenRes.headers.get('cache-control')).toBe('no-store');
    const { token } = (await tokenRes.json()) as { token: string };
    expect(token).toBeDefined();
    expect(token.length).toBe(64);

    const postRes = await app.request('/api/csrf-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-CSRF-Token': token,
      },
      body: '{}',
    });
    expect(postRes.status).not.toBe(403);
  });

  it('does NOT mint a token for a forged (non-existent) session', async () => {
    const app = createApp();
    const res = await app.request('/api/csrf-token', {
      method: 'GET',
      headers: { Cookie: '__Host-sid=forged-never-issued' },
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('No session');
    // Nor does it answer with one that would then sit in the store.
    expect(res.headers.get('x-csrf-token')).toBeNull();
  });

  it('rejects a token from a different session', async () => {
    const app = createApp();
    const cookieOne = await sessionCookie();
    const cookieTwo = await sessionCookie();

    const tokenRes = await app.request('/api/csrf-token', {
      method: 'GET',
      headers: { Cookie: cookieOne },
    });
    const { token } = (await tokenRes.json()) as { token: string };

    const postRes = await app.request('/api/csrf-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieTwo,
        'X-CSRF-Token': token,
      },
      body: '{}',
    });
    expect(postRes.status).toBe(403);
    const body = (await postRes.json()) as { error: string };
    expect(body.error).toMatch(/CSRF token/);
  });

  it('rejects an invalid CSRF token', async () => {
    const app = createApp();
    const cookie = await sessionCookie();

    await app.request('/api/csrf-token', {
      method: 'GET',
      headers: { Cookie: cookie },
    });

    const postRes = await app.request('/api/csrf-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-CSRF-Token': 'a'.repeat(64),
      },
      body: '{}',
    });
    expect(postRes.status).toBe(403);
    const body = (await postRes.json()) as { error: string };
    expect(body.error).toBe('CSRF token invalid');
  });

  it('exempts the CSP report endpoint from CSRF', async () => {
    const app = createApp();
    const res = await app.request('/api/security/csp-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/csp-report' },
      body: JSON.stringify({ 'csp-report': {} }),
    });
    expect(res.status).not.toBe(403);
  });

  it('exempts the health endpoint from CSRF', async () => {
    const app = createApp();
    const res = await app.request('/health', { method: 'GET' });
    expect(res.status).toBe(200);
  });

  it('consumes tokens after use (single-use)', async () => {
    const app = createApp();
    const cookie = await sessionCookie();

    const tokenRes = await app.request('/api/csrf-token', {
      method: 'GET',
      headers: { Cookie: cookie },
    });
    const { token } = (await tokenRes.json()) as { token: string };

    await app.request('/api/csrf-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-CSRF-Token': token,
      },
      body: '{}',
    });

    const replayRes = await app.request('/api/csrf-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-CSRF-Token': token,
      },
      body: '{}',
    });
    expect(replayRes.status).toBe(403);
  });

  it('rejects GET to csrf-token without a session', async () => {
    const app = createApp();
    const res = await app.request('/api/csrf-token', { method: 'GET' });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('No session');
  });

  it('rejects an expired CSRF token', async () => {
    const store = getTokenStore();
    await store.issue('session-expired', 'b'.repeat(64), Date.now() - 1000);

    const app = createApp();
    const res = await app.request('/api/csrf-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: '__Host-sid=session-expired',
        'X-CSRF-Token': 'b'.repeat(64),
      },
      body: '{}',
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('CSRF token invalid');
  });

  it('rejects a token of a different length', async () => {
    const store = getTokenStore();
    await store.issue('session-len', 'c'.repeat(64), Date.now() + 60_000);

    const app = createApp();
    const res = await app.request('/api/csrf-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: '__Host-sid=session-len',
        'X-CSRF-Token': 'short',
      },
      body: '{}',
    });
    expect(res.status).toBe(403);
  });

  it('rejects a multi-byte token (equal STRING length, differing BYTE length) with 403, not a 500', async () => {
    const store = getTokenStore();
    await store.issue('session-highbyte', 'c'.repeat(64), Date.now() + 60_000);

    const app = createApp();
    const res = await app.request('/api/csrf-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: '__Host-sid=session-highbyte',
        'X-CSRF-Token': `${'c'.repeat(63)}ÿ`,
      },
      body: '{}',
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('CSRF token invalid');
  });

  it('supports setTokenStore to swap store implementation', async () => {
    const customStore: TokenStore = {
      async issue() {},
      async consume() {
        return true;
      },
      async clear() {},
    };
    setTokenStore(customStore);
    // The `afterEach` above puts the real store back — asserted at the end of
    // this test so a future edit to the teardown cannot silently disarm the
    // rest of the file again.
    expect(getTokenStore()).toBe(customStore);

    const app = createApp();
    const res = await app.request('/api/csrf-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: '__Host-sid=custom-session',
        'X-CSRF-Token': 'x'.repeat(64),
      },
      body: '{}',
    });
    expect(res.status).not.toBe(403);
  });

  it('handles PATCH and DELETE as state-changing methods', async () => {
    const app = createApp();

    const patchRes = await app.request('/api/csrf-token', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: '__Host-sid=test-methods',
      },
      body: '{}',
    });
    expect(patchRes.status).toBe(403);

    const deleteRes = await app.request('/api/csrf-token', {
      method: 'DELETE',
      headers: {
        Cookie: '__Host-sid=test-methods',
      },
    });
    expect(deleteRes.status).toBe(403);
  });
});

describe('CSRF tokens across writes and tabs', () => {
  const PATH = '/api/csrf-token';

  afterEach(async () => {
    await getTokenStore().clear();
  });

  async function fetchToken(app: ReturnType<typeof createApp>, cookie: string): Promise<string> {
    const res = await app.request(PATH, { headers: { Cookie: cookie } });
    return ((await res.json()) as { token: string }).token;
  }
  function write(app: ReturnType<typeof createApp>, cookie: string, token: string) {
    return app.request(PATH, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': token },
    });
  }

  it('answers each write with the token for the next one', async () => {
    const app = createApp();
    const cookie = await sessionCookie();
    let token = await fetchToken(app, cookie);
    const seen = new Set([token]);
    for (let i = 0; i < 3; i += 1) {
      const res = await write(app, cookie, token);
      expect(res.status).not.toBe(403);
      token = res.headers.get('x-csrf-token') ?? '';
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      seen.add(token);
    }
    expect(seen.size).toBe(4);
  });

  it('accepts the tokens of two tabs, in either order', async () => {
    const app = createApp();
    const cookie = await sessionCookie();
    const first = await fetchToken(app, cookie);
    const second = await fetchToken(app, cookie);
    expect((await write(app, cookie, second)).status).not.toBe(403);
    expect((await write(app, cookie, first)).status).not.toBe(403);
  });

  it('says when the token was the reason, and gives no other in return', async () => {
    const app = createApp();
    const cookie = await sessionCookie();
    const res = await write(app, cookie, 'a'.repeat(64));
    expect(res.status).toBe(403);
    expect(res.headers.get('x-csrf-refused')).toBe('1');
    expect(res.headers.get('x-csrf-token')).toBeNull();
  });

  it('keeps a bounded number of unused tokens, and drops the oldest', async () => {
    const app = createApp();
    const cookie = await sessionCookie();
    const tokens: string[] = [];
    for (let i = 0; i <= MAX_TOKENS_PER_SESSION; i += 1) tokens.push(await fetchToken(app, cookie));
    expect((await write(app, cookie, tokens[0] ?? '')).status).toBe(403);
    expect((await write(app, cookie, tokens[1] ?? '')).status).not.toBe(403);
  });

  it('does not fail a finished write when the next token cannot be stored', async () => {
    const real = getTokenStore();
    setTokenStore({
      issue: () => Promise.reject(new Error('redis is away')),
      consume: async () => true,
      clear: async () => undefined,
    });
    try {
      const res = await write(createApp(), await sessionCookie(), 'x');
      expect(res.status).toBe(404); // the router's answer to a POST here
      expect(res.headers.get('x-csrf-token')).toBeNull();
    } finally {
      setTokenStore(real);
    }
  });
});

// The WS-D identity/privacy endpoints are exempt from the double-submit token
// (they rely on SameSite=Strict + the opaque session). SameSite=Strict still
// sends the session cookie on SAME-SITE requests, so a malicious sibling
// subdomain could otherwise form-POST to a token-exempt endpoint with the
// victim's cookie attached. The Origin/Referer allowlist closes that gap: it
// runs for EVERY state-changing request, including the token-exempt ones, and
// rejects any present-but-non-canonical Origin/Referer. These tests lock that
// defense in (regression guard for PR #26's same-site CSRF review).
describe('same-site CSRF: Origin/Referer allowlist on token-exempt WS-D endpoints', () => {
  const ORIGIN_REJECTION = { error: 'Forbidden' };
  let priorCorsOrigin: string | undefined;

  beforeEach(() => {
    priorCorsOrigin = process.env['CORS_ORIGIN'];
    process.env['CORS_ORIGIN'] = 'https://licio.app';
  });

  afterEach(async () => {
    if (priorCorsOrigin === undefined) delete process.env['CORS_ORIGIN'];
    else process.env['CORS_ORIGIN'] = priorCorsOrigin;
    await getTokenStore().clear();
  });

  it('rejects a token-exempt POST carrying a sibling-subdomain Origin', async () => {
    const app = createApp();
    const res = await app.request('/v1/auth/email/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.licio.app' },
      body: JSON.stringify({ email: 'a@example.com' }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(ORIGIN_REJECTION);
  });

  it('rejects an authenticated WS-D action (export creation) from a sibling subdomain BEFORE auth', async () => {
    // The reviewer's example: a no-body authenticated POST. The Origin gate
    // runs ahead of the route's auth middleware, so the request is refused at
    // the CSRF layer (403 Forbidden), never reaching the handler.
    const app = createApp();
    const res = await app.request('/v1/privacy/export', {
      method: 'POST',
      headers: { Origin: 'https://evil.licio.app', Cookie: '__Host-sid=stolen-cookie' },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(ORIGIN_REJECTION);
  });

  it('rejects a sibling-subdomain Referer when the Origin header is absent', async () => {
    const app = createApp();
    const res = await app.request('/v1/auth/email/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Referer: 'https://evil.licio.app/page' },
      body: JSON.stringify({ email: 'a@example.com' }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(ORIGIN_REJECTION);
  });

  it('rejects a malformed Referer on a state-changing request (fail closed)', async () => {
    const app = createApp();
    const res = await app.request('/v1/auth/email/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Referer: 'not-a-valid-url' },
      body: JSON.stringify({ email: 'a@example.com' }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(ORIGIN_REJECTION);
  });

  it('lets the canonical Origin through the gate to the handler', async () => {
    const app = createApp();
    const res = await app.request('/v1/auth/email/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://licio.app' },
      body: JSON.stringify({ email: 'a@example.com' }),
    });
    // Passed the Origin gate — the response is the handler's, NOT the gate's 403.
    expect(res.status).not.toBe(403);
    expect(await res.json()).not.toEqual(ORIGIN_REJECTION);
  });

  it('lets a canonical Origin reach auth on an authenticated endpoint (401, not an origin 403)', async () => {
    const app = createApp();
    const res = await app.request('/v1/privacy/export', {
      method: 'POST',
      headers: { Origin: 'https://licio.app' },
    });
    // The Origin gate passed; auth then rejects the unauthenticated request.
    expect(res.status).toBe(401);
    expect(await res.json()).not.toEqual(ORIGIN_REJECTION);
  });

  it('allows a header-less token-exempt request (non-browser client is not a CSRF vector)', async () => {
    // A browser ALWAYS sends Origin on a cross-origin POST, so the only way to
    // reach here with neither header is a non-browser client, which cannot be a
    // CSRF vector (it would already need the cookie). Allowing it avoids
    // breaking server-to-server callers without opening a CSRF hole.
    const app = createApp();
    const res = await app.request('/v1/auth/email/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@example.com' }),
    });
    expect(res.status).not.toBe(403);
    expect(await res.json()).not.toEqual(ORIGIN_REJECTION);
  });
});
