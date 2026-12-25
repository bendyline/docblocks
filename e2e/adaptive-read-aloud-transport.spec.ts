import { installFakeSpeechHost } from './helpers/fake-speech-host.js';
import { expect, test } from './helpers/test.js';
import { openDocumentAction, showWriteView } from './helpers/toolbar.js';

/**
 * Reading aloud puts a transport (previous, play, next, stop and a status) on
 * the toolbar row beside the document actions. On an iPhone, "Preparing
 * voice…" ran off the right edge of the screen. In a compact shell an
 * hourglass now stands in for the words, which stay in the live region. The
 * fake engine never finishes loading its voice, so the status stays busy
 * until the transport is stopped.
 */
test('the read-aloud status stays on screen while the voice loads', async ({ page }) => {
  await installFakeSpeechHost(page, { narrationReady: true });
  await page.goto('/');
  await page.getByRole('button', { name: 'Tour the welcome document', exact: true }).click();
  await showWriteView(page);

  await openDocumentAction(page, 'Speech');
  await page
    .getByRole('menuitem', { name: /^Read (selection )?aloud$/u })
    .filter({ visible: true })
    .click();

  const transport = page.getByRole('group', { name: 'Reading aloud' });
  const status = transport.getByRole('status');
  // Announced in words on every device.
  await expect(status).toHaveText('Preparing voice…');
  await expect(status).toBeInViewport({ ratio: 1 });
  await expect(status.locator('svg')).toBeInViewport({ ratio: 1 });

  const compact = await page.evaluate(() => {
    const { dbWidth, dbFormFactor } = document.documentElement.dataset;
    return dbWidth === 'compact' || dbFormFactor === 'phone';
  });
  const words = status.locator('.db-speech-transport-words');
  if (compact) {
    // The hourglass alone: the words take no room on the row.
    const box = await words.boundingBox();
    expect(box?.width ?? 0).toBeLessThanOrEqual(1);
  } else {
    await expect(words).toBeInViewport({ ratio: 1 });
  }

  await transport.getByRole('button', { name: 'Stop reading' }).click();
  await expect(transport).toHaveCount(0);
});
