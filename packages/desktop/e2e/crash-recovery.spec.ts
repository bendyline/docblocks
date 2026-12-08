import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.js';

/**
 * A document too large for the localStorage recovery journal keeps its
 * unsaved typing in IndexedDB (core's DocumentRecoveryOverflow), and gets it
 * back after DocBlocks dies mid-sentence: killed, not closed, so nothing gets
 * a last chance to save.
 */

async function openLarge(window: Page): Promise<void> {
  const row = window.getByRole('treeitem', { name: /^large(?![\w-])/u }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(window.locator('.ProseMirror').first()).toContainText('Large recovery', {
    timeout: 30_000,
  });
}

test('brings back typing in a large document after the app is killed', async ({
  launchApp,
  workspaceDir,
}) => {
  test.setTimeout(180_000);
  // About 300 KB: with its saved copy, far more than the journal holds.
  const file = path.join(workspaceDir, 'large.md');
  const paragraph = `${'A paragraph that makes the document large. '.repeat(10)}\n\n`;
  fs.writeFileSync(file, `# Large recovery\n\n${paragraph.repeat(700)}`);

  const first = await launchApp();
  await openLarge(first.window);
  // Type in Source view, steadily, so autosave keeps waiting.
  await first.window.locator('.squisq-toolbar-view-button').press('ControlOrMeta+Shift+Digit2');
  const source = first.window.locator('[data-testid="raw-editor"] textarea.inputarea');
  await expect(source).toBeVisible({ timeout: 30_000 });
  await source.focus();
  await first.window.keyboard.press('ControlOrMeta+End');
  await first.window.keyboard.type('Typed just before the crash, never saved.', { delay: 70 });
  await expect(first.window.locator('.db-shell')).toHaveAttribute('data-document-status', 'dirty');
  await first.kill();
  // Otherwise this would prove nothing.
  expect(fs.readFileSync(file, 'utf8')).not.toContain('Typed just before');

  // Drafts this large are written at most once a second, so the last second of
  // typing may be lost; everything before it comes back, and is then saved.
  const second = await launchApp();
  await openLarge(second.window);
  await expect(second.window.locator('.ProseMirror').first()).toContainText('Typed just before', {
    timeout: 30_000,
  });
  await expect
    .poll(() => fs.readFileSync(file, 'utf8'), { timeout: 30_000 })
    .toContain('Typed just before');
});
