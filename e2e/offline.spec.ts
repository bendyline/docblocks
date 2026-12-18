import type { Page } from '@playwright/test';
import { expect, test } from './helpers/test.js';
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Runs under playwright.offline.config.ts (vite preview over a production
// build) — the only environment where the service worker exists. See that
// config's header comment.

async function expectControllingWorker(
  page: Page,
  scriptPath: string,
  timeout: number,
): Promise<void> {
  await expect
    .poll(
      () => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? 'uncontrolled'),
      {
        message: `expected ${scriptPath} to control the page`,
        timeout,
      },
    )
    .toContain(scriptPath);
}

/**
 * Track the page's requests so a test can wait for a quiet period. Attach it
 * before the navigation whose requests matter, so none are missed.
 */
function trackRequests(page: Page): {
  waitForQuiet: (quietMs: number, timeout: number) => Promise<void>;
  dispose: () => void;
} {
  let inFlight = 0;
  let lastActivity = Date.now();
  const started = (): void => {
    inFlight += 1;
    lastActivity = Date.now();
  };
  const ended = (): void => {
    inFlight = Math.max(0, inFlight - 1);
    lastActivity = Date.now();
  };
  page.on('request', started);
  page.on('requestfinished', ended);
  page.on('requestfailed', ended);
  return {
    waitForQuiet: (quietMs, timeout) =>
      expect
        .poll(() => inFlight === 0 && Date.now() - lastActivity >= quietMs, {
          message: `expected ${quietMs}ms without page requests`,
          timeout,
          intervals: [100],
        })
        .toBe(true),
    dispose: () => {
      page.off('request', started);
      page.off('requestfinished', ended);
      page.off('requestfailed', ended);
    },
  };
}

