// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-T.9.2 comment-flow E2E (BFF-in-the-loop, WS-P harness). The retired
// `/threads` directory/branch reader is replaced by the inline story comment
// section; this drives the real app against the in-memory BFF and keeps the
// accessibility gate on the new canonical conversation surface.
//
// "Comment FLOW" includes the WRITE: the last test drives an authenticated
// story detail → composer → real `POST /v1/stories/:id/comments` → CSRF
// round-trip → query invalidation → re-render, and then RELOADS, so a schema
// drift, a CSRF-serialization failure, or a WS-U agent-moderator fault on the
// post path fails here rather than reaching a user who finds a comment box
// that silently does nothing.
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './accessible-test.js';

const PUBLIC_STORY_ID = '5f5e1000-0000-4000-8000-000000000001';

// `POST /v1/contributions` sits behind `requireVerifiedAccount()` (WS-D.1.6a:
// a passkey, an auth wallet, or a verified email). The seed AUTHOR the
// test-auth route logs in by default (`licio_demo`) is a content row with no
// credential at all, so it 403s `verification_required` — the write path is
// only reachable as one of the seeded dev members. `licio_expert` is the one
// whose extra role unlocks no console, so it is the closest thing the harness
// has to an ordinary verified member.
const VERIFIED_MEMBER_ID = '5f5e0000-0000-4000-8000-000000000022';
const OTHER_VERIFIED_MEMBER_ID = '5f5e0000-0000-4000-8000-000000000021';

/** Mint a session via the test-only route, then wait for the client auth store
 *  to hydrate (confirmSession persists `licio:auth` on success). */
async function loginAndReady(page: Page, userId?: string): Promise<void> {
  const res = await page.request.post('/v1/test-auth/login', {
    data: userId === undefined ? {} : { userId },
  });
  expect(res.ok()).toBeTruthy();
  await page.goto('/');
  await page.waitForFunction(() => localStorage.getItem('licio:auth') !== null, null, {
    timeout: 15_000,
  });
}

