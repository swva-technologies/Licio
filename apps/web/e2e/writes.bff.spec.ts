// SPDX-License-Identifier: AGPL-3.0-or-later
//
// How writes travel (WS-C.3.1, WS-C.4.4), against the real server: what was read last
// arrives although the page is closed at once, a run of writes asks for one token,
// and two tabs do not use up each other's.
import type { BrowserContext, Page, Request } from '@playwright/test';
import { expect, expectAccessible, test } from './accessible-test.js';
import { declareAdultAt, startAppProxy } from './app-proxy.js';

const STORY_ID = '5f5e1000-0000-4000-8000-000000000001';
const MEMBER_ID = '5f5e0000-0000-4000-8000-000000000022';
const OTHER_MEMBER_ID = '5f5e0000-0000-4000-8000-000000000021';

async function signIn(page: Page, userId: string): Promise<void> {
  const res = await page.request.post('/v1/test-auth/login', { data: { userId } });
  expect(res.ok()).toBeTruthy();
}

/** Every request for a token or with one, as `GET /path` or `POST /path`. */
function recordWrites(context: BrowserContext): string[] {
  const seen: string[] = [];
  context.on('request', (request: Request) => {
    const { pathname } = new URL(request.url());
    if (pathname === '/api/csrf-token' || pathname === '/v1/contributions') {
      seen.push(`${request.method()} ${pathname}`);
    }
  });
  return seen;
}

async function comment(page: Page, body: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Write a comment' }).fill(body);
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: body })).toHaveCount(1);
}

test('what was read last arrives although the page is closed', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium tells a page closed by Playwright so');
  const reports: number[] = [];
  const proxy = await startAppProxy({
    answered: (method, path, status) => {
      if (method === 'POST' && path === '/v1/attention/aggregates') reports.push(status);
    },
  });
  try {
    await signIn(page, OTHER_MEMBER_ID);
    await declareAdultAt(page, proxy.origin);
    const tokenReady = page.waitForResponse((res) => res.url().endsWith('/api/csrf-token'));
    await page.goto(`${proxy.origin}/stories/${STORY_ID}`);
    await expect(page.getByRole('region', { name: 'Conversation' })).toBeVisible();
    await tokenReady;
    // Read for a little: the page has to be in use for the time to count.
    for (let i = 0; i < 6; i += 1) {
      await page.mouse.wheel(0, 120);
      await page.waitForTimeout(500);
    }
    expect(reports).toEqual([]); // the timed upload has not run yet
    await page.close();
    await expect.poll(() => reports).toEqual([202]);
  } finally {
    await proxy.close();
  }
});

test('two tabs write in turn, and together ask for two tokens', async ({ page, context }) => {
  await signIn(page, MEMBER_ID);
  const writes = recordWrites(context);
  const refused: string[] = [];
  context.on('response', (res) => {
    if (res.status() === 403) refused.push(res.url());
  });
  const other = await context.newPage();
  for (const tab of [page, other]) {
    const tokenReady = tab.waitForResponse((res) => res.url().endsWith('/api/csrf-token'));
    await tab.goto(`/stories/${STORY_ID}`);
    await tokenReady;
    await expectAccessible(tab);
  }
  const run = Date.now();
  for (let i = 0; i < 2; i += 1) {
    await comment(page, `First tab ${run} ${i}`);
    await comment(other, `Second tab ${run} ${i}`);
  }
  expect(refused).toEqual([]);
  expect(writes.filter((write) => write.startsWith('POST'))).toHaveLength(4);
  expect(writes.filter((write) => write.startsWith('GET'))).toHaveLength(2);
});
