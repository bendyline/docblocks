import { test, expect } from './helpers/test.js';
import {
  buildSharedDocumentUrl,
  createSharedDocumentArchive,
} from '../packages/react/src/Export/shared-document.js';
import { documentTitleField } from './helpers/new-document.js';

test('first visit from a shared link is read-only until a durable copy is saved', async ({
  page,
  baseURL,
}) => {
  const archive = await createSharedDocumentArchive(
    '# Field day\n\nBring water.\n',
    'field-day.md',
  );
  await page.goto(buildSharedDocumentUrl(baseURL!, archive, null));
  const copy = page.getByRole('button', { name: 'Save a copy to edit' });
  await expect(copy).toBeVisible({ timeout: 20000 });
  await expect(page.getByRole('button', { name: 'View: Page', exact: true })).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Document page' }).getByText('Bring water.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy this into a workspace' })).toHaveCount(0);
  await expect(page.locator('.ProseMirror[contenteditable=true]')).toHaveCount(0);
  await expect(page.locator('.db-tree-row .db-tree-more')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New File', exact: true })).toHaveCount(0);
  await copy.click();
  const dialog = page.getByRole('dialog', { name: 'Save a copy' });
  await expect(dialog.getByRole('combobox')).toHaveValue('default');
  await dialog.getByText('Cancel').click();
  await copy.click();
  await dialog.getByRole('button', { name: 'Save copy' }).click();
  const doc = page.locator('.ProseMirror[contenteditable=true]').first();
  await expect(doc).toBeVisible();
  await doc.click();
  await page.keyboard.type('Saved locally');
  await expect(doc).toContainText('Saved locally');
  await expect(page).toHaveURL(/#default\/field-day.md$/);
  await page.reload();
  await expect(doc).toContainText('Saved locally', { timeout: 15000 });
});

test('a Quick Jot survives reload and creates a first task only once', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Plan a job' }).click();
  await expect(page.locator('.ProseMirror').first()).toContainText('Maya', { timeout: 15000 });
  const jot = page.getByLabel('Jot something down');
  await jot.fill('Buy vases tomorrow');
  await page.reload();
  await expect(jot).toHaveValue('Buy vases tomorrow', { timeout: 15000 });
  await page.getByRole('button', { name: 'New task from jot' }).click();
  await expect(jot).toHaveValue('');
  await page
    .getByRole('navigation', { name: 'Home and lists' })
    .getByRole('button', { name: /^Tasks/ })
    .click();
  const tasks = page.getByRole('region', { name: 'Tasks', exact: true });
  await expect(tasks.getByText('Buy vases', { exact: true })).toHaveCount(1);
  await expect(tasks.getByText('Tomorrow', { exact: true })).toBeVisible();
  await page.reload();
  await expect(jot).toHaveValue('');
});
test('pasting after typing retains both sentences and opens Write', async ({ page }) => {
  await page.goto('/');
  await page.getByText('Paste or drop something', { exact: true }).click();
  const field = page.getByLabel('Text for the new document');
  await field.fill('Bring flowers. ');
  await field.evaluate((el) => {
    const data = new DataTransfer();
    data.setData('text/plain', 'Call Maya.');
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await expect(field).toHaveValue('Bring flowers. Call Maya.');
  await page.getByRole('button', { name: 'Create document', exact: true }).click();
  await expect(page.locator('.ProseMirror[contenteditable=true]').first()).toContainText(
    'Bring flowers. Call Maya.',
  );
});

test('renaming a populated note can update its matching heading', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Plan a job' }).click();
  const title = documentTitleField(page);
  await expect(title).toHaveValue('Garden Club flower order', { timeout: 15000 });
  await title.fill('December order');
  await title.press('Enter');
  await page.getByRole('button', { name: 'Update heading' }).click();
  await expect(page.locator('.ProseMirror h1').first()).toHaveText('December order');
  await expect(page.locator('.ProseMirror').first()).toContainText('Maya');
});
test('an unchecked line can become a linked task', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Plan a job' }).click();
  await page.locator('.db-tree-row', { hasText: 'Garden Club' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Track as task/ }).click();
  await page.getByRole('button', { name: /Confirm vase colors/ }).click();
  await page.getByRole('button', { name: 'View task' }).click();
  await expect(page.locator('.ProseMirror').first()).toContainText('Open source document');
});

test('a browser file can be restored from Recently deleted after reload', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Plan a job' }).click();
  await expect(page.locator('.ProseMirror').first()).toContainText('Maya', { timeout: 15000 });
  const row = page.locator('.db-tree-row', { hasText: 'Garden Club' });
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Delete/ }).click();
  await page
    .getByRole('dialog', { name: 'Delete' })
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
  await expect(row).toHaveCount(0);
  await page.reload();
  await page.locator('.db-app-menu-btn').click();
  await page.getByRole('menuitem', { name: 'Recently deleted' }).click();
  const recovery = page.getByRole('dialog', { name: 'Recently deleted' });
  await recovery.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(recovery).toContainText('No deleted items.');
  await page.keyboard.press('Escape');
  await row.click();
  await expect(page.locator('.ProseMirror').first()).toContainText('Maya');
});
