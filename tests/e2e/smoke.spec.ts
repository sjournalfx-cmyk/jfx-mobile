import { expect, test } from '@playwright/test';

/**
 * Boot smoke test: the app must render something real (auth gate, loader
 * resolving into UI, or landing) without hitting the ErrorBoundary crash
 * screen or throwing uncaught page errors. Authenticated flows are
 * covered by the jsdom component tests; this guards the entrypoint,
 * chunk loading, and WASM init gating in a real browser.
 */
test('app boots without crashing', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  await page.goto('/');
  await expect(page).toHaveTitle(/JFX-JOURNAL/i);

  const root = page.locator('#root');
  await expect(root).not.toBeEmpty();
  await expect(root).not.toContainText('Something went wrong');

  // Something user-visible beyond the boot loader within the timeout:
  // landing copy, a sign-in form, or the journal shell.
  await expect(root).toContainText(/sign|log in|journal|dashboard|trading/i);

  expect(pageErrors, `uncaught page errors:\n${pageErrors.join('\n')}`).toEqual([]);
});