test.describe('WS-T comment flow (BFF-in-the-loop)', () => {
  test('story pages expose the inline comment section and legacy thread links redirect to it', async ({
    page,
  }) => {
    await page.goto(`/stories/${PUBLIC_STORY_ID}`);
    await expect(page.getByRole('region', { name: 'Conversation' })).toBeVisible();
    await expect(page.getByLabel('Write a comment')).toBeVisible();

    await expectAccessible(page);

    const threadResponse = await page.request.get(`/v1/stories/${PUBLIC_STORY_ID}`);
    expect(threadResponse.ok()).toBe(true);
    const story = (await threadResponse.json()) as { thread_id: string };
    await page.goto(`/threads/${story.thread_id}`);
    await expect(page).toHaveURL(new RegExp(`/stories/${PUBLIC_STORY_ID}#comments$`));
    await expect(page.getByRole('region', { name: 'Conversation' })).toBeVisible();
  });

  test('the dedicated comment page opens as a comments-only reading view and returns to the story', async ({
    page,
  }) => {
    await page.goto(`/stories/${PUBLIC_STORY_ID}/comments`);
    // The comments-only page: its own <h1>, no story body — just the conversation.
    await expect(page.getByRole('heading', { name: 'Comments', level: 1 })).toBeVisible();

    await expectAccessible(page);

    // The upper-left page-header back button lands back on the story's comment
    // section (the duplicate lower "Back to the story" link was removed).
    await page.getByRole('button', { name: /go back/i }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${PUBLIC_STORY_ID}#comments$`));
    await expect(page.getByRole('region', { name: 'Conversation' })).toBeVisible();
  });

  test('a signed-out reader is asked to sign in, and finds the comment again', async ({ page }) => {
    const body = `Written before signing in ${Date.now()}`;
    await page.goto(`/stories/${PUBLIC_STORY_ID}`);
    await page.getByLabel('Write a comment').fill(body);
    await expect(page.getByRole('button', { name: 'Comment', exact: true })).toHaveCount(0);
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Sign in to comment' }).click();
    await expect(page).toHaveURL(new RegExp(`/login\\?redirect=.*${PUBLIC_STORY_ID}`));

    // Back without signing in: the text is in its box.
    await page.goBack();
    await expect(page.getByLabel('Write a comment')).toHaveValue(body);
    await page.getByRole('button', { name: 'Sign in to comment' }).click();
    await expect(page).toHaveURL(/\/login/);

    // The test session arrives with a reload, which only the saved draft survives.
    const login = await page.request.post('/v1/test-auth/login', {
      data: { userId: VERIFIED_MEMBER_ID },
    });
    expect(login.ok()).toBeTruthy();
    await page.reload();
    await expect(page).toHaveURL(new RegExp(`/stories/${PUBLIC_STORY_ID}$`), { timeout: 15_000 });
    await page.getByRole('button', { name: 'Resume' }).click();
    await expect(page.getByLabel('Write a comment')).toHaveValue(body);
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    const conversation = page.getByRole('region', { name: 'Conversation' });
    await expect(conversation.locator('article').getByText(body)).toBeVisible();
  });

  test('a story names its room and links to it', async ({ page }) => {
    await page.goto(`/stories/${PUBLIC_STORY_ID}`);
    await page.getByRole('link', { name: /^Room:/ }).click();
    await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]+$/);
  });

  test('an authenticated member posts a comment that survives a reload', async ({ page }) => {
    // A nonce per run: the in-memory server is reused across a local re-run, so
    // a fixed body would match an earlier run's comment and prove nothing.
    const body = `The appendix contradicts the summary here ${Date.now()}`;
    await loginAndReady(page, VERIFIED_MEMBER_ID);
    await page.goto(`/stories/${PUBLIC_STORY_ID}`);

    await page.getByRole('textbox', { name: 'Write a comment' }).fill(body);
    // `exact` so this never matches the "Comments" affordances on the page.
    await page.getByRole('button', { name: 'Comment', exact: true }).click();

    // Match the posted COMMENT, never the composer: `getByText` matches a
    // textarea by its value, so asserting on the body text alone is satisfied
    // by the text still sitting in the editor — a green test over a write that
    // never happened. Comments render as <article>; the story's own <article>
    // sits outside the conversation region and never carries this text.
    const posted = page.getByRole('article').filter({ hasText: body });
    await expect(posted).toHaveCount(1, { timeout: 15_000 });

    // The reload is the point: it re-reads the list from the BFF, so a cache
    // echo — or a write the server rejected after the UI had already moved
    // on — cannot satisfy this assertion.
    await page.reload();
    await expect(posted).toHaveCount(1, { timeout: 15_000 });
    await expect(posted).toBeVisible();
  });

  test('a member is told of a reply, opens it, and is told no more', async ({ page }) => {
    const nonce = Date.now();
    const write = async (body: string, parent?: string): Promise<string> => {
      const story = await (await page.request.get(`/v1/stories/${PUBLIC_STORY_ID}`)).json();
      const { token } = await (await page.request.get('/api/csrf-token')).json();
      const res = await page.request.post('/v1/contributions', {
        headers: { 'x-csrf-token': token },
        data: {
          type: 'comment',
          thread_id: story.thread_id,
          client_draft_id: `reply-${body}`,
          body,
          ...(parent === undefined ? {} : { parent_contribution_id: parent }),
        },
      });
      expect(res.status(), await res.text()).toBe(201);
      return (await res.json()).contribution.contribution_id;
    };
    await loginAndReady(page, VERIFIED_MEMBER_ID);
    const parent = await write(`Asked ${nonce}`);
    await loginAndReady(page, OTHER_VERIFIED_MEMBER_ID);
    await write(`Answered ${nonce}`, parent);

    await loginAndReady(page, VERIFIED_MEMBER_ID);
    const nav = page.getByRole('navigation', { name: 'Primary navigation' });
    await nav.getByRole('link', { name: 'Profile (new replies)' }).click();
    await page.getByRole('link', { name: /^Replies You have new replies/ }).click();
    await expect(page.getByRole('heading', { name: 'Replies', level: 1 })).toBeVisible();
    await expectAccessible(page);
    await page
      .getByRole('link', { name: /replied to you/ })
      .first()
      .click();
    await expect(page.getByRole('article', { name: 'Focused comment' })).toContainText(
      `Answered ${nonce}`,
    );
    await expect(nav.getByRole('link', { name: 'Profile', exact: true })).toBeVisible();
  });

  test('a member posts an image with a description, and it loads for a reader', async ({
    page,
  }) => {
    const description = `The gauge at low water ${Date.now()}`;
    await loginAndReady(page, VERIFIED_MEMBER_ID);
    await page.goto(`/stories/${PUBLIC_STORY_ID}`);

    await page.getByRole('button', { name: 'Add an image' }).first().click();
    await page.getByLabel('Image or GIF').setInputFiles({
      name: 'gauge.gif',
      mimeType: 'image/gif',
      // A real 1x1 GIF: the server reads the bytes, not the name.
      buffer: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
    });
    await page.getByLabel(/describe the image/i).fill(description);
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Comment', exact: true }).click();

    const image = page.getByRole('article').getByRole('img', { name: description });
    await expect(image).toHaveCount(1, { timeout: 15_000 });
    await page.reload();
    await image.scrollIntoViewIfNeeded();
    // Decoded, not merely present: a refused or missing file has no width.
    await expect
      .poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
  });
});

test.describe('another account on the same page', () => {
  // A service worker would ask for the feed itself, past the route below.
  test.use({ serviceWorkers: 'block' });

  test('a page that is still loading when another account takes over finishes loading', async ({
    page,
  }) => {
    await loginAndReady(page, VERIFIED_MEMBER_ID);
    await expect(page.getByRole('article').first()).toBeVisible();
    // The page asks for the feed, then learns whose session it is, and only then
    // would the feed have answered.
    const gate = () => {
      let open = () => {};
      const opened = new Promise<void>((resolve) => {
        open = resolve;
      });
      return { open, opened };
    };
    const asked = gate();
    const learned = gate();
    await page.route('**/v1/feed?*', async (route) => {
      asked.open();
      await learned.opened;
      await route.continue();
    });
    await page.route('**/v1/auth/status', async (route) => {
      await asked.opened;
      await route.continue();
    });
    await loginAndReady(page, OTHER_VERIFIED_MEMBER_ID);
    await page.waitForFunction(
      (id) => localStorage.getItem('licio:auth')?.includes(id) === true,
      OTHER_VERIFIED_MEMBER_ID,
    );
    learned.open();
    await expect(page.getByRole('article').first()).toBeVisible();
    await expect(page.locator('main div[aria-busy="true"]')).toHaveCount(0);
  });
});
