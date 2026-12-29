// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-T.6.2 and 6.3: which replies a member is shown, when a push announces them
// and what it says.  Everything runs over the real forum and ingestion services;
// only the push transport is a stand-in.
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type NotificationPreferences,
  notificationAlertResponseSchema,
  notificationsResponseSchema,
} from '@licio/shared';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InMemoryPushStateStore,
  registerSubscription,
  resetPushState,
  setPreferences,
  setPushStateStore,
} from '../lib/push-service.js';
import {
  announceReplies,
  DIGEST_INTERVAL_MS,
  replyAlertFor,
  runReplyAlertTick,
  startReplyAlertScheduler,
} from '../lib/reply-alerts.js';
import {
  InMemoryReplyNotificationStore,
  replyNotifications,
  setReplyNotificationStore,
} from '../lib/reply-notifications.js';
import { createV1Routes } from '../routes/v1.js';
import {
  contributionBody,
  freshForumServices,
  jsonRequest,
  seedThread,
  seedUserWithSession,
} from './forum-test-helpers.js';

const { sendWebPush } = vi.hoisted(() => ({ sendWebPush: vi.fn() }));
vi.mock('../lib/vapid.js', async (original) => ({
  ...(await original<typeof import('../lib/vapid.js')>()),
  sendWebPush,
}));

const testApp = () => new Hono().route('/v1', createV1Routes());

const VAPID = { publicKey: 'p', privateKey: 'k', subject: 'mailto:a@b.example' };
const NOW = new Date('2026-12-28T12:00:00.000Z');
const later = (ms: number): Date => new Date(NOW.getTime() + ms);

let fixture: ReturnType<typeof freshForumServices>;
let app: ReturnType<typeof testApp>;
let ada: Awaited<ReturnType<typeof seedUserWithSession>>;
let bo: Awaited<ReturnType<typeof seedUserWithSession>>;

const bundle = () => ({
  forum: fixture.forum,
  ingestion: fixture.ingestion,
  events: fixture.events,
});

async function prefer(patch: Partial<NotificationPreferences>): Promise<NotificationPreferences> {
  const prefs = { ...DEFAULT_NOTIFICATION_PREFERENCES, daily_digest: false, ...patch };
  await setPreferences(ada.userId, prefs);
  return prefs;
}

async function comment(cookie: string, threadId: string, parentId?: string): Promise<string> {
  const res = await app.request(
    jsonRequest(
      '/v1/contributions',
      'POST',
      contributionBody('comment', threadId, parentId === undefined ? {} : { parentId }),
      cookie,
    ),
  );
  expect(res.status).toBe(201);
  const body = (await res.json()) as { contribution: { contribution_id: string } };
  await fixture.settleAll();
  return body.contribution.contribution_id;
}

/** A thread where Ada commented and Bo replied `count` times. */
async function replied(count = 1, title = 'A quiet title') {
  const thread = await seedThread(fixture, { title });
  const parent = await comment(ada.cookie, thread.threadId);
  const replies: string[] = [];
  for (let i = 0; i < count; i += 1) {
    replies.push(await comment(bo.cookie, thread.threadId, parent));
  }
  return { ...thread, parent, replies };
}

async function inbox() {
  const res = await app.request('http://local/v1/notifications', {
    headers: { cookie: ada.cookie },
  });
  return notificationsResponseSchema.parse(await res.json());
}

beforeEach(async () => {
  setReplyNotificationStore(new InMemoryReplyNotificationStore());
  setPushStateStore(new InMemoryPushStateStore());
  sendWebPush.mockReset().mockResolvedValue({ ok: true, gone: false });
  fixture = freshForumServices();
  app = testApp();
  ada = await seedUserWithSession(fixture.identity);
  bo = await seedUserWithSession(fixture.identity);
  await prefer({});
  await registerSubscription(
    { endpoint: 'https://push.example/ada', keys: { p256dh: 'p', auth: 'a' } },
    'session',
    ada.userId,
  );
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await resetPushState();
});

