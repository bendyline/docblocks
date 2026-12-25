import type { Page } from '@playwright/test';
import { openInitializedSite } from './helpers/site.js';
import { expect, test } from './helpers/test.js';

/**
 * Voice notes on the site: record with pauses, Done makes a note in the
 * Unfiled drawer whose recording is its narration, Discard keeps nothing,
 * and a recording left by a reload is offered again. Chromium's fake
 * microphone stands in for a person talking. The site has no recognizer, so
 * the note's row says where it can be transcribed.
 */

test.use({
  viewport: { width: 1280, height: 900 },
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

function places(page: Page) {
  return page.getByRole('navigation', { name: 'Home and lists' });
}

function recorder(page: Page) {
  return page.getByRole('region', { name: 'Voice note' });
}

async function openRecorder(page: Page) {
  await places(page).getByRole('button', { name: 'Home' }).click();
  await page
    .getByRole('region', { name: 'Home' })
    .getByRole('button', { name: 'Voice note', exact: true })
    .click();
  await expect(recorder(page).getByRole('button', { name: 'Start recording' })).toBeVisible();
}

/** Seconds on the recorder's clock. */
async function clockSeconds(page: Page): Promise<number> {
  const text = await recorder(page).locator('.db-voice-clock').innerText();
  const parts = text.split(':').map(Number);
  return parts.reduce((total, part) => total * 60 + part, 0);
}

test('records with a pause and saves a note in Unfiled with its recording', async ({ page }) => {
  await openInitializedSite(page);
  await openRecorder(page);
  const page$ = recorder(page);
  // Chimes are on by default; the fake device plays them nowhere.
  await page$.getByRole('button', { name: 'Start recording' }).click();
  await expect(page$.getByRole('status').filter({ hasText: /^Recording$/ })).toBeVisible();
  await expect.poll(() => clockSeconds(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(1);

  await page$.getByRole('button', { name: 'Pause recording' }).click();
  await expect(page$.getByText('Paused', { exact: true })).toBeVisible();
  const paused = await clockSeconds(page);
  await page.waitForTimeout(1_200);
  // The clock stops while paused.
  expect(await clockSeconds(page)).toBe(paused);

  await page$.getByRole('button', { name: 'Resume recording' }).click();
  await expect(page$.getByRole('status').filter({ hasText: /^Recording$/ })).toBeVisible();
  await expect
    .poll(() => clockSeconds(page), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(paused + 1);

  await page$.getByRole('button', { name: 'Done', exact: true }).click();

  // The note opens: named for its time, in the Unfiled drawer.
  await expect
    .poll(() => decodeURIComponent(new URL(page.url()).hash), { timeout: 15_000 })
    .toMatch(/\/Unfiled\/Voice note \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.md$/);
  const tray = page.getByRole('region', { name: 'Document tray' });
  await expect(
    tray.getByRole('button', { name: /^Audio: voice-note-\d{8}-\d{6}\.(webm|m4a)$/ }),
  ).toBeVisible();
  const row = page.getByRole('region', { name: 'Voice note' });
  await expect(row).toContainText('Transcribe this note in the DocBlocks desktop or phone app');

  // Once a note has been saved, Home no longer offers the module.
  await places(page).getByRole('button', { name: 'Home' }).click();
  await expect(
    page.getByRole('region', { name: 'Home' }).getByRole('button', { name: 'Record a voice note' }),
  ).toHaveCount(0);
});

test('Discard keeps nothing, and leaving the page keeps recording', async ({ page }) => {
  await openInitializedSite(page);
  await openRecorder(page);
  const page$ = recorder(page);
  await page$.getByRole('button', { name: 'Start recording' }).click();
  await expect(page$.getByRole('status').filter({ hasText: /^Recording$/ })).toBeVisible();

  // Away from the page, a chip says a note is still recording and leads back.
  await places(page).getByRole('button', { name: 'Home' }).click();
  const chip = page.getByRole('button', {
    name: /^Voice note: Recording, \d+:\d{2}\. Show the recorder\.$/,
  });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toHaveCount(0);

  await page$.getByRole('button', { name: 'Discard this recording' }).click();
  // Past five seconds Discard asks first; before that it just discards.
  const confirm = page.getByRole('dialog', { name: 'Discard recording' });
  if (await confirm.isVisible().catch(() => false)) {
    await confirm.getByRole('button', { name: 'Discard' }).click();
  }
  await expect(page$.getByRole('button', { name: 'Start recording' })).toBeEnabled();
  await expect(page$.getByText('was never saved')).toHaveCount(0);
  await expect(page.locator('.db-tree-row[data-path*="Voice note"]')).toHaveCount(0);
});

test('a recording left by a reload is offered again and saved', async ({ page }) => {
  await openInitializedSite(page);
  await openRecorder(page);
  const page$ = recorder(page);
  await page$.getByRole('button', { name: 'Start recording' }).click();
  // The recording is kept on the device every four seconds.
  await expect.poll(() => clockSeconds(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(6);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('.db-explorer-toolbar')).toBeVisible({ timeout: 30_000 });
  await openRecorder(page);
  const offer = recorder(page).getByRole('region', { name: 'Unsaved recording' });
  await expect(offer).toContainText('was never saved');
  await offer.getByRole('button', { name: 'Save it as a note' }).click();
  await expect
    .poll(() => decodeURIComponent(new URL(page.url()).hash), { timeout: 15_000 })
    .toMatch(/\/Unfiled\/Voice note .+\.md$/);
  await expect(
    page.getByRole('region', { name: 'Document tray' }).getByRole('button', { name: /^Audio: / }),
  ).toBeVisible();
});
