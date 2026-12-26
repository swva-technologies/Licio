// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The first-entry 18+ gate (SPEC §19.4) against the production build.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// A browser that has never been asked, and no service worker to answer for the
// network the first test watches.
test.use({ storageState: { cookies: [], origins: [] }, serviceWorkers: 'block' });

const DEEP_LINK = '/rooms';
const QUESTION = 'Licio is for adults';

test('asks before any content is requested, on a shared link too', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname));
  await page.goto(DEEP_LINK);
  await expect(page.getByRole('heading', { name: QUESTION })).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  expect(requested.filter((path) => /^\/v1\/(feed|stories|rooms|search)/.test(path))).toEqual([]);

  // Answering opens the page the link pointed at, and the rooms are now asked for.
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await expect(page.getByRole('navigation').first()).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${DEEP_LINK}$`));
  await expect.poll(() => requested.some((path) => path.startsWith('/v1/rooms'))).toBe(true);
});

test('asks once per browser', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await expect(page.getByRole('navigation').first()).toBeVisible();
  await page.reload();
  await expect(page.getByRole('navigation').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: QUESTION })).toHaveCount(0);
});

test('keeps a reader under 18 out, and does not remember the answer', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'I am under 18' }).click();
  await expect(page.getByRole('heading', { name: 'You can’t use Licio yet' })).toBeFocused();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('licio:adult'))).toBeNull();
  await page.reload();
  await expect(page.getByRole('heading', { name: QUESTION })).toBeVisible();
});

test('passes WCAG 2.2 AA on both screens', async ({ page }) => {
  const scan = async () =>
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: QUESTION })).toBeVisible();
  expect(await scan()).toEqual([]);
  await page.getByRole('button', { name: 'I am under 18' }).click();
  expect(await scan()).toEqual([]);
});
