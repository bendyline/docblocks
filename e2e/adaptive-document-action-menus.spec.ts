import { installFakeSpeechHost } from './helpers/fake-speech-host.js';
import { expect, test } from './helpers/test.js';
import { closeDocumentActionMenus, openDocumentAction, showWriteView } from './helpers/toolbar.js';

/**
 * The document actions' own menus (Speech and Export here; AI and Git where
 * the host has them) are dropdowns inside the toolbar. On a tablet the group
 * stays on the row, and the compact shell hangs those dropdowns from the
 * full-width toolbar. The toolbar was unpositioned, so they hung from the
 * editor area instead and opened below the bottom of the screen: in the DOM,
 * so `toBeVisible` passed, but out of sight and out of reach. A phone showed
 * the same whenever its document actions sat unfolded on a row of their own.
 *
 * `openDocumentAction` requires the menu in the viewport; this runs it on
 * every device, folded (phones) and unfolded (tablets).
 */
for (const action of ['Speech', 'Export'] as const) {
  test(`the ${action} menu opens on screen`, async ({ page }) => {
    await installFakeSpeechHost(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Tour the welcome document', exact: true }).click();
    await showWriteView(page);

    await openDocumentAction(page, action);
    // Nearly all of it: a folded menu clamped to the screen edge can leave a
    // sub-pixel sliver of a row outside, which is not the failure this guards.
    const firstItem = page.getByRole('menuitem').filter({ visible: true }).first();
    await expect(firstItem).toBeInViewport({ ratio: 0.9 });

    await closeDocumentActionMenus(page);
  });
}
