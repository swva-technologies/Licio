// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the service worker does with API answers (WS-C.2.1), in a real browser.
// The proxy counts open streams, can stop answering for the feed, and serves two
// files that differ only in `no-store`.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Page } from '@playwright/test';
import { expect, test } from './accessible-test.js';
import { type AppProxy, declareAdultAt, startAppProxy } from './app-proxy.js';

const STORY = /Regional water board publishes the full testing dataset/;
const KEPT = '/v1/uploads/kept';
const NOT_KEPT = '/v1/uploads/not-kept';

const openStreams = new Set<ServerResponse>();
let streamsOpened = 0;
let feedStalled = false;

function intercept(path: string, _req: IncomingMessage, res: ServerResponse): boolean {
  if (path === KEPT || path === NOT_KEPT) {
    res.writeHead(200, {
      'content-type': 'text/plain',
      'cache-control': path === KEPT ? 'private' : 'private, no-store',
    });
    res.end('media');
    return true;
  }
  if (path.endsWith('/stream')) {
    streamsOpened += 1;
    openStreams.add(res);
    res.on('close', () => openStreams.delete(res));
  }
  return path === '/v1/feed' && feedStalled;
}

let proxy: AppProxy;

test.beforeAll(async () => {
  proxy = await startAppProxy({ intercept });
});

test.afterAll(() => proxy.close());

test.beforeEach(({ browserName }) => {
  test.skip(
    browserName !== 'chromium',
    'worker control is validated on Chromium (offline.spec.ts)',
  );
  feedStalled = false;
  streamsOpened = 0;
});

test.use({ storageState: { cookies: [], origins: [] } });

const card = (page: Page) => page.getByRole('heading', { name: STORY });

/** Open the front page twice: the second load is the worker's. */
async function openUnderWorker(page: Page): Promise<void> {
  await declareAdultAt(page, proxy.origin);
  await page.goto(proxy.origin);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await expect(card(page)).toBeVisible();
}

test('leaving a story closes its live stream', async ({ page }) => {
  await openUnderWorker(page);
  await page.getByRole('link', { name: STORY }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: STORY })).toBeVisible();
  await expect.poll(() => openStreams.size).toBe(1);
  await page.getByRole('link', { name: 'Rooms' }).first().click();
  await expect(page).toHaveURL(/\/rooms/);
  await expect.poll(() => openStreams.size).toBe(0);
  expect(streamsOpened).toBeGreaterThan(0);
});

test('an answer marked no-store is not saved', async ({ page }) => {
  await openUnderWorker(page);
  await page.evaluate(
    async (paths) => {
      for (const path of paths) await (await fetch(path)).text();
    },
    [NOT_KEPT, KEPT],
  );
  const saved = () =>
    page.evaluate(async () => {
      const cache = await caches.open('licio-api');
      return (await cache.keys()).map((request) => new URL(request.url).pathname);
    });
  // The second file is there, so the worker had its chance to save the first.
  await expect.poll(saved).toContain(KEPT);
  expect(await saved()).not.toContain(NOT_KEPT);
});

test('a server that never answers still leaves the saved feed', async ({ page }) => {
  await openUnderWorker(page);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const cache = await caches.open('licio-api');
        return (await cache.keys()).some((r) => new URL(r.url).pathname === '/v1/feed');
      }),
    )
    .toBe(true);
  feedStalled = true;
  await page.reload();
  await expect(card(page)).toBeVisible({ timeout: 10_000 });
});
