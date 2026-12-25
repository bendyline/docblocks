import { defineConfig, devices } from '@playwright/test';
import type { NetworkChangeRetryOptions } from './e2e/helpers/network-change-retry.js';
import { e2eServer } from './scripts/e2e-server-ports.js';

/**
 * 5220 unless DOCBLOCKS_E2E_SITE_PORT names a port the caller found free
 * (`npm run all` does), in which case this run always starts its own server.
 */
const site = e2eServer('site');

/** Specs that run on the touch-emulating device projects instead of chromium. */
const ADAPTIVE_SPECS = /adaptive-.*\.spec\.ts/;

/**
 * Suites with their own config: offline needs a production preview server and
 * cross-browser drives firefox/webkit.
 */
const ROOT_TEST_IGNORE = ['**/offline.spec.ts', '**/cross-browser.spec.ts'];

export default defineConfig<NetworkChangeRetryOptions>({
  testDir: './e2e',
  // The offline/PWA spec needs a production build (the service worker never
  // registers on the dev server this config starts) — it runs from
  // playwright.offline.config.ts via `npm run test:e2e:offline`.
  testIgnore: ROOT_TEST_IGNORE,
  // Site tests exercise a first-run IndexedDB workspace at one origin. Keep
  // them serialized so startup, seeding, and mutation assertions are not
  // competing for browser/storage resources on high-core developer machines.
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // A deterministic harness should fail on the first run. Retries previously
  // hid readiness races locally and made CI substantially slower on failures.
  // The one exception is a local test that a network change broke (a
  // USB-tethered phone dropping off the bus aborts localhost too) or that the
  // Mac slept through: it gets one retry, and the fixture refuses a retry after
  // any other failure. See e2e/helpers/network-change-retry.ts.
  retries: process.env.CI ? 0 : 1,
  workers: 1,
  reporter: [['html', { open: 'never' }]],
  // Allow the first Windows dev-server request to transform the full editor
  // graph. Per-action assertions retain their tighter explicit timeouts.
  timeout: 90_000,
  use: {
    baseURL: site.url,
    networkChangeRetriesOnly: true,
    trace: 'on-first-retry',
    // With no retries the trace above never records, so a CI failure would
    // otherwise leave nothing showing the page. Costs nothing on a pass;
    // lands in test-results/, which CI uploads.
    screenshot: process.env.CI ? 'only-on-failure' : 'off',
  },
  // Device projects are added here rather than behind a new `test:e2e:*`
  // script: scripts/check-assurance-contract.ts pins the exact suite list in
  // two places, so a new script means editing the contract for no added
  // coverage.
  // `ADAPTIVE_SPECS` keeps the 1200-line app.spec.ts off the device projects
  // and keeps the desktop project off the touch-only assertions.
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      // A project-level testIgnore REPLACES the top-level one rather than
      // adding to it, so the suites excluded above must be repeated here or
      // they silently start running on this project.
      testIgnore: [...ROOT_TEST_IGNORE, ADAPTIVE_SPECS],
    },
    // 390x664 webkit, hasTouch + isMobile: the closest CI-runnable proxy for
    // iOS Safari and, later, the Capacitor WKWebView.
    {
      name: 'iphone-13',
      use: { ...devices['iPhone 13'] },
      testMatch: ADAPTIVE_SPECS,
    },
    // 412x839 chromium: stands in for the Android WebView.
    {
      name: 'pixel-7',
      use: { ...devices['Pixel 7'] },
      testMatch: ADAPTIVE_SPECS,
    },
    // 834x1194 — above the 800px split floor but a touch device, so the
    // overlay drawer rather than a cramped split.
    {
      name: 'ipad-portrait',
      use: { ...devices['iPad Pro 11'] },
      testMatch: ADAPTIVE_SPECS,
    },
    // 1194x834 — expanded, so a real split-pane tablet experience.
    {
      name: 'ipad-landscape',
      use: { ...devices['iPad Pro 11 landscape'] },
      testMatch: ADAPTIVE_SPECS,
    },
  ],
  webServer: {
    // CI builds upstream packages as a separate step before e2e runs, so we
    // can skip the build here and start the dev server directly. Locally the
    // build keeps things self-contained so `npm run test:e2e` just works.
    // `npm run all` (scripts/run-canonical-gate.ts) sets DOCBLOCKS_E2E_PREBUILT
    // on every step after its own build, so it never pays for a second one.
    command:
      process.env.CI || process.env.DOCBLOCKS_E2E_PREBUILT
        ? `npm run dev -w docblocks-site -- --port ${site.port} --strictPort`
        : `npm run build && npm run dev -w docblocks-site -- --port ${site.port} --strictPort`,
    url: site.url,
    reuseExistingServer: site.reuseExistingServer,
    // A local build of every package, site PWA and mobile included, takes
    // about five minutes on an idle Windows machine and longer under load; the
    // dev server itself is ready in seconds.
    timeout: process.env.CI || process.env.DOCBLOCKS_E2E_PREBUILT ? 180_000 : 600_000,
  },
});
