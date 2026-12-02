import type { Locator, Page } from '@playwright/test';
import { MONACO_COLD_LOAD_TIMEOUT } from './helpers/editor-regression.js';
import { expect, test } from './helpers/test.js';
import { welcomeDocumentContent } from '../packages/react/src/DocBlocksShell/welcome-document.js';

/**
 * The differences between two versions, on a touch screen. Monaco scrolls its
 * own view by imitating touch scrolling, which stops dead after a moment and
 * holds off the device's own. Here the box around the diff scrolls it
 * instead. Runs on the touch-emulating device projects in playwright.config.ts.
 */

/** Open the welcome document, which every fresh context starts with. */
async function openWelcomeDocument(page: Page): Promise<void> {
  await page.goto('/');
  const tour = page.getByRole('button', { name: 'Tour the welcome document' });
  const startWriting = page.locator('.db-welcome-gateway-cta');
  await expect(tour.or(startWriting).first()).toBeVisible({ timeout: 30_000 });
  await ((await tour.count()) > 0 ? tour : startWriting).click();
  await expect(page.locator('.squisq-toolbar')).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('docblocks:lastState')))
    .not.toBeNull();
  // Let proofing finish loading its engine: reloading in the middle cancels
  // the download, and WebKit reports each cancelled fetch as an error.
  await expect(page.locator('.squisq-proof-status')).toHaveText(/^(✓ Proofing|\d+ issues?)$/u, {
    timeout: 60_000,
  });
}

/**
 * Leave a recovered draft of the open document, as a session that ended
 * before saving would, so the next load asks which version to keep.
 */
async function leaveRecoveredDraft(page: Page, draft: string): Promise<void> {
  await page.evaluate((draft) => {
    const state = JSON.parse(localStorage.getItem('docblocks:lastState')!);
    const targetKey = `${state.workspaceId}:${state.filePath.replace(/^\/+/, '')}`;
    const now = Date.now();
    localStorage.setItem(
      'docblocks:document-recovery:v1',
      JSON.stringify({
        schemaVersion: 1,
        records: [
          {
            targetKey,
            generation: 2,
            revision: 4,
            content: draft,
            persistedContent: '# Earlier baseline',
            createdAt: now - 3_600_000,
            updatedAt: now - 3_600_000,
          },
        ],
      }),
    );
  }, draft);
}

/** A finger drawn up the screen, through Chromium's own input pipeline. */
async function swipeUp(page: Page, target: Locator, distance: number): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error('nothing to swipe');
  const x = box.x + box.width / 2;
  const from = box.y + box.height * 0.75;
  const cdp = await page.context().newCDPSession(page);
  const STEPS = 12;
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x, y: from, id: 1 }],
  });
  for (let step = 1; step <= STEPS; step++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: from - (distance * step) / STEPS, id: 1 }],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test.describe('comparing versions on a touch screen', () => {
  test.skip(({ isMobile }) => isMobile !== true, 'touch-emulating projects only');

  test('scrolls the differences as the device scrolls', async ({ page, browserName }) => {
    await openWelcomeDocument(page);
    const saved = welcomeDocumentContent({ browserStorage: true, desktopApp: false });
    const draft = saved
      .replace('# Welcome to DocBlocks', '# Welcome back to DocBlocks')
      .replace('for everything else.', 'for everything else, whenever you like.');
    expect(draft).not.toBe(saved);
    await leaveRecoveredDraft(page, draft);
    await page.reload();

    const resolve = page.getByRole('button', { name: 'Resolve', exact: true });
    await expect(resolve).toBeVisible({ timeout: 30_000 });
    await resolve.tap();
    // The dialog is its own lazy chunk around Monaco's diff editor, whose first
    // load on the dev server can outlast the default wait under a loaded
    // machine: the burn-in caught it still showing "Loading version comparison…".
    const dialog = page.getByRole('dialog', { name: 'Compare document versions' });
    await expect(dialog).toBeVisible({ timeout: MONACO_COLD_LOAD_TIMEOUT });
    // A phone opens on the differences; a tablet shows every pane at once.
    const changesTab = dialog.getByRole('tab', { name: 'Changes' });
    if (await changesTab.isVisible()) await changesTab.tap();
    const differences = dialog.getByRole('region', { name: 'Differences' });
    await expect(differences).toBeVisible();
    // The whole document, so there is a long way to scroll.
    await dialog.getByRole('combobox', { name: 'View' }).selectOption('inline');

    // The box around the diff scrolls it, not Monaco. It mounts only once
    // Monaco has loaded ("Loading diff…" until then), so it waits as long.
    const box = differences.locator('.db-git-diff-host');
    await expect(box).toHaveClass(/\bdb-git-diff-host--scrolls\b/, {
      timeout: MONACO_COLD_LOAD_TIMEOUT,
    });
    await expect(differences).toContainText('There is no account to create.', {
      timeout: MONACO_COLD_LOAD_TIMEOUT,
    });
    // The box and the editor in one read: the editor follows Monaco's content
    // height, which keeps growing while Monaco lays the diff out, so two
    // separate reads could straddle a step (1969px, then 2121px).
    const measure = () =>
      box.evaluate((element) => ({
        client: element.clientHeight,
        scroll: element.scrollHeight,
        editor: Math.round(
          element.querySelector('.db-git-diff-editor')?.getBoundingClientRect().height ?? 0,
        ),
        viewport: window.innerHeight,
      }));

    // The editor is the whole diff's height; the box stays its own size, a
    // window onto the diff no taller than the screen. Wait for that end state
    // rather than checking one read: the box's scroll height equals the
    // editor's at every step of Monaco's layout, so it cannot say when Monaco
    // is done. A wide dialog once let the panes grow to the longest version
    // (an 1,800px box on a landscape iPad), and the box scrolled only the
    // little the diff ran past it, when the diff happened to run past it.
    await expect
      .poll(async () => {
        const { client, scroll, editor, viewport } = await measure();
        return {
          boxed: client > 100 && client < viewport,
          scrolls: scroll > client + 200,
          editorIsDiff: editor === scroll,
        };
      })
      .toEqual({ boxed: true, scrolls: true, editorIsDiff: true });

    // WebKit takes no synthetic touch drags; Chromium does, through the same
    // path a finger takes. Monaco, given the touch, would cancel the scroll.
    if (browserName === 'chromium') {
      await swipeUp(page, box, 240);
      await expect.poll(() => box.evaluate((element) => element.scrollTop)).toBeGreaterThan(120);
    }
  });
});
