// SPDX-License-Identifier: AGPL-3.0-or-later
import type { UserContext } from '@licio/shared';
import { feedResponseSchema } from '@licio/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../stores/auth.js';
import {
  ApiClientError,
  changeRoomVisibility,
  changeStoryVisibility,
  createContribution,
  createLens,
  DuplicateStoryError,
  fetchFeed,
  fetchRoomLenses,
  joinRoom,
  parseResponse,
  prepareWrite,
  RoomVisibilityBlockedError,
  resetApiClientState,
  setRoomLens,
} from './api.js';

const realFetch = globalThis.fetch;

type FetchHandler = (url: string, init: RequestInit | undefined) => Promise<Response>;
function mockFetch(handler: FetchHandler): void {
  globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  ) as unknown as typeof fetch;
}

const ACTIVE_USER: UserContext = {
  id: '11111111-1111-4111-8111-111111111111',
  handle: 'ada',
  display_name: 'Ada',
  account_state: 'active',
  locale: 'en',
  roles: [],
  steward_roles: [],
};

const VALID_CONTRIBUTION = {
  contribution: {
    contribution_id: '22222222-2222-4222-8222-222222222222',
    thread_id: '33333333-3333-4333-8333-333333333333',
    type: 'comment',
    body: 'A source.',
    citations: [{ url: 'https://example.org/source' }],
    metadata: {},
    target_claim_id: null,
    parent_contribution_id: null,
    author_handle: 'mara',
    author_display_name: 'Mara',
    is_author: true,
    depth: 0,
    child_count: 0,
    moderation_state: 'published',
    edited: false,
    created_at: '2026-06-09T13:00:00.000Z',
    updated_at: '2026-06-09T13:00:00.000Z',
  },
  deduplicated: false,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  resetApiClientState();
  useAuthStore.getState().logout();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('parseResponse', () => {
  it('returns parsed data for a valid response', async () => {
    const res = jsonResponse({ items: [], nextCursor: null });
    await expect(parseResponse(res, feedResponseSchema)).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('throws a normalized ApiClientError on a non-ok response', async () => {
    const res = jsonResponse({ error: { code: 'locked', message: 'Thread is locked' } }, 409);
    await expect(parseResponse(res, feedResponseSchema)).rejects.toMatchObject({
      code: 'locked',
      message: 'Thread is locked',
      status: 409,
    });
  });

  it('rejects a malformed but ok body as invalid_response', async () => {
    const res = jsonResponse({ unexpected: true });
    await expect(parseResponse(res, feedResponseSchema)).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('falls back to a status-derived error when the error body is not JSON', async () => {
    const res = new Response('gateway down', { status: 502 });
    await expect(parseResponse(res, feedResponseSchema)).rejects.toMatchObject({
      code: 'http_502',
      status: 502,
    });
  });
});

describe('request interceptor', () => {
  it('sends credentials with every request', async () => {
    const calls: RequestInit[] = [];
    mockFetch(async (_url, init) => {
      if (init) calls.push(init);
      return jsonResponse({ items: [], nextCursor: null });
    });
    await fetchFeed('new');
    expect(calls[0]?.credentials).toBe('include');
  });

  it('attaches a single-use CSRF token to mutations', async () => {
    const urls: string[] = [];
    mockFetch(async (url) => {
      urls.push(url);
      if (url.includes('/api/csrf-token')) return jsonResponse({ token: 'tok-123' });
      return jsonResponse(VALID_CONTRIBUTION, 201);
    });
    await createContribution({
      thread_id: '33333333-3333-4333-8333-333333333333',
      type: 'comment',
      body: 'A source.',
      citations: [{ url: 'https://example.org/source' }],
      client_draft_id: 'draft-1',
    });
    const postCall = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.find((c) =>
      String(c[0]).includes('/v1/contributions'),
    );
    const headers = new Headers((postCall?.[1] as RequestInit | undefined)?.headers);
    expect(urls.some((u) => u.includes('/api/csrf-token'))).toBe(true);
    expect(headers.get('x-csrf-token')).toBe('tok-123');
  });

  it('fetches a fresh token for each sequential mutation (no stale cache reuse)', async () => {
    let seq = 0;
    const tokenGets: number[] = [];
    mockFetch(async (url) => {
      if (url.includes('/api/csrf-token')) {
        seq += 1;
        tokenGets.push(seq);
        return jsonResponse({ token: `t-${seq}` });
      }
      return jsonResponse(VALID_CONTRIBUTION, 201);
    });
    const body = {
      thread_id: '33333333-3333-4333-8333-333333333333',
      type: 'comment' as const,
      body: 'x',
      citations: [{ url: 'https://example.org/source' }],
      client_draft_id: 'd',
    };
    await createContribution(body);
    await createContribution(body);
    expect(tokenGets).toHaveLength(2); // one fresh token per mutation
  });

  it('serializes concurrent mutations so each carries a DISTINCT single-use token', async () => {
    let seq = 0;
    const postTokens: (string | null)[] = [];
    mockFetch(async (url, init) => {
      if (url.includes('/api/csrf-token')) {
        seq += 1;
        return jsonResponse({ token: `tok-${seq}` });
      }
      postTokens.push(new Headers(init?.headers).get('x-csrf-token'));
      return jsonResponse(VALID_CONTRIBUTION, 201);
    });
    const body = {
      thread_id: '33333333-3333-4333-8333-333333333333',
      type: 'comment' as const,
      body: 'x',
      citations: [{ url: 'https://example.org/source' }],
      client_draft_id: 'd',
    };
    await Promise.all([createContribution(body), createContribution(body)]);
    expect(postTokens).toHaveLength(2);
    // No shared/clobbered nonce across concurrent mutations (the race this fixes).
    expect(new Set(postTokens).size).toBe(2);
  });

  describe('the token each answer brings', () => {
    const write = () =>
      createContribution({
        thread_id: '33333333-3333-4333-8333-333333333333',
        type: 'comment',
        body: 'x',
        client_draft_id: 'd',
      });
    /** A server that hands out `issued-N`, and puts `next-N` on each accepted write. */
    function server(refuse: (token: string | null) => boolean = () => false): string[] {
      const log: string[] = [];
      let count = 0;
      mockFetch(async (url, init) => {
        count += 1;
        if (url.includes('/api/csrf-token')) {
          log.push('GET token');
          return jsonResponse({ token: `issued-${count}` });
        }
        const token = new Headers(init?.headers).get('x-csrf-token');
        log.push(`POST ${token}`);
        const response = refuse(token)
          ? jsonResponse({ error: 'CSRF token invalid' }, 403)
          : jsonResponse(VALID_CONTRIBUTION, 201);
        if (refuse(token)) response.headers.set('x-csrf-refused', '1');
        else response.headers.set('x-csrf-token', `next-${count}`);
        return response;
      });
      return log;
    }

    it('is used for the next write, which then takes one round trip', async () => {
      const log = server();
      await Promise.all([write(), write(), write()]);
      expect(log).toEqual(['GET token', 'POST issued-1', 'POST next-2', 'POST next-3']);
    });

    it('is fetched ahead by prepareWrite, once', async () => {
      const log = server();
      await prepareWrite();
      await prepareWrite();
      await write();
      expect(log).toEqual(['GET token', 'POST issued-1']);
    });

    it('is replaced once when the server refuses it', async () => {
      const log = server((token) => token === 'next-2');
      await write();
      await expect(write()).resolves.toBeDefined();
      expect(log).toEqual([
        'GET token',
        'POST issued-1',
        'POST next-2',
        'GET token',
        'POST issued-4',
      ]);
    });

    it('does not repeat a write refused with a fresh token', async () => {
      const log = server(() => true);
      await expect(write()).rejects.toMatchObject({ status: 403 });
      expect(log).toEqual(['GET token', 'POST issued-1']);
    });

    it('is not used once it is about to expire', async () => {
      const log = server();
      await write();
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 59.5 * 60_000);
      await write();
      expect(log).toEqual(['GET token', 'POST issued-1', 'GET token', 'POST issued-3']);
    });

    it('is not taken as permission to repeat a write that a handler refused', async () => {
      const posts: string[] = [];
      mockFetch(async (url) => {
        if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
        posts.push(url);
        return jsonResponse({ error: { code: 'forbidden', message: 'no' } }, 403);
      });
      await prepareWrite();
      await expect(write()).rejects.toMatchObject({ code: 'forbidden' });
      expect(posts).toHaveLength(1);
    });
  });

  it('does not fetch a CSRF token for GET requests', async () => {
    const urls: string[] = [];
    mockFetch(async (url) => {
      urls.push(url);
      return jsonResponse({ items: [], nextCursor: null });
    });
    await fetchFeed();
    expect(urls.some((u) => u.includes('/api/csrf-token'))).toBe(false);
  });

  it('transitions auth to session-expired on a 401 from the API', async () => {
    useAuthStore.getState().setAuthenticated(ACTIVE_USER);
    mockFetch(async () => jsonResponse({ error: { code: 'unauthorized', message: 'no' } }, 401));
    await expect(fetchFeed()).rejects.toBeInstanceOf(ApiClientError);
    expect(useAuthStore.getState().status).toBe('session-expired');
  });

  // A write without a session is refused as a 403 for its missing CSRF token, so
  // the token fetch is where an ended session shows.
  it.each([
    ['a member whose session ended', ACTIVE_USER, 'session-expired'],
    ['a reader who never signed in', null, 'unauthenticated'],
  ] as const)('reads the 401 of the CSRF token fetch for %s', async (_who, user, expected) => {
    useAuthStore.setState({ status: user === null ? 'unauthenticated' : 'authenticated', user });
    mockFetch(async (url) =>
      url.includes('/api/csrf-token')
        ? jsonResponse({ error: 'No session' }, 401)
        : jsonResponse({ error: 'Forbidden' }, 403),
    );
    await expect(
      createContribution({
        thread_id: '33333333-3333-4333-8333-333333333333',
        type: 'comment',
        body: 'A source.',
        client_draft_id: 'draft-1',
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(useAuthStore.getState().status).toBe(expected);
  });

  it('does NOT expire the session on a 401 step-up challenge (WS-D.1.3e)', async () => {
    useAuthStore.getState().setAuthenticated(ACTIVE_USER);
    mockFetch(async () =>
      jsonResponse({ status: 'step_up_required', methods: ['webauthn', 'email_otp'] }, 401),
    );
    await expect(fetchFeed()).rejects.toBeInstanceOf(ApiClientError);
    expect(useAuthStore.getState().status).toBe('authenticated');
  });
});

describe('room lens client (WS-G.2.2)', () => {
  const ROOM_ID = '11111111-1111-4111-8111-111111111111';
  const LENS = {
    lens_id: '22222222-2222-4222-8222-222222222222',
    room_id: ROOM_ID,
    name: 'Skeptical',
    lens_type: 'skeptical' as const,
    description: null,
    created_at: '2026-06-09T13:00:00.000Z',
  };

  it('fetchRoomLenses returns the validated lens list', async () => {
    mockFetch(async (url) => {
      expect(url).toContain(`/v1/rooms/${ROOM_ID}/lenses`);
      return jsonResponse({ items: [LENS] });
    });
    const result = await fetchRoomLenses(ROOM_ID);
    expect(result).toHaveLength(1);
    expect(result[0]?.name).toBe('Skeptical');
  });

  it('createLens posts the request and returns the created lens', async () => {
    let posted: unknown;
    mockFetch(async (url, init) => {
      if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
      expect(url).toContain(`/v1/rooms/${ROOM_ID}/lenses`);
      posted = JSON.parse(String(init?.body));
      return jsonResponse(LENS, 201);
    });
    const created = await createLens(ROOM_ID, { name: 'Skeptical', lens_type: 'skeptical' });
    expect(created.lens_id).toBe(LENS.lens_id);
    expect(posted).toMatchObject({ name: 'Skeptical', lens_type: 'skeptical' });
  });

  const ROOM_SUMMARY = {
    room_id: ROOM_ID,
    name: 'Hydrology',
    slug: 'hydrology',
    room_type: 'global_topic' as const,
    visibility: 'public' as const,
    join_model: 'open' as const,
    posting_policy: 'all_members' as const,
    description: null,
    thread_count: 0,
    member_count: 1,
    latest_activity_at: null,
    governance_mode: 'ordinary' as const,
    joined: true,
    can_post: true,
    created_at: '2026-06-09T13:00:00.000Z',
  };

  it('joinRoom posts the chosen lens (null = Undecided by default)', async () => {
    const posted: unknown[] = [];
    mockFetch(async (url, init) => {
      if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
      expect(url).toContain(`/v1/rooms/${ROOM_ID}/join`);
      posted.push(JSON.parse(String(init?.body)));
      return jsonResponse({ status: 'active', room: ROOM_SUMMARY });
    });
    const joined = await joinRoom(ROOM_ID, LENS.lens_id);
    expect(joined.status).toBe('active');
    expect(posted[0]).toEqual({ lens_id: LENS.lens_id });
    // The default (no arg) joins as Undecided (null).
    await joinRoom(ROOM_ID);
    expect(posted[1]).toEqual({ lens_id: null });
  });

  it('setRoomLens puts the chosen lens and returns the echoed selection', async () => {
    let posted: unknown;
    mockFetch(async (url, init) => {
      if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
      expect(url).toContain(`/v1/rooms/${ROOM_ID}/lens`);
      expect(init?.method).toBe('PUT');
      posted = JSON.parse(String(init?.body));
      return jsonResponse({ lens_id: LENS.lens_id });
    });
    const result = await setRoomLens(ROOM_ID, LENS.lens_id);
    expect(result.lens_id).toBe(LENS.lens_id);
    expect(posted).toEqual({ lens_id: LENS.lens_id });
  });
});

describe('changeRoomVisibility 409 shapes (WS-Q.3.4)', () => {
  const ROOM = '66666666-6666-4666-8666-666666666666';
  const BLOCKED = '77777777-7777-4777-8777-777777777777';

  it('keeps the BLOCKER ids so the steward can resolve each duplicate', async () => {
    mockFetch(async (url) => {
      if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
      return jsonResponse(
        {
          error: { code: 'duplicate_story', message: '1 public story shares a link' },
          blocked_story_ids: [BLOCKED],
        },
        409,
      );
    });
    const error = await changeRoomVisibility(ROOM, 'private').catch((err: unknown) => err);
    expect(error).toBeInstanceOf(RoomVisibilityBlockedError);
    expect((error as RoomVisibilityBlockedError).blockedStoryIds).toEqual([BLOCKED]);
  });

  it('keeps the RETRY GUIDANCE of the second 409 shape, which carries no blockers', async () => {
    // `visibility_race`: a story turned public mid-cascade, so the trigger refused
    // the flip and the remedy is a plain retry.  Reading the body for the blocker
    // shape CONSUMES it, so letting this fall through to `parseResponse` handed
    // `normalizeError` an unreadable response and collapsed the whole thing to a
    // generic `http_409` / "Conflict" — discarding the exact sentence that tells
    // the steward what to do, one layer above the UI that shows it.
    mockFetch(async (url) => {
      if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
      return jsonResponse(
        {
          error: {
            code: 'visibility_race',
            message: 'A story in this room became public while it was being converted.',
          },
        },
        409,
      );
    });
    const error = await changeRoomVisibility(ROOM, 'private').catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).not.toBeInstanceOf(RoomVisibilityBlockedError);
    expect((error as ApiClientError).code).toBe('visibility_race');
    expect((error as ApiClientError).message).toContain('became public while it was being');
    expect((error as ApiClientError).status).toBe(409);
  });
});

describe('changeStoryVisibility duplicate collision (WS-Q.2.4)', () => {
  const STORY_ID = '44444444-4444-4444-8444-444444444444';
  const EXISTING_ID = '55555555-5555-4555-8555-555555555555';

  it('throws a TYPED DuplicateStoryError carrying the colliding story id', async () => {
    mockFetch(async (url) => {
      if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
      return jsonResponse(
        {
          error: { code: 'duplicate_story', message: 'already public' },
          existing_story_id: EXISTING_ID,
        },
        409,
      );
    });
    const error = await changeStoryVisibility(STORY_ID, 'public').catch((err: unknown) => err);
    // `instanceof` — not a cast — is what makes a rename of the field a COMPILE
    // error on both sides rather than a silently dropped "open the existing
    // story" affordance.
    expect(error).toBeInstanceOf(DuplicateStoryError);
    expect((error as DuplicateStoryError).existingStoryId).toBe(EXISTING_ID);
    expect((error as DuplicateStoryError).code).toBe('duplicate_story');
    expect((error as DuplicateStoryError).status).toBe(409);
    // Still an ApiClientError, so every generic error surface keeps working.
    expect(error).toBeInstanceOf(ApiClientError);
  });

  it('falls back to a plain ApiClientError when the 409 body is unreadable', async () => {
    mockFetch(async (url) => {
      if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
      return new Response('<html>gateway</html>', {
        status: 409,
        headers: { 'content-type': 'text/html' },
      });
    });
    const error = await changeStoryVisibility(STORY_ID, 'public').catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).not.toBeInstanceOf(DuplicateStoryError);
    expect((error as ApiClientError).code).toBe('duplicate_story');
  });
});
