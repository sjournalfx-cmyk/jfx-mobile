import { defineConfig, devices } from '@playwright/test';

/**
 * Minimal e2e smoke setup: boots the Vite dev server (same entrypoint as
 * local dev, .env-backed Supabase config) and drives headless Chromium.
 * Run with `npm run e2e` (install browsers once:
 * `npx playwright install chromium-headless-shell`).
 */
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:3000',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    command: 'npm run dev',
    url: 'http://127.0.0.1:3000',
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
