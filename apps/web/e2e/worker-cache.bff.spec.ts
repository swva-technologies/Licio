// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the service worker does with API answers (WS-C.2.1), in a real browser.
// Playwright's own interception does not see a worker's requests, so a small proxy
// stands between the browser and the app.  It counts open streams, can stop
// answering for the feed, and serves two files that differ only in `no-store`.
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { expect, test } from './accessible-test.js';
import { declaredAdult } from './declared-adult.js';

const APP_PORT = 4173;
const STORY = /Regional water board publishes the full testing dataset/;
const KEPT = '/v1/uploads/kept';
const NOT_KEPT = '/v1/uploads/not-kept';

const openStreams = new Set<ServerResponse>();
let streamsOpened = 0;
let feedStalled = false;

function handle(req: IncomingMessage, res: ServerResponse): void {
  const path = (req.url ?? '/').split('?')[0];
  if (path === KEPT || path === NOT_KEPT) {
    res.writeHead(200, {
      'content-type': 'text/plain',
      'cache-control': path === KEPT ? 'private' : 'private, no-store',
    });
    res.end('media');
    return;
  }
  if (path === '/v1/feed' && feedStalled) return;
  if (path?.endsWith('/stream')) {
    streamsOpened += 1;
    openStreams.add(res);
    res.on('close', () => openStreams.delete(res));
  }
  const upstream = httpRequest(
    { port: APP_PORT, host: 'localhost', path: req.url, method: req.method, headers: req.headers },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    },
  );
  upstream.on('error', () => res.destroy());
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}

const proxy = createServer(handle);
let origin = '';

test.beforeAll(async () => {
  await new Promise<void>((done) => proxy.listen(0, 'localhost', done));
  origin = `http://localhost:${(proxy.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  proxy.closeAllConnections();
  await new Promise((done) => proxy.close(done));
});

test.beforeEach(({ browserName }) => {
  test.skip(
    browserName !== 'chromium',
    'worker control is validated on Chromium (offline.spec.ts)',
  );
  feedStalled = false;
  streamsOpened = 0;
});

// The proxy's address is known only once it listens, so the reader's 18+
// declaration is given to the page rather than to the project's settings.
test.use({ storageState: { cookies: [], origins: [] } });

const card = (page: Page) => page.getByRole('heading', { name: STORY });

/** Open the front page twice: the second load is the worker's. */
async function openUnderWorker(page: Page): Promise<void> {
  const stored = declaredAdult(origin).origins.flatMap((entry) => entry.localStorage);
  await page.addInitScript((items) => {
    for (const { name, value } of items) localStorage.setItem(name, value);
  }, stored);
  await page.goto(origin);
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
