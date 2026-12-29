// SPDX-License-Identifier: AGPL-3.0-or-later

import { createHash, randomBytes } from 'node:crypto';
import {
  CSRF_REFUSED_HEADER,
  CSRF_TOKEN_HEADER,
  CSRF_TOKEN_TTL_MS,
  STATE_CHANGING_METHODS,
} from '@licio/shared';
import type { Context, MiddlewareHandler } from 'hono';
import { getIdentityServices, type IdentityServices } from '../identity/services.js';
import { readSessionToken, validateSession } from '../identity/sessions.js';
import { createLogger } from '../lib/logger.js';
import { getAllowedOrigins } from './cors.js';

const logger = createLogger(process.env['LOG_LEVEL'] ?? 'info');

const TOKEN_BYTE_LENGTH = 32;
const CLEANUP_INTERVAL_MS = 300_000;

/**
 * How many unused tokens one session may hold.  Each open tab keeps the next one it
 * will use, so this is roughly a number of tabs.  Past it the oldest is dropped, and
 * the tab that held it asks for another when its write is refused.
 */
export const MAX_TOKENS_PER_SESSION = 16;

/**
 * The unused tokens of each session.  A session holds SEVERAL, because two tabs share
 * one: with a single slot, a token fetched by one tab overwrote the other's, whose
 * write was then refused.
 */
export interface TokenStore {
  /** Remember `token` for this session until `expiresAt` (epoch ms). */
  issue(sessionId: string, token: string, expiresAt: number): Promise<void>;
  /**
   * Whether `token` is an unexpired one of this session's, removing it.  Reading and
   * removing are ONE step, so of any number of concurrent replays only one passes.
   */
  consume(sessionId: string, token: string): Promise<boolean>;
  clear(): Promise<void>;
}

/** What is stored for a token.  Looking a token up by its hash takes no time that
 *  depends on how much of a guess was right, and a store dump holds none to use. */
function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

class MemoryTokenStore implements TokenStore {
  /** Session id → token hash → expiry, oldest first. */
  private readonly map = new Map<string, Map<string, number>>();
  private cleanupTimer: ReturnType<typeof setInterval> | undefined;

  async issue(sessionId: string, token: string, expiresAt: number): Promise<void> {
    const tokens = this.map.get(sessionId) ?? new Map<string, number>();
    this.map.set(sessionId, tokens);
    tokens.set(digest(token), expiresAt);
    for (const oldest of tokens.keys()) {
      if (tokens.size <= MAX_TOKENS_PER_SESSION) break;
      tokens.delete(oldest);
    }
    // Armed by the first write, and again by the first one after `clear()`.
    if (!this.cleanupTimer) {
      this.cleanupTimer = setInterval(() => this.cleanup(), CLEANUP_INTERVAL_MS);
      this.cleanupTimer.unref?.();
    }
  }

  /** Atomic in the single-threaded event loop: no await sits between the read
   *  and the delete, so two concurrent consumers can never both observe it. */
  async consume(sessionId: string, token: string): Promise<boolean> {
    const tokens = this.map.get(sessionId);
    const key = digest(token);
    const expiresAt = tokens?.get(key);
    tokens?.delete(key);
    if (tokens?.size === 0) this.map.delete(sessionId);
    return expiresAt !== undefined && Date.now() <= expiresAt;
  }

  async clear(): Promise<void> {
    this.map.clear();
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = undefined;
    }
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [sessionId, tokens] of this.map) {
      for (const [key, expiresAt] of tokens) {
        if (now > expiresAt) tokens.delete(key);
      }
      if (tokens.size === 0) this.map.delete(sessionId);
    }
  }
}

/**
 * The PRODUCTION token store: tokens live in Redis, so a token minted on one instance
 * verifies on every other and survives a process restart.  Wired at boot
 * (`setTokenStore`) alongside the other Redis-backed identity stores — the in-memory
 * default is the dev/test posture only.
 *
 * Each session is one sorted set of token hashes scored by expiry.
 */
export class RedisTokenStore implements TokenStore {
  private readonly redis: import('ioredis').default;
  private readonly prefix: string;

  constructor(redis: import('ioredis').default, prefix = 'csrf-tokens:') {
    this.redis = redis;
    this.prefix = prefix;
  }

