// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The `test` every end-to-end suite uses in place of Playwright's own.  It
// checks each page a test loads for accessibility, so no suite has to remember
// to: `scripts/e2e-accessibility.test.ts` fails when one imports Playwright's
// `test` instead.
//
// A page is judged in the state the test leaves it in — just before the next
// `goto` or `reload` replaces it, and when the test ends — because that is when
// it holds the content the test was about and not a loading skeleton.  A page
// whose data is still loading when the test moves on is judged as it stands: a
// reader meets that state too.  A page React has not drawn yet is waited for,
// because an empty document has no violations and passes for nothing.
//
// Pages in a context the test opened itself (`browser.newContext()`) are outside
// the fixture; those suites call `expectAccessible` on each one.
import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';

/** WCAG 2.2 AA in full.  axe tags a rule with the version that INTRODUCED it, so
 *  leaving out `wcag21aa` would silently skip the rules 2.1 added. */
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'];

/**
 * Wait for finite CSS transitions and animations to end, so that axe reads the
 * settled colours: a frame in the middle of a theme change pairs the new text
 * with the old background and reports a contrast failure nobody sees.  Perpetual
 * animations (the skeleton pulse, spinners) never end and are left out.
 */
async function settleAnimations(page: Page): Promise<void> {
  // Two frames let a change made just now register its transitions: one for the
  // component that starts its fade on the next frame, one for the fade itself.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .filter(
        (animation) =>
          animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY,
      )
      .every((animation) => animation.playState === 'finished'),
  );
}

/** Fail on any WCAG 2.2 AA violation in the page as it stands. */
export async function expectAccessible(page: Page) {
  await page.waitForFunction(() => document.querySelector('main')?.firstElementChild != null);
  // Content that arrives during the check fades in under it, so wait for the
  // page's own "still loading" mark to go first.
  await page.waitForFunction(() => document.querySelector('main div[aria-busy="true"]') === null);
  await settleAnimations(page);
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations, `accessibility violations on ${page.url()}`).toEqual([]);
  return results;
}

export const test = base.extend({
  page: async ({ page }, use, testInfo) => {
    const checkLoadedPage = async (): Promise<void> => {
      if (page.isClosed() || page.url() === 'about:blank') return;
      // From its beginning, as it was loaded: wherever a test has scrolled to, the
      // bars that stay in place cover part of some control, which axe reports.
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await expectAccessible(page);
    };
    const goto = page.goto.bind(page);
    const reload = page.reload.bind(page);
    page.goto = async (...args) => {
      await checkLoadedPage();
      return goto(...args);
    };
    page.reload = async (...args) => {
      await checkLoadedPage();
      return reload(...args);
    };
    await use(page);
    // After a failure the page is in no state worth judging, and a second error
    // would only bury the first.
    if (testInfo.status === 'passed') await checkLoadedPage();
  },
});

export { expect };
