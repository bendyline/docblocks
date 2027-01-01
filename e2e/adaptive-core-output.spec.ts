import { test, expect } from './helpers/test.js';
test('the phone opens a real page preview and offers a touch-sized checklist', async ({
  page,
}, info) => {
  test.skip(info.project.name.startsWith('ipad'), 'phone profiles');
  await page.goto('/');
  await page.getByRole('button', { name: 'Organize errands' }).click();
  const check = page.locator('.ProseMirror input[type=checkbox]').first();
  await expect(check).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.db-shell')).not.toHaveAttribute('data-db-drawer', 'open');
  await page.screenshot({ path: info.outputPath('checklist.png'), animations: 'disabled' });
  const label = await check.evaluate((el) => el.closest('label')?.getBoundingClientRect().height);
  expect(label).toBeGreaterThanOrEqual(40);
  await check.tap();
  await expect(check).toBeChecked();
  await page.getByRole('button', { name: 'Preview PDF', exact: true }).click();
  await expect(page.getByText('Page 1 of 1')).toBeVisible({ timeout: 20000 });
  await expect(page.getByRole('img', { name: 'PDF page 1' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('pdf.png') });
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(check).toBeChecked();
});

test('a handout can open the print controls or present from its PDF preview', async ({
  page,
}, info) => {
  test.skip(info.project.name.startsWith('ipad'), 'phone profiles');
  await page.goto('/');
  await page.getByRole('button', { name: 'Make a handout' }).click();
  await expect(page.locator('.ProseMirror').first()).toContainText('Question 2', {
    timeout: 15000,
  });
  await page.getByRole('button', { name: 'Preview PDF', exact: true }).click();
  await expect(page.getByText('Page 1 of 1')).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: 'Open print view' }).click();
  await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Preview PDF', exact: true }).click();
  await page.getByRole('button', { name: 'Present slides', exact: true }).click();
  await expect(page.getByRole('button', { name: 'View: Slideshow' })).toBeVisible();
});
