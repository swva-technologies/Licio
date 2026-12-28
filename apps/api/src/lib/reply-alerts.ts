// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which replies their recipient may see, when a push announces them, and what it
// says (WS-T.6.2, SPEC §6.7).
//
// The inbox always records a reply; an alert is the optional extra.  Without the
// daily digest a reply is announced as it arrives.  With it, replies wait until a
// day has passed since the last alert, and one alert covers them all.  A push
// carries no content: the device wakes, asks `replyAlertFor` what to show, and
// applies quiet hours and its daily budget itself, because only it has the
// reader's clock and knows what it has shown.
import { hostname } from 'node:os';
import type { NotificationAlertResponse, NotificationPreferences } from '@licio/shared';
import { threadReadableToUser } from '../forum/contributions.js';
import { viewerHideSet } from '../forum/threads.js';
import type { JobLeaseStore } from '../identity/job-lease.js';
import type { StoryRecord } from '../ingestion/stores.js';
import { getPreferences, sendBodylessWakeToUser, subscriptionsForUser } from './push-service.js';
import {
  awaitsAlert,
  REPLY_NOTIFICATIONS_PER_USER_CAP,
  replyNotifications,
  type StoredReplyNotification,
} from './reply-notifications.js';
import type { VapidConfig } from './vapid.js';

type Bundle = Parameters<typeof viewerHideSet>[0] & Parameters<typeof threadReadableToUser>[0];

/** A daily digest sends at most one alert in this long. */
export const DIGEST_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** How old a reply may be and still be tried again after a push that failed. */
const ALERT_RETRY_MS = 2 * DIGEST_INTERVAL_MS;
export const REPLY_ALERT_SCHEDULER_INTERVAL_MS = 15 * 60 * 1000;
const REPLY_ALERT_JOB_LEASE = 'reply_alerts';
/** Users read at a time while sweeping. */
const SWEEP_BATCH = 500;

/** The page that lists every reply. */
const REPLIES_PATH = '/profile/replies';

export interface ReadableReply {
  reply: StoredReplyNotification;
  story: StoryRecord;
}

/**
 * The replies their recipient can still read.  Access is asked again at every
 * use, because it can end after a reply arrives: the recipient left the room, the
 * story or the reply was removed, or the two accounts are now blocked.
 */
export async function readableReplies(
  bundle: Bundle,
  userId: string,
  replies: readonly StoredReplyNotification[],
): Promise<ReadableReply[]> {
  if (replies.length === 0) return [];
  const [stories, comments, hidden] = await Promise.all([
    bundle.ingestion.stories.getByIds([...new Set(replies.map((reply) => reply.story_id))]),
    bundle.forum.contributions.getByIds(replies.map((reply) => reply.comment_id)),
    viewerHideSet(bundle, userId),
  ]);
  const threads = new Map(replies.map((reply) => [reply.thread_id, reply.story_id]));
  const readable = new Set<string>();
  await Promise.all(
    [...threads].map(async ([threadId, storyId]) => {
      const roomId = stories.get(storyId)?.roomId ?? null;
      if (await threadReadableToUser(bundle, { threadId, storyId, roomId }, userId))
        readable.add(threadId);
    }),
  );
  return replies.flatMap((reply) => {
    const story = stories.get(reply.story_id);
    const shown =
      readable.has(reply.thread_id) &&
      comments.get(reply.comment_id)?.moderationState === 'published' &&
      !(reply.actor_user_id !== null && hidden?.has(reply.actor_user_id));
    return story !== undefined && shown ? [{ reply, story }] : [];
  });
}

/** Announce the user's waiting replies, unless their settings say not to or not
 *  yet.  True when a push reached a device.  One that reached none is tried again at
 *  the next sweep. */
