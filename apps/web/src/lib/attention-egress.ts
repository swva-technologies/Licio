// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The only code that sends attention data (SPEC §19.2, §22.1).
//
// Every request to an attention endpoint is made by `sendAttention`, and it can
// express two bodies: a batch of bucketed `AttentionAggregate`s, and the "Save
// for later" signal, which names one story and nothing about how it was read.
// Each is checked against a closed schema immediately before it is sent, so
// what a caller held or a queue replayed does not matter.
//
// Nothing else can reach those endpoints.  `client` in `api.ts` has no attention
// routes in its type, and `check:no-raw-egress` refuses their URLs, their route
// names and a second RPC client anywhere else in the web app.

import {
  type AttentionAggregate,
  type AttentionIngestAck,
  attentionAggregateBatchSchema,
  attentionIngestAckSchema,
  type ContentSavedAggregateEvent,
  contentSavedAggregateEventSchema,
  type PrivacyLevel,
} from '@licio/shared';
import type { AppType } from 'api';
import { hc } from 'hono/client';
import {
  attentionUploadsCoolingDown,
  noteAttentionRateLimited,
  noteAttentionUploadOk,
} from '../signals/attention-cooldown.js';
import { assertNoRawEgress } from '../signals/privacy.js';
import { API_BASE, ApiClientError, apiFetch, parseResponse } from './api.js';

type RpcV1 = ReturnType<typeof hc<AppType>>['v1'];
const attentionClient: { readonly v1: Pick<RpcV1, 'attention' | 'events'> } = hc<AppType>(
  API_BASE,
  { fetch: apiFetch },
);

/** Everything the browser may tell the server about a reader's attention. */
type AttentionPayload =
  { readonly aggregates: AttentionAggregate[] } | { readonly saved: ContentSavedAggregateEvent };

/** Parse a `Retry-After` header (delta-seconds form) with a 1 s floor. */
function retryAfterSeconds(response: Response): number {
  const raw = response.headers.get('Retry-After');
  const parsed = raw !== null ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

/** The wire cap on one attention batch (`attentionAggregateBatchSchema.max`). */
const MAX_ATTENTION_BATCH = 200;

/** The largest batch the browser is asked to finish sending after its page closes
 *  (`keepalive`).  It refuses such a request over 64 KiB, and an aggregate is under
 *  half a kilobyte. */
const MAX_KEEPALIVE_AGGREGATES = 100;

// Attention uploads are SERIALIZED through this chain so a 429's Retry-After —
// armed by the prior upload — is observed by the next BEFORE it leaves: apiFetch's
// generic mutation queue advances when the Response returns, which is too early to
// close the gate, so the cooldown check and the POST must be atomic per request.
let attentionUploadChain: Promise<unknown> = Promise.resolve();

/** Reset the serialization chain. Test helper. */
export function resetAttentionEgress(): void {
  attentionUploadChain = Promise.resolve();
}

/** Check `payload` against its closed schema and send it. */
async function sendAttention(payload: AttentionPayload): Promise<Response> {
  const run = attentionUploadChain.then(async () => {
    // Re-checked INSIDE the serialized turn (not just by the caller): the prior
    // upload may have armed the window while this one waited its turn.
    if (attentionUploadsCoolingDown()) {
      throw new ApiClientError('rate_limited', 'Attention uploads are cooling down', 429);
    }
    let response: Response;
    if ('aggregates' in payload) {
      for (const aggregate of payload.aggregates) assertNoRawEgress(aggregate);
      response = await attentionClient.v1.attention.aggregates.$post(
        { json: attentionAggregateBatchSchema.parse(payload) },
        { init: { keepalive: payload.aggregates.length <= MAX_KEEPALIVE_AGGREGATES } },
      );
    } else {
      response = await attentionClient.v1.events.attention.$post({
        json: contentSavedAggregateEventSchema.parse(payload.saved),
      });
    }
    if (response.status === 429) noteAttentionRateLimited(retryAfterSeconds(response));
    else if (response.ok) noteAttentionUploadOk();
    return response;
  });
  // Keep the chain alive regardless of this request's outcome.
  attentionUploadChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Send a set of aggregates. They are idempotent, durable HINTS (§25.5), so the
 * client honours backpressure rather than hammering: a 429 arms a shared
 * Retry-After window (`signals/attention-cooldown.ts`) that BOTH upload paths
 * consult, and uploads are serialized so the window closes before the next
 * leaves. A coalesced replay can exceed the per-batch wire cap, so the set is
 * split into ≤200 batches sent in order; a failed batch throws and the caller
 * keeps the idempotent remainder queued (the server dedupes any re-send by
 * `aggregate_id`, so a partial send is safe to retry whole).
 */
export async function uploadAttentionAggregates(
  aggregates: AttentionAggregate[],
): Promise<AttentionIngestAck> {
  let accepted = 0;
  for (let i = 0; i < aggregates.length; i += MAX_ATTENTION_BATCH) {
    const response = await sendAttention({
      aggregates: aggregates.slice(i, i + MAX_ATTENTION_BATCH),
    });
    accepted += (await parseResponse(response, attentionIngestAckSchema)).accepted;
  }
  return attentionIngestAckSchema.parse({ accepted });
}

/**
 * Emit the §5.3 "Save for later" attention signal (`content.saved`) for one
 * story on behalf of the authenticated session user. Rides the SAME
 * attention-ingestion privacy pipeline (`POST /v1/events/attention`): the server
 * verifies ownership against the session, applies the user's identification
 * floor + retention preference, and DISCARDS the event entirely when
 * personalization is off (§19.2). The saved COLLECTION never leaves the browser
 * — only this one deduped, privacy-leveled signal does. Best-effort by contract:
 * the caller fires it after the local save succeeds and never blocks on it.
 *
 * `privacyLevel` is the reader's CURRENT collection level (from the signal
 * processor): stamping it here makes the server fold the save under the SAME
 * actor key as the reader's aggregates (`actorKeyOfPayload` keys on
 * `privacy_level`), so a minimum-privacy reader is not split into two actors.
 * The server still strengthens (never weakens) to the durable floor.
 */
export async function emitContentSaved(
  storyId: string,
  userId: string,
  privacyLevel: PrivacyLevel,
): Promise<void> {
  const now = Date.now();
  const saved: ContentSavedAggregateEvent = {
    event_id: crypto.randomUUID(),
    event_type: 'content.saved',
    timestamp: new Date(now).toISOString(),
    schema_version: '1',
    nonce: crypto.randomUUID(),
    user_id: userId,
    privacy_level: privacyLevel,
    story_id: storyId,
    privacy_classification: 'aggregated',
    retention_tier: 'attention_aggregated',
  };
  await sendAttention({ saved });
}
