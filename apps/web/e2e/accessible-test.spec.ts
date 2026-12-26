// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The accessibility check every suite inherits, checked: a page with a known
// violation must fail the test that loaded it, whichever way the test leaves it.
import type { Page } from '@playwright/test';
import { expect, test } from './accessible-test.js';

/** Open the workbench and add a button that has no name. */
async function openWithViolation(page: Page): Promise<void> {
  await page.goto('/styleguide');
  await expect(page.getByRole('heading', { level: 1, name: 'Component workbench' })).toBeVisible();
  await page.locator('main').evaluate((main) => {
    const button = document.createElement('button');
    button.id = 'nameless';
    main.append(button);
  });
}

test.describe('the inherited accessibility check', () => {
  test('refuses to leave a page that has a violation', async ({ page }) => {
    await openWithViolation(page);
    await expect(page.goto('/')).rejects.toThrow(/button-name/);
    await expect(page.reload()).rejects.toThrow(/button-name/);
    await page.locator('#nameless').evaluate((button) => button.remove());
  });

  test('fails a test that ends on a page that has a violation', async ({ page }) => {
    // The test above shows that these steps work, so the one thing left to fail
    // here is the check that runs when the test ends.
    test.fail();
    await openWithViolation(page);
  });
});
