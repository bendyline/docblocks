/**
 * AI through the whole desktop stack: Settings UI → preload → IPC → main →
 * the Gezel app SDK loaded by dynamic import → in-process service host.
 *
 * `GEZEL_HOME` points at an empty directory, so the standalone app is absent
 * and the private host is isolated from the developer's models and settings.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

import { test, expect } from './fixtures.js';
import { openDocumentAction } from '../../../e2e/helpers/toolbar.js';

async function readAi(window: Page) {
  return window.evaluate(async () => {
    const ai = (
      globalThis as {
        docBlocksHost?: {
          ai?: {
            providerInstalled(): Promise<boolean>;
            status(): Promise<unknown>;
            getPreferences(): Promise<unknown>;
          };
        };
      }
    ).docBlocksHost?.ai;
    if (!ai) throw new Error('The desktop host exposes no AI namespace');
    return {
      providerInstalled: await ai.providerInstalled(),
      status: await ai.status(),
      preferences: await ai.getPreferences(),
    };
  });
}

async function openAiSettings(window: Page) {
  await window.locator('.db-app-menu-btn').click();
  await window.getByRole('menuitem', { name: 'Settings' }).click();
  const dialog = window.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('tab', { name: 'AI', exact: true }).click();
  return dialog.getByRole('group', { name: 'AI assistance' });
}

test('Ask routes a first-time user to setup or writing without starting AI', async ({
  launchApp,
  workspaceDir,
}) => {
  fs.writeFileSync(path.join(workspaceDir, 'Customer order.md'), '# Customer order\n');
  const { window } = await launchApp();
  await window
    .locator('.db-shell-sidebar-header')
    .getByRole('button', { name: 'Ask', exact: true })
    .click();
  const page = window.getByRole('region', { name: 'Ask', exact: true });
  await expect(page).toContainText('AI is off');
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeDisabled();
  await window.screenshot({ path: test.info().outputPath('ask-off.png') });
  await page.getByRole('button', { name: 'Open AI settings' }).click();
  const settings = window.getByRole('dialog', { name: 'Settings' });
  await expect(settings.getByRole('checkbox', { name: 'Use AI features' })).not.toBeChecked();
  await window.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Start a document' }).click();
  await window.getByRole('button', { name: 'Make a handout', exact: true }).click();
  await expect(window.locator('.ProseMirror').first()).toContainText('A disappearing puddle');
  expect((await readAi(window)).status).toEqual({ kind: 'unavailable', reason: 'opt-out' });
});

test('AI self-hosts without an installed Gezel, and the choice persists', async ({ launchApp }) => {
  const first = await launchApp();
  await first.window.waitForSelector('.db-shell', { timeout: 30_000 });
  expect(await readAi(first.window)).toEqual({
    providerInstalled: false,
    status: { kind: 'unavailable', reason: 'opt-out' },
    preferences: { enabled: false, model: null, reviewMode: 'explicit' },
  });

  const section = await openAiSettings(first.window);
  const optIn = section.getByRole('checkbox', { name: 'Use AI features' });
  await expect(optIn).not.toBeChecked();
  await expect(section).toContainText('run entirely on this device — no account needed');
  await optIn.check();
  await expect
    .poll(async () => (await readAi(first.window)).status, { timeout: 30_000 })
    .toMatchObject({ kind: 'ready', provider: { name: 'Gezel', mode: 'hosted' } });
  // Ready hosted AI shows its model picker; with a model on this device the
  // status line is deliberately empty, so it is no longer the signal.
  // getByLabel would also read the wrapped select's option text.
  await expect(section.getByRole('combobox', { name: 'Model', exact: true })).toBeVisible();
  await expect(section.getByRole('button', { name: 'Connect to Gezel' })).toHaveCount(0);
  // Nothing is downloaded in this isolated home, so when Gezel recommends a
  // download for this machine, Settings leads with it as one action and keeps
  // the full catalog behind "Pick a model…". Hosts Gezel cannot rate offer none.
  const recommended = await first.window.evaluate(async () => {
    const ai = (
      globalThis as {
        docBlocksHost?: {
          ai?: {
            availableModels?(): Promise<
              { ok: true; value: { label: string; recommended: boolean }[] } | { ok: false }
            >;
          };
        };
      }
    ).docBlocksHost?.ai;
    const available = await ai?.availableModels?.();
    return available?.ok
      ? (available.value.find((model) => model.recommended)?.label ?? null)
      : null;
  });
  if (recommended) {
    await expect(
      section.getByRole('button', { name: `Add recommended model (${recommended}, ` }),
    ).toBeVisible();
    await expect(section.getByRole('button', { name: 'Pick a model…' })).toBeVisible();
  }
  await first.close();

  // The opt-in persists; relaunching starts the private service silently.
  const second = await launchApp();
  await second.window.waitForSelector('.db-shell', { timeout: 30_000 });
  await expect
    .poll(async () => (await readAi(second.window)).status, { timeout: 15_000 })
    .toMatchObject({ kind: 'ready', provider: { name: 'Gezel', mode: 'hosted' } });
  expect((await readAi(second.window)).preferences).toEqual({
    enabled: true,
    model: null,
    reviewMode: 'explicit',
  });
});

/** A Mac with 32 GB, as far as the run is concerned (see `automationDeviceFit`). */
const CAPABLE_DEVICE = { DOCBLOCKS_E2E_AI_DEVICE: 'unified:32' };

