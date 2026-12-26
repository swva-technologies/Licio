// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, expectAccessible, test } from './accessible-test.js';

test.describe('smoke', () => {
  test('loads the application', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/Licio/);
  });

  test('passes WCAG 2.2 AA accessibility checks', async ({ page }) => {
    await page.goto('/');
    await expectAccessible(page);
  });
});