describe('the replies a member is shown', () => {
  it('lists a reply with its story, until it is read', async () => {
    const { storyId, replies } = await replied();
    const first = await inbox();
    expect(first.unread_count).toBe(1);
    expect(first.notifications).toMatchObject([
      { story_id: storyId, comment_id: replies[0], story_title: 'A quiet title', read_at: null },
    ]);
    const id = first.notifications[0]?.notification_id;
    const read = await app.request(
      jsonRequest(`/v1/notifications/${id}/read`, 'POST', {}, ada.cookie),
    );
    expect(read.status).toBe(200);
    expect((await inbox()).unread_count).toBe(0);
  });

  it('counts an unread reply that is older than fifty read ones', async () => {
    const { threadId, parent, replies } = await replied();
    // Several people, because one may not post this many in a row.
    for (let person = 0; person < 6; person += 1) {
      const { cookie } = await seedUserWithSession(fixture.identity);
      for (let i = 0; i < 9; i += 1) await comment(cookie, threadId, parent);
    }
    const oldest = (await inbox()).notifications.find((item) => item.comment_id === replies[0]);
    for (const reply of await replyNotifications.listForUser(ada.userId, 200)) {
      if (reply.comment_id !== replies[0]) {
        await replyNotifications.markRead(reply.notification_id, ada.userId);
      }
    }
    const answer = await inbox();
    expect(answer.unread_count).toBe(1);
    expect(answer.notifications).toContainEqual(oldest);
  });

  it('marks all read up to a moment, and not what came after it', async () => {
    await replied(2);
    const newest = (await inbox()).notifications[0]?.created_at as string;
    const before = new Date(Date.parse(newest) - 60_000).toISOString();
    const readAll = (until: string) =>
      app.request(jsonRequest('/v1/notifications/read-all', 'POST', { until }, ada.cookie));
    expect((await readAll(before)).status).toBe(200);
    expect((await inbox()).unread_count).toBe(2);
    expect((await readAll(newest)).status).toBe(200);
    expect((await inbox()).unread_count).toBe(0);
    expect((await readAll('yesterday')).status).toBe(400);
  });

  it('shows no reply its recipient can no longer read', async () => {
    const hidden = await replied();
    const removed = await replied();
    await replied();
    expect((await inbox()).notifications).toHaveLength(3);
    await fixture.ingestion.stories.update(hidden.storyId, { hiddenState: 'takedown' });
    const gone = await app.request(
      jsonRequest(`/v1/contributions/${removed.replies[0]}`, 'DELETE', {}, bo.cookie),
    );
    expect(gone.status).toBeLessThan(300);
    const left = await inbox();
    expect(left.notifications).toHaveLength(1);
    expect(left.unread_count).toBe(1);
  });

  it('asks for a session', async () => {
    for (const path of ['', '/alert']) {
      expect((await app.request(`http://local/v1/notifications${path}`)).status).toBe(401);
    }
    const readAll = { until: NOW.toISOString() };
    const res = await app.request(jsonRequest('/v1/notifications/read-all', 'POST', readAll));
    expect(res.status).toBe(401);
  });
});