export async function announceReplies(
  bundle: Bundle,
  userId: string,
  vapid: VapidConfig,
  now: Date = new Date(),
): Promise<boolean> {
  const inbox = await replyNotifications.listForUser(userId, REPLY_NOTIFICATIONS_PER_USER_CAP);
  const waiting = inbox.filter(awaitsAlert);
  if (waiting.length === 0) return false;
  const prefs = await getPreferences(userId);
  // Without a device there is nobody to tell, now or when one is added.
  const tellable = prefs.reply_notifications && (await subscriptionsForUser(userId)).length > 0;
  const notSince = prefs.daily_digest ? new Date(now.getTime() - DIGEST_INTERVAL_MS) : undefined;
  // A digest that is not due yet, which most sweeps find.  `claimAlert` has the last word.
  const lastAlert = inbox.reduce((last, { alerted_at }) => {
    return alerted_at !== null && alerted_at > last ? alerted_at : last;
  }, '');
  if (tellable && notSince !== undefined && lastAlert > notSince.toISOString()) return false;
  const wanted = tellable
    ? (await readableReplies(bundle, userId, waiting)).filter(
        ({ story }) => story.roomId === null || !prefs.muted_topics.includes(story.roomId),
      )
    : [];
  const ids = new Set(wanted.map(({ reply }) => reply.notification_id));
  await replyNotifications.dropAlert(
    userId,
    waiting.map((reply) => reply.notification_id).filter((id) => !ids.has(id)),
  );
  if (!(await replyNotifications.claimAlert(userId, [...ids], now, notSince))) return false;
  let reached = 0;
  try {
    reached = await sendBodylessWakeToUser(userId, vapid);
  } finally {
    if (reached === 0) {
      const recent = (reply: StoredReplyNotification): boolean =>
        now.getTime() - Date.parse(reply.created_at) < ALERT_RETRY_MS;
      const claimed = wanted.map(({ reply }) => reply);
      const idsOf = (replies: StoredReplyNotification[]) => replies.map((r) => r.notification_id);
      await replyNotifications.releaseAlert(userId, idsOf(claimed), now);
      await replyNotifications.dropAlert(userId, idsOf(claimed.filter((reply) => !recent(reply))));
    }
  }
  return reached > 0;
}

/**
 * What an alert says: who replied or how many did, and never the story's title or
 * the reply's text, because it can appear on a locked screen.
 */
export async function replyAlertFor(
  bundle: Bundle,
  userId: string,
  prefs: NotificationPreferences,
): Promise<NotificationAlertResponse['alert']> {
  const inbox = await replyNotifications.listForUser(userId, REPLY_NOTIFICATIONS_PER_USER_CAP);
  const announced = await readableReplies(
    bundle,
    userId,
    inbox.filter((reply) => reply.alerted_at !== null && reply.read_at === null),
  );
  // The most recent push, and of its replies the newest (the inbox's own order).
  const latest = announced.reduce<ReadableReply | null>(
    (best, item) =>
      best === null || (item.reply.alerted_at ?? '') > (best.reply.alerted_at ?? '') ? item : best,
    null,
  );
  if (latest === null || latest.reply.alerted_at === null) return null;
  const { reply } = latest;
  // One push can stand for several replies, after a failure or a restart, and then the
  // alert has to cover them all.  Grouping adds what the same story already had waiting.
  const pushed = announced.filter((item) => item.reply.alerted_at === reply.alerted_at);
  const oneStory = pushed.every((item) => item.reply.story_id === reply.story_id);
  const grouped = !prefs.daily_digest && prefs.grouping && oneStory;
  const covered = grouped
    ? announced.filter((item) => item.reply.story_id === reply.story_id)
    : pushed;
  const tag = prefs.daily_digest
    ? 'licio-digest'
    : grouped
      ? `licio-story-${reply.story_id}`
      : `licio-reply-${reply.comment_id}`;
  const about = {
    tag,
    alerted_at: latest.reply.alerted_at,
    topic_ids: [...new Set(covered.flatMap((item) => item.story.topicIds))],
  };
  if (covered.length === 1) {
    return {
      ...about,
      title: `@${reply.actor_handle} replied to you`,
      body: 'Open the reply.',
      path: `/stories/${reply.story_id}/comments?root=${reply.comment_id}`,
    };
  }
  return {
    ...about,
    title: `${covered.length} new replies`,
    body: prefs.daily_digest
      ? 'Your replies since the last digest.'
      : oneStory
        ? 'All in one conversation.'
        : 'In several conversations.',
    path: REPLIES_PATH,
  };
}

/** Send what is due: digests whose day has passed, and anything a restart left. */
export async function runReplyAlertTick(
  bundle: Bundle,
  vapid: VapidConfig,
  onError: (err: unknown) => void = () => {},
  now: Date = new Date(),
): Promise<void> {
  let after: string | undefined;
  do {
    const users = await replyNotifications.listAwaitingAlert(SWEEP_BATCH, after);
    for (const userId of users) {
      try {
        await announceReplies(bundle, userId, vapid, now);
      } catch (err) {
        onError(err);
      }
    }
    after = users.length === SWEEP_BATCH ? users.at(-1) : undefined;
  } while (after !== undefined);
}

/** Start the interval runner (one instance per window holds the lease). */
export function startReplyAlertScheduler(
  bundle: () => Bundle,
  vapid: VapidConfig,
  onError: (err: unknown) => void,
  lease: JobLeaseStore,
  intervalMs: number = REPLY_ALERT_SCHEDULER_INTERVAL_MS,
): () => void {
  const tick = async (): Promise<void> => {
    try {
      const held = await lease.tryAcquire(
        REPLY_ALERT_JOB_LEASE,
        Math.ceil(intervalMs * 0.9),
        hostname(),
      );
      if (held) await runReplyAlertTick(bundle(), vapid, onError);
    } catch (err) {
      onError(err);
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
