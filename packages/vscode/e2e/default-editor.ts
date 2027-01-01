import type { Page } from '@playwright/test';
import { expect } from './test.js';

const WORKBENCH_IDLE_TIMEOUT_MS = 15_000;

/**
 * Wait until VS Code's editor resolver knows the contributed custom editors,
 * so a plain open picks DocBlocks for Markdown instead of the text editor.
 *
 * VS Code registers every contributed custom editor (DocBlocks', and its own
 * Markdown preview) with the editor resolver only when it constructs its
 * CustomEditorService. That service is a delayed singleton: a startup
 * contribution takes a proxy to it, and the instance is built in the first
 * idle callback after that. On a busy machine that idle period arrives after
 * the Explorer already lists the files, and a fresh browser profile has no
 * resolver cache to make the open wait for the registrations, so a click in
 * that window opens the file as plain text.
 *
 * Idle callbacks run in the order they were requested, and the proxy is taken
 * during startup, before the Explorer can list anything. An idle callback
 * requested once the file is visible therefore runs only after the service,
 * and the DocBlocks registration, exists.
 */
export async function waitForCustomEditorRegistrations(page: Page): Promise<void> {
  await page.evaluate(
    (timeoutMs) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`The VS Code workbench did not go idle within ${timeoutMs}ms.`)),
          timeoutMs,
        );
        requestIdleCallback(() => {
          clearTimeout(timer);
          resolve();
        });
      }),
    WORKBENCH_IDLE_TIMEOUT_MS,
  );
}

/**
 * Open a file the way a user does, with one click in the Explorer, which
 * VS Code routes to the default editor for the file's type.
 */
export async function openFromExplorer(page: Page, fileName: string): Promise<void> {
  const file = page.locator('.explorer-folders-view').getByText(fileName);
  await expect(file).toBeVisible({ timeout: 10_000 });
  await waitForCustomEditorRegistrations(page);
  await file.click();
}
