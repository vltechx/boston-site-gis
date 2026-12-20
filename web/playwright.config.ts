// Playwright, used to make the README images (docs/images/): `bun run screenshots`.
//
// The "docs" project exists only when SCREENSHOTS is set, so a plain `playwright test` never
// makes images. The script is named screenshots.docs.ts, not *.spec.ts or *.test.ts, so neither
// Playwright's nor Bun's default test patterns pick it up either.
//
// It drives the dev servers you already run (it starts none): Postgres, the API
// (`bun run dev` in server/) and Vite (`bun run dev` in web/), which reads the Mapbox token
// from web/.env.local. e2e/preflight.ts checks all of that first.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/preflight.ts',
  timeout: 180_000,
  retries: 0,
  workers: 1, // one image at a time: both load the same map tiles and API queries
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:5173',
    // Uses your installed Google Chrome, so no browser download is needed. Without Chrome:
    // `bunx playwright install chromium`, then run with E2E_BROWSER_CHANNEL=chromium.
    channel: process.env.E2E_BROWSER_CHANNEL ?? 'chrome',
    // Off on purpose: Mapbox tile URLs carry the access token, and traces and videos would
    // store them in test-results/.
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: process.env.SCREENSHOTS ? [{ name: 'docs', testMatch: 'screenshots.docs.ts' }] : [],
});
