// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-S.10.2b — the service worker's verify-before-activate refusal must actually
// REFUSE, in the worker it really ships in.  `public/sw-push.js` never runs
// alone: `vite-plugin-pwa` (workbox-build) emits `importScripts('sw-push.js')`
// followed by the template's OWN unconditional
// `addEventListener('message', … 'SKIP_WAITING' === … self.skipWaiting())`.
// A bare `return` from our handler therefore declines nothing — the co-resident
// generated listener activates the unverified bundle anyway.  These tests
// reproduce that co-residency exactly: load the real file into a sandbox, then
// register the generated listener AFTER it, and assert the refusal still holds.
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { isWithinQuietHours, type NotificationAlertResponse } from '@licio/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  markTopicQuiet,
  readNotificationsUsedToday,
  recordNotificationShown,
} from '../offline/notification-meter.js';

const ORIGIN = 'https://licio.test';

function readSwPushSource(): string {
  // cwd is the repo root or apps/web depending on the runner — probe both.
  const candidates = [
    resolve(process.cwd(), 'apps/web/public/sw-push.js'),
    resolve(process.cwd(), 'public/sw-push.js'),
  ];
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, 'utf8');
    } catch {
      // try the next root
    }
  }
  throw new Error('could not locate apps/web/public/sw-push.js');
}

/** The worker global: a REAL EventTarget, so `stopImmediatePropagation` is the
 *  browser's own semantics rather than a hand-rolled approximation. */
class WorkerGlobalStub extends EventTarget {
  readonly location = { origin: ORIGIN, href: `${ORIGIN}/sw.js` };
  readonly skipWaiting = vi.fn();
}

/**
 * Load the real `sw-push.js` into a sandbox and then register the listener
 * workbox-build's template appends after its `importScripts` — the exact
 * registration ORDER of the shipped `dist/sw.js`.
 */
function bootWorker(): WorkerGlobalStub {
  const self = new WorkerGlobalStub();
  runInNewContext(readSwPushSource(), { self, indexedDB: undefined, clients: undefined });
  self.addEventListener('message', (event) => {
    const data = (event as MessageEvent).data;
    if (data && data.type === 'SKIP_WAITING') self.skipWaiting();
  });
  return self;
}

function post(self: WorkerGlobalStub, data: unknown, origin = ORIGIN): void {
  self.dispatchEvent(new MessageEvent('message', { data, origin }));
}

describe('sw-push.js SKIP_WAITING gate (WS-S.10.2b)', () => {
  it('activates on an ungated SKIP_WAITING (the public fast path)', () => {
    const self = bootWorker();
    post(self, { type: 'SKIP_WAITING' });
    // Both listeners run on the ACCEPT path (idempotent, as in the real worker).
    expect(self.skipWaiting).toHaveBeenCalled();
  });

  it('activates a gated message that carries the verified flag', () => {
    const self = bootWorker();
    post(self, { type: 'SKIP_WAITING', privateBundleGated: true, privateBundleVerified: true });
    // Both listeners run on the ACCEPT path (idempotent, as in the real worker).
    expect(self.skipWaiting).toHaveBeenCalled();
  });

  it('REFUSES a gated-but-unverified message even though workbox also listens', () => {
    const self = bootWorker();
    post(self, { type: 'SKIP_WAITING', privateBundleGated: true, privateBundleVerified: false });
    expect(self.skipWaiting).not.toHaveBeenCalled();
  });

  it('REFUSES a gated message with the verified flag ABSENT (fail-closed)', () => {
    const self = bootWorker();
    post(self, { type: 'SKIP_WAITING', privateBundleGated: true });
    expect(self.skipWaiting).not.toHaveBeenCalled();
  });

  it('REFUSES a cross-origin SKIP_WAITING, generated listener included', () => {
    const self = bootWorker();
    post(self, { type: 'SKIP_WAITING' }, 'https://attacker.example');
    expect(self.skipWaiting).not.toHaveBeenCalled();
  });
});

/** What the worker showed, by title and options. */
interface Shown {
  title: string;
  body: string;
  tag: string;
  silent: boolean;
  data: { url: string };
}

