import type { Page } from '@playwright/test';
import { openInitializedSite } from './helpers/site.js';
import { expect, test } from './helpers/test.js';

/**
 * What the shell hands a host that can notify (the desktop and phone apps),
 * and where choosing a day's summary leads. The host here only records: the
 * real ones are covered by packages/desktop and packages/mobile.
 */

interface SentReminder {
  readonly title: string;
  readonly body: string;
  readonly path?: string;
  readonly badge?: number;
}

interface RecordingHost {
  readonly sets: SentReminder[][];
  readonly badges: number[];
  open(request: unknown): void;
}

/** `permission` is what the device answers until it is asked; then it allows. */
async function installRecordingHost(
  page: Page,
  permission: 'available' | 'prompt' = 'available',
): Promise<void> {
  await page.addInitScript((initial) => {
    let current: string = initial;
    const sets: unknown[] = [];
    const badges: number[] = [];
    const listeners = new Set<(request: unknown) => void>();
    Object.assign(globalThis, {
      recordingHost: {
        sets,
        badges,
        open: (request: unknown) => listeners.forEach((listener) => listener(request)),
      },
      docBlocksHost: {
        env: {
          surface: 'capacitor',
          surfaceLabel: 'DocBlocks',
          platform: 'android',
          appVersion: '0.0.0-e2e',
          isDev: true,
        },
        notifications: {
          status: async () => current,
          requestPermission: async () => (current = 'available'),
          syncReminders: async (reminders: unknown) => void sets.push(reminders),
          setBadge: async (count: number) => void badges.push(count),
        },
        onOpenRequest: (listener: (request: unknown) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    });
  }, permission);
}

function latest(page: Page) {
  return page.evaluate(() => {
    const { sets, badges } = (globalThis as unknown as { recordingHost: RecordingHost })
      .recordingHost;
    return {
      reminders: sets.at(-1)?.map(({ title, body, path, badge }) => ({ title, body, path, badge })),
      badge: badges.at(-1),
    };
  });
}

/** Adds a tasks folder and these tasks to a new workspace, and shows Home. */
async function openHomeWithTasks(page: Page, tasks: readonly string[]) {
  await openInitializedSite(page);
  const places = page.getByRole('navigation', { name: 'Home and lists' });
  await places.getByRole('button', { name: 'Home' }).click();
  const home = page.getByRole('region', { name: 'Home' });
  await home.getByRole('button', { name: 'Add a tasks folder' }).click();

  const jot = page.getByRole('region', { name: 'Quick Jot' });
  const field = jot.getByLabel('Jot something down');
  for (const text of tasks) {
    await field.fill(text);
    await jot.getByRole('button', { name: 'New task from jot', exact: true }).click();
    await expect(field).toHaveValue('');
  }
  await places.getByRole('button', { name: 'Home' }).click();
  return home;
}

test('a day’s tasks reach the host as one summary, which opens Home', async ({ page }) => {
  await installRecordingHost(page);
  // Nothing is turned on first: reminders are on until turned off.
  const home = await openHomeWithTasks(page, [
    'Pay water bill today',
    'Call Priya tomorrow',
    'Book dentist tomorrow',
  ]);

  // The icon counts today's task now. Tomorrow's summary brings tomorrow's
  // count, with today's task overdue by then. Before 09:00 today has its own.
  await expect.poll(async () => (await latest(page)).badge).toBe(1);
  await expect
    .poll(async () => (await latest(page)).reminders?.at(-1))
    .toEqual({
      title: '2 tasks due today',
      body: 'Book dentist, Call Priya',
      path: undefined,
      badge: 3,
    });

  // Choosing the summary leaves the open document for Home.
  const { workspaceId } = await page.evaluate(() => ({
    workspaceId: decodeURIComponent(location.hash.slice(1).split('/')[0] ?? ''),
  }));
  await home.getByRole('button', { name: 'Pay water bill' }).first().click();
  await expect(page).toHaveURL(/Pay%20water%20bill\.md$/);
  await page.evaluate((id) => {
    (globalThis as unknown as { recordingHost: RecordingHost }).recordingHost.open({
      kind: 'workspace-home',
      workspaceId: id,
    });
  }, workspaceId);
  await expect(page).toHaveURL(/\/:home$/);
  await expect(home.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
});

test('Settings turns reminders off, for Home too, and on again', async ({ page }) => {
  await installRecordingHost(page);
  const home = await openHomeWithTasks(page, ['Pay water bill today']);
  await expect.poll(async () => (await latest(page)).badge).toBe(1);

  await page.locator('.db-app-menu-btn').click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await dialog.getByRole('tab', { name: 'Notifications', exact: true }).click();
  const remind = dialog.getByRole('checkbox', { name: 'Remind me when tasks are due' });
  await expect(remind).toBeChecked();
  await expect(dialog.getByLabel('Each day, tell me what is due at')).toHaveValue('09:00');

  await remind.uncheck();
  await expect.poll(() => latest(page)).toEqual({ reminders: [], badge: 0 });
  await expect(dialog.getByLabel('Each day, tell me what is due at')).toHaveCount(0);

  await remind.check();
  await expect.poll(async () => (await latest(page)).badge).toBe(1);
  await remind.uncheck();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(
    home.getByRole('checkbox', { name: 'Remind me when tasks are due' }),
  ).not.toBeChecked();
});

test('a phone is asked for permission from Home, once something is due', async ({ page }) => {
  await installRecordingHost(page, 'prompt');
  const home = await openHomeWithTasks(page, []);
  const offer = home.getByRole('region', { name: 'Reminders' });
  await expect(home.getByRole('checkbox', { name: 'Remind me when tasks are due' })).toBeChecked();
  await expect(offer).toHaveCount(0);

  const jot = page.getByRole('region', { name: 'Quick Jot' });
  await jot.getByLabel('Jot something down').fill('Pay water bill today');
  await jot.getByRole('button', { name: 'New task from jot', exact: true }).click();
  await page
    .getByRole('navigation', { name: 'Home and lists' })
    .getByRole('button', { name: 'Home' })
    .click();
  await expect(offer).toBeVisible();
  expect(await latest(page)).toEqual({ reminders: undefined, badge: undefined });

  await offer.getByRole('button', { name: 'Allow notifications' }).click();
  await expect(offer).toHaveCount(0);
  await expect.poll(async () => (await latest(page)).badge).toBe(1);
});
