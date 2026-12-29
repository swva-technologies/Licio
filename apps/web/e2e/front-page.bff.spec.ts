// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The FRONT PAGE over the real BFF (WS-P harness) — the primary surface, and the
// one the frontend-only suite could not judge.
//
// That suite runs against the static preview with no API behind it, so `/` shows
// a "Loading…" skeleton forever: an axe scan there judges a heading and a
// spinner, and a story card that lost its accessible name would ship green.
// (The Rooms route solves this by stubbing the list before scanning; the feed's
// cards carry far more structure — links, dispute badges, media, signal rows —
// and deserve the REAL payload rather than a hand-written stand-in.)
//
// So the front-page gates live here, where the seeded corpus is served through
// the production read path.  Anonymous on purpose: the front page is what a
// signed-out visitor meets first.
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './accessible-test.js';

const STORY = /Regional water board publishes the full testing dataset/;

/** Wait for real feed CONTENT — never the skeleton the scan must not judge. */
async function feedLoaded(page: Page): Promise<void> {
  await page.goto('/');
  // A seeded story headline: proof the API answered and the cards rendered.
  await expect(page.getByRole('heading', { name: STORY })).toBeVisible({ timeout: 15_000 });
  // And no skeleton is left behind mid-scan.
  await expect(page.getByText(/^Loading…$/)).toHaveCount(0);
}

test.describe('front page over the seeded corpus (anonymous, BFF-in-the-loop)', () => {
  test('renders real story cards, not a skeleton', async ({ page }) => {
    await feedLoaded(page);
    // More than one card, and real links: a single lucky render would not
    // exercise the list, and a skeleton has neither.
    expect(await page.locator('main h2, main h3').count()).toBeGreaterThan(1);
    expect(await page.locator('main a').count()).toBeGreaterThan(0);
  });

  test('has zero axe violations, and the scan actually JUDGED the cards', async ({ page }) => {
    await feedLoaded(page);
    const results = await expectAccessible(page);
    // An empty violations list is what a skeleton scan returns too, so the
    // assertion that matters is that the rules had NODES to judge.  A passing
    // rule appears in `passes` only when it inspected at least one element, so
    // these three name the structure the front page is made of: named links,
    // ordered headings, and readable text over the card surfaces.
    const inspected = new Set(results.passes.map((rule) => rule.id));
    expect([...inspected]).toEqual(expect.arrayContaining(['link-name']));
    expect(inspected.has('color-contrast') || inspected.has('color-contrast-enhanced')).toBe(true);
    // …and the link rule saw the whole list, not one stray anchor.
    const linkNameNodes = results.passes.find((rule) => rule.id === 'link-name')?.nodes.length ?? 0;
    expect(linkNameNodes).toBeGreaterThan(1);
  });
});

test('a labelled story opens behind its content warning', async ({ page }) => {
  // The seeded corpus carries no labelled story, so the label is added to the REAL
  // payload on its way in; the rest of the page is served as it is.
  await page.route(/\/v1\/stories\/[0-9a-f-]{36}$/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    await route.fulfill({ response, json: { ...body, content_warnings: ['graphic', 'crisis'] } });
  });
  await feedLoaded(page);
  await page.getByRole('link', { name: STORY }).first().click();

  const warning = page.getByRole('region', { name: 'Content warning' });
  await expect(warning).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: STORY })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Conversation' })).toHaveCount(0);
  await expectAccessible(page);

  await warning.getByRole('button', { name: 'Show story' }).click();
  await expect(warning).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Conversation' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: STORY })).toBeFocused();
});

test.describe('touch shortcuts on a feed card', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  /** A real touch through the browser's own input pipeline, so that the click the
   *  browser would make afterwards, and its scrolling, are part of the test. */
  async function touch(page: Page, dx: number, holdMs = 0): Promise<void> {
    const card = page.getByRole('link', { name: STORY }).first();
    // Raw input goes to a point on the screen, so the card has to be there, and
    // the pictures above it have to have taken their space: a card that is still
    // moving would leave the touch on its neighbour.
    await page.waitForLoadState('networkidle');
    // Asked again until it holds.  Not `waitForFunction`, which takes the first
    // promise it gets for a yes, whatever comes of it.
    const settled = () =>
      card.evaluate(async (el) => {
        // Centred again on every try: a picture that loads moves it off the screen.
        const top = () => el.getBoundingClientRect().top;
        el.scrollIntoView({ block: 'center' });
        const before = top();
        for (let frame = 0; frame < 20; frame += 1) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        const loading = [...document.images].some(
          (img) =>
            !img.complete &&
            img.getBoundingClientRect().bottom > 0 &&
            img.getBoundingClientRect().top < innerHeight,
        );
        // The seeded feed's order changes from one server start to the next.  When
        // this card is the last, the page may still be too short to centre it, and
        // the tab bar then lies over the point that is touched.
        const { right, top: y, height } = el.getBoundingClientRect();
        const reachable = el.contains(document.elementFromPoint(right - 60, y + height / 2));
        return !loading && reachable && before === top();
      });
    await expect.poll(settled, { timeout: 15_000 }).toBe(true);
    const box = await card.boundingBox();
    if (!box) throw new Error('the card is not on the page');
    const from = { x: box.x + box.width - 60, y: box.y + box.height / 2 };
    const cdp = await page.context().newCDPSession(page);
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: x === undefined ? [] : [{ x, y: from.y }],
      });
    await send('touchStart', from.x);
    if (holdMs > 0) await page.waitForTimeout(holdMs);
    for (let step = 1; dx !== 0 && step <= 8; step += 1) {
      await send('touchMove', from.x + (dx * step) / 8);
    }
    await send('touchEnd');
  }

  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'raw touch input is a Chromium protocol');
  });

  test('swiping left saves the story and stays on the page', async ({ page }) => {
    await feedLoaded(page);
    const card = page.getByRole('listitem').filter({
      has: page.getByRole('link', { name: STORY }),
    });
    await touch(page, -160);
    await expect(page.getByText('Saved for offline.')).toBeVisible();
    await expect(card.getByRole('button', { name: /Save this story/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page).toHaveURL(/\/$/);
  });

  test('a story saved from its card opens with no network', async ({ page, context }) => {
    // The list of saved stories is on the profile, which needs an account.
    const login = await page.request.post('/v1/test-auth/login', { data: {} });
    expect(login.ok()).toBe(true);
    await feedLoaded(page);
    await page.waitForFunction(() => localStorage.getItem('licio:auth') !== null);
    // The app itself must come from the device too (see offline.spec.ts).
    await page.evaluate(() => navigator.serviceWorker.ready);
    await feedLoaded(page);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await touch(page, -160);
    await expect(page.getByText('Saved for offline.')).toBeVisible();
    // Only the saved copy may answer: the worker's own cache lasts a day.
    await page.evaluate(() => caches.delete('licio-api'));
    await context.setOffline(true);
    try {
      await page.goto('/profile/saved');
      await page.getByRole('link', { name: STORY }).first().click();
      await expect(page.getByRole('heading', { level: 1, name: STORY })).toBeVisible();
    } finally {
      await context.setOffline(false);
    }
  });

  test('holding opens the report form and stays on the page', async ({ page }) => {
    await feedLoaded(page);
    await touch(page, 0, 800);
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
  });

  test('a tap still opens the story', async ({ page }) => {
    await feedLoaded(page);
    await touch(page, 0);
    await expect(page).toHaveURL(/\/stories\//);
  });
});
