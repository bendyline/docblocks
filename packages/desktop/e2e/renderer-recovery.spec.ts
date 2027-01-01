import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures.js';

/**
 * When the OS ends the editor's renderer (for memory, or a crash), main loads
 * it again in the same window, and the unsaved typing comes back from the
 * recovery journal. Only the renderer process is killed here; main, and the
 * window, stay up. Main records why in its log.
 */
test('loads the editor again after its renderer is killed, with unsaved typing', async ({
  launchApp,
  workspaceDir,
  userDataDir,
}) => {
  test.setTimeout(120_000);
  const file = path.join(workspaceDir, 'recover.md');
  fs.writeFileSync(file, '# Renderer recovery\n\nSaved text.\n');

  const app = await launchApp();
  const { window } = app;
  const row = window.getByRole('treeitem', { name: /^recover(?![\w-])/u }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(window.locator('.ProseMirror').first()).toContainText('Saved text.', {
    timeout: 30_000,
  });
  // Type in Source view, steadily, so autosave keeps waiting.
  await window.locator('.squisq-toolbar-view-button').press('ControlOrMeta+Shift+Digit2');
  const source = window.locator('[data-testid="raw-editor"] textarea.inputarea');
  await expect(source).toBeVisible({ timeout: 30_000 });
  await source.focus();
  await window.keyboard.press('ControlOrMeta+End');
  await window.keyboard.type('Typed before the renderer died.', { delay: 60 });
  await expect(window.locator('.db-shell')).toHaveAttribute('data-document-status', 'dirty');

  // End only the renderer, as the OS does when it reclaims memory.
  const browser = window.context().browser();
  if (!browser) throw new Error('The renderer connection has no browser.');
  const cdp = await browser.newBrowserCDPSession();
  const { processInfo } = (await cdp.send('SystemInfo.getProcessInfo')) as {
    processInfo: { type: string; id: number }[];
  };
  const renderers = processInfo.filter((entry) => entry.type === 'renderer');
  expect(renderers.length).toBeGreaterThan(0);
  const crashed = window.waitForEvent('crash', { timeout: 15_000 });
  for (const renderer of renderers) process.kill(renderer.id);
  await crashed;
  expect(fs.readFileSync(file, 'utf8')).not.toContain('Typed before');

  // Main reloads the window by itself; the draft is restored and then saved.
  // Playwright retires a crashed page, so reach the reloaded editor afresh.
  const reloaded = await app.reattach();
  await expect(reloaded.locator('.db-shell')).toBeVisible({ timeout: 45_000 });
  const reopened = reloaded.getByRole('treeitem', { name: /^recover(?![\w-])/u }).first();
  await expect(reopened).toBeVisible({ timeout: 30_000 });
  await reopened.click();
  await expect(reloaded.locator('.db-shell')).toHaveAttribute('data-document-status', /.+/u, {
    timeout: 30_000,
  });
  // The draft came back if it reaches the file: restored from the journal by
  // the reloaded editor, then saved. (Which editor view shows it depends on
  // the view the person left, so the file is the reliable witness.)
  await expect
    .poll(() => fs.readFileSync(file, 'utf8'), { timeout: 45_000 })
    .toContain('Typed before the renderer died.');

  const log = fs.readFileSync(path.join(userDataDir, 'logs', 'main.log'), 'utf8');
  expect(log).toMatch(/ERROR \[renderer\.gone\] \S+ \(exit code/u);
});