test.describe('DocBlocks offline (PWA)', () => {
  const legacyRegistrationPageName = 'legacy-worker-registration.fixture.html';
  const legacyWorkerName = 'legacy-navigation-worker.fixture.js';
  const legacyRegistrationPageSource = path.join(
    process.cwd(),
    'e2e',
    'fixtures',
    'legacy-worker-registration.html',
  );
  const legacyRegistrationPageDestination = path.join(
    process.cwd(),
    'packages',
    'site',
    'dist',
    legacyRegistrationPageName,
  );
  const legacyWorkerSource = path.join(
    process.cwd(),
    'e2e',
    'fixtures',
    'legacy-navigation-worker.js',
  );
  const legacyWorkerDestination = path.join(
    process.cwd(),
    'packages',
    'site',
    'dist',
    legacyWorkerName,
  );
  const serviceWorkerPath = path.join(process.cwd(), 'packages', 'site', 'dist', 'sw.js');

  test.beforeAll(async () => {
    await Promise.all([
      copyFile(legacyRegistrationPageSource, legacyRegistrationPageDestination),
      copyFile(legacyWorkerSource, legacyWorkerDestination),
    ]);
  });

  test.afterAll(async () => {
    await Promise.all([
      rm(legacyRegistrationPageDestination, { force: true }),
      rm(legacyWorkerDestination, { force: true }),
    ]);
  });

  test('automatically migrates clients controlled by the legacy catch-all worker', async ({
    page,
  }) => {
    // Replacing the legacy worker also performs the full ~89 MiB production
    // precache before activation. Match the cold-install budget used by the
    // end-to-end offline test below, especially for slower Windows runners.
    test.setTimeout(180_000);
    // Static product pages intentionally deny workers through CSP. Use a
    // same-origin, test-only page that grants only worker loading so the
    // historical worker can be installed without weakening production pages.
    await page.goto(`/${legacyRegistrationPageName}`);
    await page.evaluate(async (scriptName) => {
      await caches.delete('docblocks-pwa-migrations');
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((registration) => registration.unregister()));
      await navigator.serviceWorker.register(`/${scriptName}`, { scope: '/' });
      await navigator.serviceWorker.ready;
    }, legacyWorkerName);
    await expectControllingWorker(page, `/${legacyWorkerName}`, 30_000);

    // The legacy worker turns this static route into the editor shell. Loading
    // that shell registers the corrected worker, whose one-time migration
    // hook skips waiting and claims this client.
    await page.goto('/desktop/');
    await expect(page.locator('.db-shell')).toBeVisible({ timeout: 20_000 });
    await expectControllingWorker(page, '/sw.js', 120_000);

    await page.goto('/desktop/');
    // The hero line is shared with other product pages; the title is this one's.
    await expect(page.locator('.hero-product')).toHaveText('Turn notes into next steps.');
    await expect(page).toHaveTitle(/^DocBlocks Desktop\b/);
    await expect(page.locator('.db-shell')).toHaveCount(0);
  });

  test('keeps a first-install cache failure unobtrusive and retries without reloading', async ({
    page,
    context,
    baseURL,
  }, testInfo) => {
    test.setTimeout(120_000);
    const origin = new URL(baseURL ?? '').origin;
    await page.addInitScript(() => {
      const key = 'docblocks-pwa-retry-loads';
      sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key) ?? '0') + 1));
    });
    const devtools = await context.newCDPSession(page);
    await devtools.send('Storage.overrideQuotaForOrigin', {
      origin,
      // Enough for normal IndexedDB startup, deliberately below the checked
      // ~80 MiB application precache (including the two harper proofing
      // binaries).
      quotaSize: 4 * 1024 * 1024,
    });
    try {
      await page.goto('/');
      await expect(page.locator('.db-shell')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.db-pwa-offline-unavailable')).toHaveText('Offline unavailable', {
        timeout: 45_000,
      });
      await expect(page.locator('.db-pwa-install-error')).toHaveCount(0);
      const tour = page.getByRole('button', { name: 'Tour the welcome document' });
      if (await tour.isVisible()) await tour.click();
      await page.screenshot({ path: testInfo.outputPath('offline-retry.png') });
      await devtools.send('Storage.overrideQuotaForOrigin', { origin });
      await page.getByRole('button', { name: 'Offline unavailable. Retry offline setup' }).click();
      await expectControllingWorker(page, '/sw.js', 45_000);
      await expect(page.locator('.db-pwa-offline-unavailable')).toHaveCount(0);
      expect(await page.evaluate(() => sessionStorage.getItem('docblocks-pwa-retry-loads'))).toBe(
        '1',
      );
    } finally {
      await devtools.detach();
    }
  });

  test('reloads an uncontrolled hard-refresh client after applying an update', async ({
    page,
    context,
  }) => {
    test.setTimeout(180_000);

    await page.goto('/');
    await expect(page.locator('.db-shell')).toBeVisible({ timeout: 15_000 });
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await expectControllingWorker(page, '/sw.js', 120_000);

    const originalServiceWorker = await readFile(serviceWorkerPath, 'utf8');
    const updatedServiceWorker = `${originalServiceWorker}\n// PWA update E2E ${Date.now()}\n`;
    await writeFile(serviceWorkerPath, updatedServiceWorker, 'utf8');

    try {
      await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        await registration.update();
      });

      await expect(page.getByText('Update available', { exact: true })).toBeVisible({
        timeout: 120_000,
      });

      // Shift-reload bypasses the service worker and leaves the resulting page
      // uncontrolled. Masking `controller` before the app registers exercises
      // the same Workbox branch deterministically: its `controlling` event is
      // not classified as an update, so vite-plugin-pwa will not reload for us.
      await context.addInitScript(() => {
        Object.defineProperty(navigator.serviceWorker, 'controller', {
          configurable: true,
          get: () => null,
        });
        const key = 'docblocks-pwa-update-e2e-loads';
        const loads = Number(sessionStorage.getItem(key) ?? '0');
        sessionStorage.setItem(key, String(loads + 1));
      });
      const requests = trackRequests(page);
      await page.reload();
      await expect(page.locator('.db-shell')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText('Update available', { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();

      // Apply the update from a settled page. skipWaiting() asks Chromium to
      // stop the old worker as soon as it is idle; a lazy chunk or proofing
      // binary that reaches the old worker inside that window restarts it
      // without the request, and with DevTools attached (as under Playwright)
      // the new worker then stays waiting for up to five minutes. Proofing's
      // harper binaries are the last lazy load on this page.
      await expect(page.locator('.squisq-proof-status')).toHaveText(/^(✓ Proofing|\d+ issues?)$/, {
        timeout: 60_000,
      });
      await requests.waitForQuiet(1_000, 30_000);
      requests.dispose();

      const loadCountBeforeApply = await page.evaluate(() =>
        Number(sessionStorage.getItem('docblocks-pwa-update-e2e-loads') ?? '0'),
      );
      await page.getByText('Update available', { exact: true }).click();
      await page.getByRole('button', { name: 'Reload', exact: true }).click();

      await expect
        .poll(
          () =>
            page.evaluate(() =>
              Number(sessionStorage.getItem('docblocks-pwa-update-e2e-loads') ?? '0'),
            ),
          {
            message: 'expected the activated worker to trigger a real page reload',
            timeout: 30_000,
          },
        )
        .toBe(loadCountBeforeApply + 1);
      await expect(page.locator('.db-shell')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText('Update available', { exact: true })).toHaveCount(0);
    } finally {
      await writeFile(serviceWorkerPath, originalServiceWorker, 'utf8');
    }
  });

  test('precaches the full app and works offline end-to-end', async ({ page, context }) => {
    // The first visit downloads the whole ~89 MB precache in the background.
    test.setTimeout(180_000);

    await page.goto('/');
    await expect(page.locator('.db-shell')).toBeVisible({ timeout: 10_000 });

    // `ready` resolves after activation; precaching happens during install,
    // so this also means the full precache completed.
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });

    // Fresh installs must be controlled before any reload. A reload before
    // this assertion masked first-visit readiness problems in earlier reviews.
    await expectControllingWorker(page, '/sw.js', 10_000);

    // Precache completeness: `maximumFileSizeToCacheInBytes` silently drops
    // anything above its cap, so assert the families most at risk — the 6 MB
    // Monaco ts.worker, the two ~15 MB harper proofing binaries, and theme
    // fonts — actually made it in.
    const precachedUrls = await page.evaluate(async () => {
      const names = await caches.keys();
      const precacheName = names.find((name) => name.includes('precache'));
      if (!precacheName) return [];
      const cache = await caches.open(precacheName);
      const keys = await cache.keys();
      return keys.map((request) => request.url);
    });
    expect(precachedUrls.length).toBeGreaterThan(50);
    expect(precachedUrls.some((url) => /ts\.worker/.test(url))).toBeTruthy();
    expect(precachedUrls.some((url) => /fonts\/.+\.woff2/.test(url))).toBeTruthy();
    // The GPL-2.0 ffmpeg.wasm core is no longer distributed by any surface.
    // Precaching it again would mean it had returned to the build.
    expect(precachedUrls.some((url) => /ffmpeg-core/.test(url))).toBeFalsy();
    // Both harper binaries: the engine derives the slim sibling from the full
    // one's URL and loads the pair, so precaching only the full binary leaves
    // proofing reaching the network on a cold offline start.
    expect(
      precachedUrls.some((url) => new URL(url).pathname.endsWith('/harper/harper_wasm_bg.wasm')),
    ).toBeTruthy();
    expect(
      precachedUrls.some((url) =>
        new URL(url).pathname.endsWith('/harper/harper_wasm_slim_bg.wasm'),
      ),
    ).toBeTruthy();
    // Media edits (audio cleanup) render in a worker, and RNNoise ships beside
    // it as its own WASM (Squisq's rnnoiseWasmPlugin); without both, cleanup
    // would need the network on a plane.
    expect(precachedUrls.some((url) => /mediaEdit\.worker/.test(url))).toBeTruthy();
    expect(
      precachedUrls.some((url) => /\/assets\/rnnoise-[\w-]+\.wasm$/.test(new URL(url).pathname)),
    ).toBeTruthy();
    // Squisq's export fonts are fetched files since squisq-formats 2.8.30:
    // the ~10 MB CJK face is the largest (closest to the per-file cap), and
    // the Font Awesome faces are .otf, an extension the precache glob must
    // name. Without them a Chinese PDF or an icon in a Word export needs the
    // network.
    expect(
      precachedUrls.some((url) =>
        /\/assets\/NotoSansSC-Regular-[\w-]+\.ttf$/.test(new URL(url).pathname),
      ),
    ).toBeTruthy();
    expect(
      precachedUrls.some((url) =>
        /\/assets\/fa-solid-900-[\w-]+\.otf$/.test(new URL(url).pathname),
      ),
    ).toBeTruthy();
    // Both hull-D marks: the boot splash and app menu pick one by color scheme.
    for (const mark of ['docblocks-mark.svg', 'docblocks-mark-dark.svg']) {
      expect(
        precachedUrls.some((url) => new URL(url).pathname === `/_res/siteimages/${mark}`),
      ).toBeTruthy();
    }

    // The one-time legacy-route migration claims a fresh installation. A
    // reload remains useful here to exercise a cold controlled navigation;
    // later releases still use the normal prompt-based update lifecycle.
    await page.reload();
    await expect(page.locator('.db-shell')).toBeVisible({ timeout: 10_000 });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

    // Static product and crawl routes are precached as their own resources;
    // the root-only navigation fallback must never replace them with the app.
    const robotsPage = await context.newPage();
    await robotsPage.goto('/robots.txt');
    await expect(robotsPage.locator('body')).toContainText(
      'Sitemap: https://docblocks.com/sitemap.xml',
    );
    await robotsPage.close();

    const desktopPage = await context.newPage();
    await desktopPage.goto('/desktop/');
    await expect(desktopPage.locator('.hero-product')).toHaveText('Turn notes into next steps.');
    await expect(desktopPage).toHaveTitle(/^DocBlocks Desktop\b/);
    await desktopPage.close();

    // Cold start while offline: navigation falls back to the precached
    // index.html and every asset serves from the cache.
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('.db-shell')).toBeVisible({ timeout: 15_000 });
    expect(await page.evaluate(() => globalThis.crossOriginIsolated)).toBe(false);

    // Edit and save offline — documents live in IndexedDB, which needs no
    // network. The welcome gateway only shows on a fresh session, so click
    // through it if present.
    const gatewayCta = page.locator('.db-welcome-gateway-cta');
    if (await gatewayCta.isVisible().catch(() => false)) {
      await gatewayCta.click();
    }
    const editor = page.locator('[contenteditable="true"]').first();
    await expect(editor).toBeVisible({ timeout: 15_000 });
    const shell = page.locator('.db-shell');
    await expect(shell).toHaveAttribute('data-document-status', 'saved');
    const editBecameDirty = page
      .locator('.db-shell:not([data-document-status="saved"])')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('Offline note from the e2e suite. ');
    await expect(editor).toContainText('Offline note from the e2e suite.');
    await editBecameDirty;
    await expect(shell).toHaveAttribute('data-document-status', 'saved', { timeout: 10_000 });

    // Still offline: a full reload must bring the edit back from IndexedDB.
    await page.reload();
    await expect(page.locator('.db-shell')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[contenteditable="true"]').first()).toContainText(
      'Offline note from the e2e suite.',
      { timeout: 15_000 },
    );
  });
});