/** Open a short note, where the AI control lives in the toolbar. */
async function openNote(window: Page, workspaceDir: string) {
  const file = path.join(workspaceDir, 'notes.md');
  if (!fs.existsSync(file)) fs.writeFileSync(file, '# Notes\n\nA first draft.\n', 'utf8');
  await window.waitForSelector('.db-shell', { timeout: 30_000 });
  await window.locator('.db-tree-row[data-path$="notes.md"]').click();
  await expect(
    window.locator('.squisq-editor-content [contenteditable="true"]').first(),
  ).toContainText('A first draft', { timeout: 30_000 });
}

/**
 * Open the invitation wherever the toolbar put the AI control: its own
 * button, or the AI row of the Document actions menu that Squisq folds the
 * document actions into when the row runs short. Windows and Linux reserve
 * the right of the toolbar for the caption buttons, so a 1280px window
 * folds there and not on a Mac. Retries until the invitation arrives.
 */
async function openInvitation(window: Page) {
  await openDocumentAction(window, 'AI');
  const invite = window.getByRole('button', { name: 'AI actions: turn on AI' });
  if (await invite.isVisible()) await expect(invite).toHaveAttribute('data-tooltip', 'Turn on AI');
  await expect(window.getByText('AI that stays on this device')).toBeVisible();
}

/** AI is offered nowhere: no toolbar control, and no AI row in a folded menu. */
async function expectAiNotOffered(window: Page) {
  await expect(window.locator('.db-ai-toolbar-trigger')).toHaveCount(0);
  const folded = window
    .locator('.squisq-toolbar')
    .getByRole('button', { name: 'Document actions', exact: true });
  if (!(await folded.isVisible())) return;
  await folded.click();
  const menu = window.locator('.squisq-toolbar-document-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'AI', exact: true })).toHaveCount(0);
  await window.keyboard.press('Escape');
}

test('a device below the line keeps AI out of the toolbar while it is off', async ({
  launchApp,
  workspaceDir,
}) => {
  const { window } = await launchApp();
  await openNote(window, workspaceDir);
  // Past the moment the invitation would have appeared.
  await window.waitForTimeout(3_000);
  await expectAiNotOffered(window);
});

test('a capable device is invited to turn AI on, and Settings opens ready to add a model', async ({
  launchApp,
  workspaceDir,
}) => {
  const { window } = await launchApp([], CAPABLE_DEVICE);
  await openNote(window, workspaceDir);
  await openInvitation(window);
  await window.getByRole('menuitem', { name: /^Turn on AI/ }).click();

  const settings = window.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('tab', { name: 'AI', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(settings.getByRole('checkbox', { name: 'Use AI features' })).toBeChecked();
  expect((await readAi(window)).preferences).toMatchObject({ enabled: true });
  await expect
    .poll(async () => (await readAi(window)).status, { timeout: 30_000 })
    .toMatchObject({ kind: 'ready', provider: { mode: 'hosted' } });
});

test('"Not now" ends the invitation for good', async ({ launchApp, workspaceDir }) => {
  const first = await launchApp([], CAPABLE_DEVICE);
  await openNote(first.window, workspaceDir);
  await openInvitation(first.window);
  await first.window.getByRole('menuitem', { name: 'Not now' }).click();
  await expect(
    first.window.getByText('You can turn on AI any time in Settings › AI.'),
  ).toBeVisible();
  await expectAiNotOffered(first.window);
  await first.close();

  const second = await launchApp([], CAPABLE_DEVICE);
  await openNote(second.window, workspaceDir);
  await second.window.waitForTimeout(3_000);
  await expectAiNotOffered(second.window);
  expect((await readAi(second.window)).preferences).toMatchObject({ enabled: false });
});
