// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A shared story link, over the real API and the built page (SPEC §19.4).
import { expect, test } from './accessible-test.js';

const STORY = '/stories/5f5e1000-0000-4000-8000-000000000001';
const IN_ROOM_STORY = '/stories/5f5e1000-0000-4000-8000-000000000006';
const NO_STORY = '/stories/5f5e1000-0000-4000-8000-00000000ffff';
const HEADLINE = 'Regional water board publishes the full testing dataset';

test('the document carries the headline of a public story only', async ({ request }) => {
  const read = async (path: string) => (await request.get(path)).text();
  expect(await read(STORY)).toContain(`<meta property="og:title" content="${HEADLINE}" />`);
  expect(await read(`${STORY}/comments?root=x`)).toContain('og:title');
  // A story kept in its room answers like an address that leads nowhere.
  const plain = await read(NO_STORY);
  expect(plain).toContain('<title>Licio</title>');
  expect(await read(IN_ROOM_STORY)).toBe(plain);
});

test.describe('to a reader who has not said they are 18', () => {
  test.use({ storageState: { cookies: [], origins: [] }, serviceWorkers: 'block' });

  test('the link shows the headline as the tab title, and the question', async ({ page }) => {
    const asked: string[] = [];
    page.on('request', (request) => asked.push(new URL(request.url()).pathname));
    await page.goto(STORY);
    await expect(page.getByRole('heading', { name: 'Licio is for adults' })).toBeVisible();
    await expect(page).toHaveTitle(`${HEADLINE} · Licio`);
    await expect(page.locator('body')).not.toContainText(HEADLINE);
    await page.waitForLoadState('networkidle');
    expect(asked.filter((path) => path.startsWith('/v1/stories'))).toEqual([]);

    await page.getByRole('button', { name: 'I am 18 or older' }).click();
    await expect(page.getByRole('heading', { level: 1, name: HEADLINE })).toBeVisible();
    await expect(page).toHaveTitle(`${HEADLINE} · Licio`);
  });
});

test('the tab is named after the page', async ({ page }) => {
  await page.goto(STORY);
  await expect(page.getByRole('heading', { level: 1, name: HEADLINE })).toBeVisible();
  await expect(page).toHaveTitle(`${HEADLINE} · Licio`);
  await page.getByRole('link', { name: 'Rooms', exact: true }).first().click();
  await expect(page).toHaveTitle('Rooms · Licio');
  await page.goBack();
  await expect(page).toHaveTitle(`${HEADLINE} · Licio`);
});