describe('when a push announces them', () => {
  it('sends one as the reply is posted, when push is configured', async () => {
    vi.stubEnv('VAPID_PUBLIC_KEY', 'p');
    vi.stubEnv('VAPID_PRIVATE_KEY', 'k');
    vi.stubEnv('VAPID_SUBJECT', 'mailto:a@b.example');
    await replied();
    expect(sendWebPush).toHaveBeenCalledTimes(1);
    // Announced once: neither a second call nor the sweep repeats it.
    expect(await announceReplies(bundle(), ada.userId, VAPID)).toBe(false);
    await runReplyAlertTick(bundle(), VAPID);
    expect(sendWebPush).toHaveBeenCalledTimes(1);
  });

  it('sends a daily digest at most once a day, and then for everything that waited', async () => {
    const prefs = await prefer({ daily_digest: true });
    await replied();
    expect(await announceReplies(bundle(), ada.userId, VAPID, NOW)).toBe(true);
    await replied(2);
    expect(await announceReplies(bundle(), ada.userId, VAPID, later(1000))).toBe(false);
    await runReplyAlertTick(bundle(), VAPID, undefined, later(DIGEST_INTERVAL_MS - 1000));
    expect(sendWebPush).toHaveBeenCalledTimes(1);
    await runReplyAlertTick(bundle(), VAPID, undefined, later(DIGEST_INTERVAL_MS + 1000));
    expect(sendWebPush).toHaveBeenCalledTimes(2);
    expect(await replyAlertFor(bundle(), ada.userId, prefs)).toMatchObject({
      // Not the reply of the first digest, though it is still unread.
      title: '2 new replies',
      path: '/profile/replies',
    });
  });

  it('sends nothing for alerts turned off or a muted room, and never catches up', async () => {
    await prefer({ reply_notifications: false });
    const { storyId } = await replied();
    expect(await announceReplies(bundle(), ada.userId, VAPID)).toBe(false);
    const story = await fixture.ingestion.stories.getById(storyId);
    await prefer({ muted_topics: [story?.roomId ?? ''] });
    await replied();
    expect(await announceReplies(bundle(), ada.userId, VAPID)).toBe(false);
    await prefer({});
    await runReplyAlertTick(bundle(), VAPID);
    expect(sendWebPush).not.toHaveBeenCalled();
    // The page has them all the same.
    expect((await inbox()).unread_count).toBe(2);
  });

  it('sends nothing for a reply that is gone by the time the digest is due', async () => {
    const { storyId } = await replied();
    await fixture.ingestion.stories.update(storyId, { hiddenState: 'takedown' });
    await runReplyAlertTick(bundle(), VAPID);
    expect(sendWebPush).not.toHaveBeenCalled();
    expect(await replyNotifications.listAwaitingAlert(10)).toEqual([]);
  });

  it('tries again after a push that reached no device, for two days', async () => {
    await prefer({ daily_digest: true });
    await replied();
    const at = Date.now();
    const sweep = (ms: number) => runReplyAlertTick(bundle(), VAPID, () => {}, new Date(at + ms));
    sendWebPush.mockResolvedValueOnce({ ok: false, gone: false });
    await sweep(1000);
    sendWebPush.mockRejectedValueOnce(new Error('transport'));
    await sweep(2000);
    // Neither failure counts as today's digest.
    await sweep(3000);
    expect(sendWebPush).toHaveBeenCalledTimes(3);
    await sweep(4000);
    expect(sendWebPush).toHaveBeenCalledTimes(3);

    await replied();
    sendWebPush.mockResolvedValue({ ok: false, gone: false });
    await sweep(3 * DIGEST_INTERVAL_MS);
    await sweep(4 * DIGEST_INTERVAL_MS);
    expect(sendWebPush).toHaveBeenCalledTimes(4);
  });

  it('does not hold a failed alert for a day when there is no digest', async () => {
    await replied();
    await runReplyAlertTick(bundle(), VAPID, undefined, NOW);
    await replied();
    sendWebPush.mockResolvedValueOnce({ ok: false, gone: false });
    await runReplyAlertTick(bundle(), VAPID, undefined, later(1000));
    await runReplyAlertTick(bundle(), VAPID, undefined, later(2000));
    expect(sendWebPush).toHaveBeenCalledTimes(3);
    await runReplyAlertTick(bundle(), VAPID, undefined, later(3000));
    expect(sendWebPush).toHaveBeenCalledTimes(3);
  });

  it('counts a push that one of two devices got', async () => {
    await registerSubscription(
      { endpoint: 'https://push.example/ada-2', keys: { p256dh: 'p', auth: 'a' } },
      'session-2',
      ada.userId,
    );
    await replied();
    sendWebPush.mockRejectedValueOnce(new Error('transport'));
    expect(await announceReplies(bundle(), ada.userId, VAPID)).toBe(true);
    expect(await announceReplies(bundle(), ada.userId, VAPID)).toBe(false);
  });

  it('keeps nothing waiting for a member without a device', async () => {
    await resetPushState();
    await replied();
    await runReplyAlertTick(bundle(), VAPID);
    expect(await replyNotifications.listAwaitingAlert(10)).toEqual([]);
    expect((await inbox()).unread_count).toBe(1);
  });

  it('goes on to the next member when one fails', async () => {
    await replied();
    const thread = await seedThread(fixture);
    const parent = await comment(bo.cookie, thread.threadId);
    await comment(ada.cookie, thread.threadId, parent);
    await registerSubscription(
      { endpoint: 'https://push.example/bo', keys: { p256dh: 'p', auth: 'a' } },
      'session-bo',
      bo.userId,
    );
    sendWebPush.mockRejectedValueOnce(new Error('transport'));
    const errors: unknown[] = [];
    await runReplyAlertTick(bundle(), VAPID, (err) => errors.push(err));
    expect(errors).toHaveLength(1);
    expect(sendWebPush).toHaveBeenCalledTimes(2);
  });

  it('runs on a timer, for the instance that holds the lease', async () => {
    await replied();
    vi.useFakeTimers();
    const tryAcquire = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const stop = startReplyAlertScheduler(bundle, VAPID, vi.fn(), { tryAcquire } as never, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sendWebPush).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sendWebPush).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe('what an alert says', () => {
  const alert = async () => {
    const res = await app.request('http://local/v1/notifications/alert', {
      headers: { cookie: ada.cookie },
    });
    expect(res.status).toBe(200);
    return notificationAlertResponseSchema.parse(await res.json());
  };

  it('opens the reply, and names neither the story nor the words', async () => {
    const { storyId, replies } = await replied(1, 'Something private');
    expect((await alert()).alert).toBeNull();
    await announceReplies(bundle(), ada.userId, VAPID, NOW);
    const answer = await alert();
    expect(answer.alert).toMatchObject({
      path: `/stories/${storyId}/comments?root=${replies[0]}`,
      alerted_at: NOW.toISOString(),
    });
    expect(answer.alert?.title).toMatch(/^@\S+ replied to you$/);
    expect(JSON.stringify(answer)).not.toMatch(/Something private|This is a comment/);
    expect(answer.quiet_hours).toEqual(DEFAULT_NOTIFICATION_PREFERENCES.quiet_hours);
  });

  it('collapses one conversation when grouping is on, and only then', async () => {
    const other = await replied();
    await announceReplies(bundle(), ada.userId, VAPID, NOW);
    const { storyId, replies } = await replied(2);
    await announceReplies(bundle(), ada.userId, VAPID, later(1000));
    // Two replies on this story; the earlier one on another story is not counted.
    expect((await alert()).alert).toMatchObject({
      title: '2 new replies',
      path: '/profile/replies',
      tag: `licio-story-${storyId}`,
    });
    await prefer({ grouping: false });
    // One push stood for both, so neither is left out.
    expect((await alert()).alert).toMatchObject({ title: '2 new replies' });
    expect(replies).toContain((await alert()).alert?.tag.replace('licio-reply-', ''));

    await comment(bo.cookie, other.threadId, other.parent);
    await announceReplies(bundle(), ada.userId, VAPID, later(2000));
    const single = (await alert()).alert;
    expect(single?.title).toMatch(/replied to you$/);
    expect(single?.path).toContain(other.storyId);
  });

  it('covers every conversation that one push stood for', async () => {
    await replied();
    await replied();
    await announceReplies(bundle(), ada.userId, VAPID, NOW);
    for (const grouping of [true, false]) {
      await prefer({ grouping });
      expect((await alert()).alert).toMatchObject({
        title: '2 new replies',
        body: 'In several conversations.',
        path: '/profile/replies',
      });
    }
  });

  it('says nothing about replies already read', async () => {
    await replied();
    await announceReplies(bundle(), ada.userId, VAPID, NOW);
    await replyNotifications.markAllRead(ada.userId, later(DIGEST_INTERVAL_MS));
    expect((await alert()).alert).toBeNull();
  });
});