  /** The Redis key is a SHA-256 of the session id, never the raw value: the
   *  cookie value is a BEARER session token, and raw keys would expose it to
   *  keyspace scans, monitoring, and backups (the session store itself only
   *  ever persists token hashes).  High-entropy input ⇒ a plain hash suffices. */
  #key(sessionId: string): string {
    return `${this.prefix}${digest(sessionId)}`;
  }

  async issue(sessionId: string, token: string, expiresAt: number): Promise<void> {
    const key = this.#key(sessionId);
    await this.#run(
      this.redis
        .multi()
        .zadd(key, expiresAt, digest(token))
        .zremrangebyrank(key, 0, -(MAX_TOKENS_PER_SESSION + 1))
        .pexpireat(key, expiresAt),
    );
  }

  /** `ZREM` answers 1 to exactly one of any number of concurrent callers, and the
   *  expired are swept in the same transaction, before it. */
  async consume(sessionId: string, token: string): Promise<boolean> {
    const key = this.#key(sessionId);
    const replies = await this.#run(
      this.redis.multi().zremrangebyscore(key, '-inf', `(${Date.now()}`).zrem(key, digest(token)),
    );
    return replies[1] === 1;
  }

  async clear(): Promise<void> {
    const keys = await this.redis.keys(`${this.prefix}*`);
    if (keys.length > 0) {
      await this.redis.del(...keys);
    }
  }

  /** Run a transaction, throwing what any command in it failed with. */
  async #run(transaction: import('ioredis').ChainableCommander): Promise<unknown[]> {
    const replies = await transaction.exec();
    if (replies === null) throw new Error('CSRF token transaction aborted');
    return replies.map(([error, reply]) => {
      if (error) throw error;
      return reply;
    });
  }
}

let _tokenStore: TokenStore | undefined;

export function getTokenStore(): TokenStore {
  if (!_tokenStore) {
    _tokenStore = new MemoryTokenStore();
  }
  return _tokenStore;
}

export function setTokenStore(store: TokenStore): void {
  _tokenStore = store;
}

/** Mint a token for a session the caller has checked. */
async function issueToken(sessionId: string): Promise<string> {
  const token = randomBytes(TOKEN_BYTE_LENGTH).toString('hex');
  await getTokenStore().issue(sessionId, token, Date.now() + CSRF_TOKEN_TTL_MS);
  return token;
}

// Fully CSRF-exempt paths (no token, no Origin check). Two rationales:
//   • Telemetry/RUM + CSP-report are non-state-changing analytics delivered by
//     `sendBeacon` (which cannot set a CSRF header) and are cross-origin by
//     design.
//   • `/v1/takedowns` is PUBLIC copyright/legal intake (WS-F.1.4f): a rights
//     holder need not hold an account, so the request carries NO session
//     cookie — there is no victim session for CSRF to ride, and the Origin
//     check would wrongly block a legitimate embedded intake form on a rights
//     holder's own site. Abuse is bounded by the endpoint's own global rate
//     limit (30/min) and mandatory steward review before any action.
const EXEMPT_PATHS = new Set([
  '/health',
  '/api/security/csp-report',
  '/v1/telemetry',
  '/v1/takedowns',
  // The LCAP sync surface (WS-R.12.4) is device-certificate-authenticated CONTENT:
  // records carry their own COSE proofs (validate() is the real authentication), and
  // a native sync client holds NO session cookie — so there is no session for CSRF to
  // ride. `/packs` + `/exchange` import content (every record self-authenticating);
  // `/pulse` is a non-state-changing frontier exchange that returns only public tree
  // sizes + the revocation epoch. Abuse is bounded by each endpoint's own rate limit +
  // the §27 resource caps + the §27.2 malicious-graph guard before any expansion.
  '/api/lcap/v2/packs',
  '/api/lcap/v2/pulse',
  '/api/lcap/v2/exchange',
  // WS-R.15.6a — the server-blind WebRTC SIGNALING rendezvous: both POSTs route only an
  // OPAQUE sealed blob to/from an opaque peer key (the server never decodes it, holds no keys,
  // and runs no ACL — knowledge of the peer key IS the capability), and the syncRoomOverP2p
  // browser flow holds no session cookie for these, so there is no session for CSRF to ride.
  // Like the Private P2P rendezvous below, abuse is bounded by each endpoint's own rate limit.
  // (Without this, the browser's tokenless fetch 403s and WebRTC setup always falls back to
  // HTTPS — the cap/peer path is never exercised.)
  '/api/lcap/v2/p2p/signal',
  '/api/lcap/v2/p2p/signal/poll',
  // The §29.8 server export is gated by a device-signed, freshness-windowed `export_request`
  // (the requester must hold a non-revoked `may_export_bundle` capability for the room); the
  // signature IS the authentication, and a native peer holds no session cookie — so, like
  // `/packs`, there is no session for CSRF to ride. Abuse is bounded by its own rate limit +
  // the export gate. (The web-UI `/bundles/import` alias stays NON-exempt — it is a
  // session-bearing browser flow that keeps the double-submit token.)
  '/api/lcap/v2/bundles/export',
  // WS-S.6.6 — the server-blind Private P2P rendezvous endpoints carry only OPAQUE
  // blind ids + ciphertext + a short TTL (§15.3): the server holds no keys and
  // performs no ACL (knowledge of the rendezvous_key IS the capability), and a P2P
  // client holds no session cookie — so there is no session for CSRF to ride.
  // Abuse is bounded by each endpoint's own global rate limit + the server-side TTL
  // clamp + the bounded body/field sizes (§21.5/§27.2).
  '/v1/private-rendezvous/announce',
  '/v1/private-rendezvous/poll',
  '/v1/private-rendezvous/signal',
  '/v1/private-rendezvous/signal/poll',
]);
// WS-D identity/privacy endpoints rely on `SameSite=Strict` + the opaque session
// model (and a per-flow `login_attempt_id` binding) as the CSRF defense, so they do
// not use the WS-C double-submit token (WS-D.1.3b). Pre-auth flows (login/register)
// have no session to scope a token against in any case.
const EXEMPT_PREFIXES = ['/v1/auth/', '/v1/privacy/'];
const STATE_CHANGING: ReadonlySet<string> = new Set(STATE_CHANGING_METHODS);

