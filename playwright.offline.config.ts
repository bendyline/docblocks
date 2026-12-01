import { defineConfig, devices } from '@playwright/test';
import { e2eServer } from './scripts/e2e-server-ports.js';

/**
 * 5230 unless DOCBLOCKS_E2E_OFFLINE_PORT names a port the caller found free
 * (`npm run all` does), in which case this run always starts its own server.
 */
const preview = e2eServer('offline');

// Offline/PWA e2e. The service worker only exists in production builds
// (devOptions is disabled in the site's VitePWA config), so this config runs
// against `vite preview` over packages/site/dist. The default
// playwright.config.ts drives the dev server — where the SW never registers —
// and testIgnores offline.spec.ts for exactly that reason.
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/offline.spec.ts',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  // Separate output folder so a CI run cannot clobber the default suite's
  // playwright-report/ artifact.
  reporter: [['html', { outputFolder: 'playwright-report-offline', open: 'never' }]],
  use: {
    baseURL: preview.url,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    // CI's e2e job runs `npm run build` as its own step, and the canonical
    // gate sets DOCBLOCKS_E2E_PREBUILT after its own, so preview can start
    // directly. Locally the site build keeps `npm run test:e2e:offline`
    // self-contained (core/react must have been built at least once).
    command:
      process.env.CI || process.env.DOCBLOCKS_E2E_PREBUILT
        ? `npm run preview -w docblocks-site -- --port ${preview.port} --strictPort`
        : `npm run build -w docblocks-site && npm run preview -w docblocks-site -- --port ${preview.port} --strictPort`,
    url: preview.url,
    reuseExistingServer: preview.reuseExistingServer,
    timeout: 300_000,
  },
});