describe('sw-push.js push (WS-T.6.2b)', () => {
  let shown: Shown[];
  let answer: NotificationAlertResponse | null;
  let minuteOfDay: number;

  /** Deliver one bodyless push to a worker that has just been started. */
  async function push(): Promise<Shown> {
    const self = Object.assign(new WorkerGlobalStub(), {
      registration: {
        showNotification: async (title: string, options: Omit<Shown, 'title'>) => {
          shown.push({ title, ...options });
        },
      },
    });
    class WorkerDate extends Date {
      override getHours(): number {
        return Math.floor(minuteOfDay / 60);
      }
      override getMinutes(): number {
        return minuteOfDay % 60;
      }
    }
    runInNewContext(readSwPushSource(), {
      self,
      indexedDB,
      AbortSignal,
      URL,
      Date: WorkerDate,
      fetch: async (url: string) => {
        expect(url).toBe('/v1/notifications/alert');
        if (answer === null) throw new TypeError('offline');
        return { ok: true, json: async () => answer };
      },
    });
    let done: Promise<unknown> = Promise.resolve();
    const event = Object.assign(new Event('push'), {
      waitUntil: (work: Promise<unknown>) => {
        done = work;
      },
    });
    self.dispatchEvent(event);
    await done;
    return shown.at(-1) as Shown;
  }

  const reply = (
    over: Partial<NonNullable<NotificationAlertResponse['alert']>> = {},
  ): NotificationAlertResponse => ({
    alert: {
      title: '@bo replied to you',
      body: 'Open the reply.',
      path: '/stories/s/comments?root=c',
      tag: 'licio-story-s',
      alerted_at: '2026-12-28T12:00:00.000Z',
      topic_ids: ['topic'],
      ...over,
    },
    quiet_hours: { enabled: false, start_minute: 0, end_minute: 0 },
    budget_limit: 20,
  });

  beforeEach(() => {
    shown = [];
    answer = reply();
    minuteOfDay = 12 * 60;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase('licio-meter');
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  });

  it('shows who replied and opens the reply', async () => {
    expect(await push()).toMatchObject({
      title: '@bo replied to you',
      tag: 'licio-story-s',
      silent: false,
      data: { url: '/stories/s/comments?root=c' },
    });
    expect(await readNotificationsUsedToday()).toBe(1);
  });

  it('does not repeat a reply when the next push is about something else', async () => {
    await push();
    expect(await push()).toMatchObject({ title: 'Licio', data: { url: '/' } });
    answer = reply({ alerted_at: '2026-12-28T12:05:00.000Z' });
    expect((await push()).title).toBe('@bo replied to you');
  });

  it('shows the general notice, silently, when the server cannot be asked', async () => {
    answer = null;
    expect(await push()).toMatchObject({
      title: 'Licio',
      body: 'You have a new update.',
      silent: true,
    });
  });

  it('never opens another site', async () => {
    for (const path of ['https://evil.example/x', '//evil.example', 'javascript:alert(1)']) {
      answer = reply({ path, alerted_at: new Date().toISOString() });
      expect((await push()).data.url).toBe('/');
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  });

  it('makes no sound for a circled topic or a spent budget', async () => {
    await markTopicQuiet('topic');
    expect((await push()).silent).toBe(true);
    answer = {
      ...reply({ topic_ids: [], alerted_at: '2027-01-01T00:00:00.000Z' }),
      budget_limit: 2,
    };
    expect((await push()).silent).toBe(false);
    await recordNotificationShown();
    expect((await push()).silent).toBe(true);
  });

  it('lets only one of two pushes at once have the last sound of the budget', async () => {
    answer = { ...reply(), budget_limit: 1 };
    await Promise.all([push(), push()]);
    expect(shown.map(({ silent }) => silent).sort()).toEqual([false, true]);
  });

  it('keeps quiet hours on the device clock, by the shared arithmetic', async () => {
    for (const [start_minute, end_minute] of [
      [22 * 60, 7 * 60],
      [60, 120],
      [300, 300],
    ] as const) {
      const quiet_hours = { enabled: true, start_minute, end_minute };
      answer = { ...reply(), quiet_hours, budget_limit: 1000 };
      for (const minute of [0, 59, 60, 119, 120, 300, 419, 420, 1319, 1320, 1439]) {
        minuteOfDay = minute;
        expect((await push()).silent, `${start_minute} to ${end_minute} at ${minute}`).toBe(
          isWithinQuietHours(minute, quiet_hours),
        );
      }
    }
  });
});