function isTokenExemptPrefix(path: string): boolean {
  return EXEMPT_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/**
 * Defense-in-depth against SAME-SITE CSRF (a malicious sibling subdomain).
 * `SameSite=Strict` still sends the session cookie on same-site requests, so for
 * every credentialed state-changing request we additionally require that a
 * present `Origin` (or, failing that, `Referer`) is the canonical app origin.
 * Browsers always send `Origin` on cross-origin POST/PATCH/DELETE, so a
 * cross-subdomain form POST is rejected; a header-less non-browser client is not
 * a CSRF vector and is allowed.  Returns true when the request must be REJECTED.
 */
function originMismatch(c: { req: { header: (k: string) => string | undefined } }): boolean {
  const allowed = getAllowedOrigins();
  const origin = c.req.header('origin');
  if (origin !== undefined) return !allowed.has(origin);
  const referer = c.req.header('referer');
  if (referer !== undefined) {
    try {
      return !allowed.has(new URL(referer).origin);
    } catch {
      return true; // a malformed Referer on a state-changing request → reject
    }
  }
  return false; // neither header present → not a browser-driven CSRF vector
}

export function csrfTokenRoute(
  resolveIdentity: () => IdentityServices = getIdentityServices,
): MiddlewareHandler {
  return async (c) => {
    const sessionId = readSessionToken(c.req.header('cookie'));
    if (!sessionId) {
      return c.json({ error: 'No session' }, 401);
    }

    // Mint a token ONLY for a session that actually exists.  Without this a
    // forged/expired cookie mints a fresh TTL-bounded store entry per request, so
    // an attacker cycling ids could grow the token store unbounded (the entries
    // are worthless to them — they can't ride a real session — but the store
    // still grows).  A validation-store outage degrades to 503, never an open
    // mint (fail closed).
    let valid: boolean;
    try {
      valid = (await validateSession(resolveIdentity().sessions, sessionId)) !== null;
    } catch {
      return c.json({ error: 'Session validation unavailable' }, 503);
    }
    if (!valid) {
      return c.json({ error: 'No session' }, 401);
    }

    const token = await issueToken(sessionId);
    c.header('Cache-Control', 'no-store');
    return c.json({ token });
  };
}

/** Refuse a write over its token, before any handler has seen it.  The header says
 *  that much, so the client may send the same write again with a fresh token. */
function refuseToken(c: Context, reason: string, error: string): Response {
  logger.warn({ auditAction: 'csrf_failure', reason, path: c.req.path });
  c.header(CSRF_REFUSED_HEADER, '1');
  return c.json({ error }, 403);
}

export function csrfMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    if (!STATE_CHANGING.has(c.req.method)) {
      await next();
      return;
    }

    // sendBeacon/report ingest is cross-origin BY DESIGN and header-less (it
    // cannot set a CSRF header); it carries no credentials and keeps its own
    // per-endpoint budget, so it is fully exempt — including from the Origin check.
    if (EXEMPT_PATHS.has(c.req.path)) {
      await next();
      return;
    }

    // Origin/Referer allowlist applies to EVERY remaining state-changing request,
    // including the SameSite-only WS-D identity/privacy endpoints (closes the
    // same-site sibling-subdomain CSRF gap).
    if (originMismatch(c)) {
      logger.warn({ auditAction: 'csrf_failure', reason: 'origin_mismatch', path: c.req.path });
      return c.json({ error: 'Forbidden' }, 403);
    }

    // WS-D identity/privacy endpoints rely on SameSite=Strict + the Origin check
    // above + a per-flow `login_attempt_id` binding instead of the WS-C
    // double-submit token (no session exists yet for the pre-auth flows).
    if (isTokenExemptPrefix(c.req.path)) {
      await next();
      return;
    }

    const sessionId = readSessionToken(c.req.header('cookie'));
    if (!sessionId) return refuseToken(c, 'no_session', 'Forbidden');

    const clientToken = c.req.header(CSRF_TOKEN_HEADER);
    if (!clientToken) return refuseToken(c, 'missing_token', 'CSRF token required');

    if (!(await getTokenStore().consume(sessionId, clientToken))) {
      return refuseToken(c, 'invalid_token', 'CSRF token invalid');
    }

    await next();

    // The next write's token rides on this answer, so a run of writes costs one round
    // trip each.  One token was used up for this one, so the session holds no more
    // than before.  A 401 says the session is gone; anything else may carry one, and
    // failing to mint it must not fail a write that is already done.
    if (c.res.status === 401) return;
    try {
      c.header(CSRF_TOKEN_HEADER, await issueToken(sessionId));
    } catch (error) {
      logger.warn({ err: error }, 'no next CSRF token was issued');
    }
  };
}
