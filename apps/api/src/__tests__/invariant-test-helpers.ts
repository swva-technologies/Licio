// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Invariant-platform in-memory test fixtures: the full identity/events/
// ingestion/forum bundle plus the invariant platform (module singleton) with its
// and hook closures registered.
import { randomUUID } from 'node:crypto';
import { COMMONS_ROOM_ID, type SensitivityLabel } from '@licio/shared';
import type { InvariantOutputRecord } from '../events/stores.js';
import { InMemoryStoryStore } from '../ingestion/stores.js';
import { hourWindow } from '../invariants/runner.js';
import {
  createInMemoryInvariantServices,
  type InvariantPlatformServices,
  registerInvariantConsumers,
  setInvariantServices,
} from '../invariants/services.js';
import {
  type ForumServicesFixture,
  freshForumServices,
  seedThread,
  seedUserWithSession,
} from './forum-test-helpers.js';

export { seedThread, seedUserWithSession };

export interface InvariantServicesFixture extends ForumServicesFixture {
  invariants: InvariantPlatformServices;
}

export function freshInvariantServices(
  options: Parameters<typeof freshForumServices>[0] & {
    invariantsNow?: () => number;
  } = {},
): InvariantServicesFixture {
  const base = freshForumServices(options);
  const invariants = createInMemoryInvariantServices(
    base.events,
    base.identity,
    base.ingestion,
    base.forum,
    options.invariantsNow ? { now: options.invariantsNow } : {},
  );
  setInvariantServices(invariants);
  registerInvariantConsumers(base.events, base.ingestion, invariants);
  // The landscape hydrates through `getPublicByIds`, which requires the owning
  // ROOM to be publicly readable — a `public` story can sit in a PRIVATE room,
  // where the ordinary read bar needs membership. The in-memory store does not
  // own rooms, so the binding arrives from the composition root in production
  // and from here in a fixture; the default is fail-closed, which is why an
  // unwired fixture surfaces as an empty landscape rather than a leak.
  if (base.ingestion.stories instanceof InMemoryStoryStore) {
    base.ingestion.stories.publicRoom = async (roomId: string) => {
      const room = await base.forum.rooms.getById(roomId);
      return room !== null && room.visibility === 'public' && room.storageMode === 'server';
    };
  }
  return { ...base, invariants };
}

/** Seed a story with explicit grouping inputs for MERI assembly. */
export async function seedStory(
  fixture: InvariantServicesFixture,
  options: {
    storyId?: string;
    canonicalUrl?: string | null;
    title?: string;
    sourceId?: string | null;
    topicIds?: string[];
    sensitivityLabels?: SensitivityLabel[];
  } = {},
): Promise<{ storyId: string; threadId: string }> {
  const storyId = options.storyId ?? randomUUID();
  const threadId = randomUUID();
  const created = await fixture.ingestion.stories.createWithThread(
    {
      storyId,
      canonicalUrl: options.canonicalUrl ?? null,
      title: options.title ?? `Story ${storyId.slice(0, 8)}`,
      titleHash: `hash-${storyId}`,
      submittedBy: randomUUID(),
      sourceId: options.sourceId ?? null,
      roomId: COMMONS_ROOM_ID,
      visibility: 'public',
      mediaUploadRef: null,
      canonicalPublicStoryId: null,
      language: 'en',
      topicIds: options.topicIds ?? ['topic-default'],
      proposedTopicIds: options.topicIds ?? ['topic-default'],
      locationScope: null,
      sensitivityLabels: options.sensitivityLabels ?? [],
      lifecycleState: 'gathering_attention',
      submissionType: 'original_brief',
      submissionMetadata: { submission_type: 'original_brief', body: 'Seed body.' },
      excerpt: null,
      publisher: null,
      author: null,
      publishedAt: null,
      mediaType: null,
      extractionState: 'pending',
      hiddenState: null,
    },
    threadId,
  );
  if (!created.ok) throw new Error(`seedStory failed: ${created.reason}`);
  return { storyId, threadId };
}

/**
 * The shadow evidence a promotion is judged on (WS-H.1.2e): a first run that long
 * ago, and one stored output of good quality.
 */
export async function seedShadowEvidence(
  fixture: ReturnType<typeof freshInvariantServices>,
  invariantType: string,
  daysAgo: number,
): Promise<void> {
  await fixture.invariants.runMetadata.append({
    invariantType,
    tier: 'batch',
    targetCount: 1,
    durationMs: 1,
    success: true,
    failureReason: null,
    startedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
  });
  await fixture.events.invariantStore.upsert(
    invariantOutput({ invariantType, coverage: 0.95, confidence: 0.9 }),
  );
}

export function invariantOutput(over: Partial<InvariantOutputRecord>): InvariantOutputRecord {
  return {
    invariantType: 'MERI',
    targetType: 'feed',
    targetId: randomUUID(),
    timeWindow: hourWindow(Date.now()),
    version: '1',
    scoreVector: {},
    explanationSummary: null,
    confidence: 1,
    coverage: 1,
    reasonCodes: [],
    fallbackUsed: false,
    versionMetadata: null,
    shadowMode: true,
    createdAt: new Date().toISOString(),
    ...over,
  };
}
