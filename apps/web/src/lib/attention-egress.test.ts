// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attentionUploadsCoolingDown,
  resetAttentionCooldown,
} from '../signals/attention-cooldown.js';
import { client, resetApiClientState } from './api.js';
import {
  emitContentSaved,
  resetAttentionEgress,
  uploadAttentionAggregates,
} from './attention-egress.js';

const realFetch = globalThis.fetch;

type FetchHandler = (url: string, init: RequestInit | undefined) => Promise<Response>;
function mockFetch(handler: FetchHandler): void {
  globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  ) as unknown as typeof fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Record every non-CSRF request, answering each with `answer`. */
function recordRequests(answer: () => Response): { url: string; body: unknown }[] {
  const sent: { url: string; body: unknown }[] = [];
  mockFetch(async (url, init) => {
    if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
    sent.push({ url, body: JSON.parse(String(init?.body)) });
    return answer();
  });
  return sent;
}

beforeEach(() => {
  resetApiClientState();
  resetAttentionEgress();
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

// A schema-valid §22.1 aggregate (buckets only — no raw traces).
const AGGREGATE = {
  aggregate_id: '44444444-4444-4444-8444-444444444444',
  user_id_or_privacy_bucket: '99999999-9999-4999-8999-999999999999',
  story_id: '11111111-1111-4111-8111-111111111111',
  session_bucket: '2026-06-09T13:00:00.000Z',
  active_dwell_bucket: 'medium' as const,
  source_opened: true,
  context_opened: false,
  reply_depth_bucket: 'moderate' as const,
  return_visit_count_bucket: 'few' as const,
  privacy_level: 'standard' as const,
  created_at: '2026-06-09T13:30:00.000Z',
};

describe('what may be sent', () => {
  beforeEach(() => resetAttentionCooldown());

  it.each([
    ['an unknown field', { ...AGGREGATE, reading_path: [1, 2, 3] }],
    ['a trace in the session label', { ...AGGREGATE, session_bucket: '10,240,980,1200' }],
    ['a trace in the identifier', { ...AGGREGATE, user_id_or_privacy_bucket: 'y=1200;y=1340' }],
    ['a raw duration for a bucket', { ...AGGREGATE, active_dwell_bucket: 42_000 }],
  ])('refuses %s before any request is made', async (_name, aggregate) => {
    const sent = recordRequests(() => jsonResponse({ accepted: 1 }, 202));
    await expect(uploadAttentionAggregates([aggregate as never])).rejects.toMatchObject({
      name: 'ZodError',
    });
    expect(sent).toEqual([]);
  });

  it('sends an aggregate exactly as given', async () => {
    const sent = recordRequests(() => jsonResponse({ accepted: 1 }, 202));
    await uploadAttentionAggregates([AGGREGATE]);
    expect(sent).toEqual([
      {
        url: expect.stringContaining('/v1/attention/aggregates'),
        body: { aggregates: [AGGREGATE] },
      },
    ]);
  });

  it('sends a save as the story, its owner and the privacy level', async () => {
    const sent = recordRequests(() => jsonResponse({ receipt_id: 'r', status: 'accepted' }, 202));
    await emitContentSaved(AGGREGATE.story_id, AGGREGATE.user_id_or_privacy_bucket, 'reduced');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toContain('/v1/events/attention');
    expect(sent[0]?.body).toEqual({
      event_id: expect.any(String),
      event_type: 'content.saved',
      timestamp: expect.any(String),
      schema_version: '1',
      nonce: expect.any(String),
      user_id: AGGREGATE.user_id_or_privacy_bucket,
      privacy_level: 'reduced',
      story_id: AGGREGATE.story_id,
      privacy_classification: 'aggregated',
      retention_tier: 'attention_aggregated',
    });
  });

  it('gives the shared client no attention routes', () => {
    // The assertions are the compiler's: an unused `@ts-expect-error` is an error.
    // @ts-expect-error the attention routes are not on the shared client
    void client.v1.attention;
    // @ts-expect-error nor is the events group
    void client.v1.events;
  });
});

describe('uploadAttentionAggregates rate-limit backoff (WS-C.4.4)', () => {
  beforeEach(() => resetAttentionCooldown());
  afterEach(() => resetAttentionCooldown());

  it('arms the cooldown from Retry-After on a 429', async () => {
    mockFetch(async (url) => {
      if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
      return new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'wait' } }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'Retry-After': '42' },
      });
    });
    await expect(uploadAttentionAggregates([AGGREGATE])).rejects.toMatchObject({ status: 429 });
    expect(attentionUploadsCoolingDown()).toBe(true);
  });

  it('short-circuits WITHOUT touching the network while cooling down', async () => {
    mockFetch(async (url) => {
      if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
      return new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'wait' } }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'Retry-After': '42' },
      });
    });
    await expect(uploadAttentionAggregates([AGGREGATE])).rejects.toMatchObject({ status: 429 });

    const fetchSpy = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchSpy.mockClear();
    // A second upload during the window never reaches fetch (no POST, no CSRF GET).
    await expect(uploadAttentionAggregates([AGGREGATE])).rejects.toMatchObject({ status: 429 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('clears the cooldown after a successful upload', async () => {
    mockFetch(async (url) => {
      if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
      return jsonResponse({ accepted: 1 }, 202);
    });
    await uploadAttentionAggregates([AGGREGATE]);
    expect(attentionUploadsCoolingDown()).toBe(false);
  });

  it('splits an over-cap coalesced set into ≤200-aggregate batches', async () => {
    const sizes: number[] = [];
    let posts = 0;
    mockFetch(async (url, init) => {
      if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
      posts += 1;
      const body = JSON.parse(String(init?.body)) as { aggregates: unknown[] };
      sizes.push(body.aggregates.length);
      return jsonResponse({ accepted: body.aggregates.length }, 202);
    });
    const many = Array.from({ length: 250 }, () => AGGREGATE);

    const ack = await uploadAttentionAggregates(many);

    expect(posts).toBe(2);
    expect(sizes).toEqual([200, 50]); // never exceeds the schema's batch cap
    expect(ack.accepted).toBe(250);
  });

  it('serializes uploads so a concurrent second backs off once the first 429s', async () => {
    let posts = 0;
    mockFetch(async (url) => {
      if (url.includes('/api/csrf-token')) return jsonResponse({ token: 't' });
      posts += 1;
      return new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'wait' } }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'Retry-After': '30' },
      });
    });

    const [first, second] = await Promise.allSettled([
      uploadAttentionAggregates([AGGREGATE]),
      uploadAttentionAggregates([AGGREGATE]),
    ]);

    expect(first.status).toBe('rejected');
    expect(second.status).toBe('rejected');
    // The second saw the armed cooldown inside the serialized turn and never
    // reached the network — only ONE request hit the rate-limited endpoint.
    expect(posts).toBe(1);
  });
});
