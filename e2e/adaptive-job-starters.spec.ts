import { expect, test } from './helpers/test.js';

for (const [name, sample] of [
  ['Plan a job', 'Confirm vase colors with Maya'],
  ['Make a handout', 'A disappearing puddle'],
  ['Organize errands', 'Gather the library books'],
] as const) {
  test(`Welcome opens an editable example in one tap · ${name}`, async ({ page }, info) => {
    await page.goto('/');
    const welcome = page.locator('.db-mobile-first-run:visible, .db-welcome-gateway:visible');
    await expect(welcome.getByRole('button', { name: 'Blank document' })).toBeVisible({
      timeout: 30000,
    });
    await expect(welcome.getByRole('button', { name: 'Open a file' })).toBeVisible();
    expect(await welcome.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (name === 'Plan a job') await page.screenshot({ path: info.outputPath('welcome.png') });
    await welcome.getByRole('button', { name, exact: true }).click();
    await expect(welcome).toHaveCount(0);
    const editor = page.locator('.ProseMirror[contenteditable="true"]').first();
    await expect(editor).toContainText(sample, { timeout: 15000 });
    await expect(page.locator('.db-shell')).not.toHaveAttribute('data-db-drawer', 'open');
    await page.screenshot({
      path: info.outputPath('example.png'),
      animations: 'disabled',
      caret: 'hide',
    });
    // Let the first proofing worker finish loading before tearing down its page.
    // The starter copy should itself be ready to use, with no warnings.
    await expect(page.locator('.squisq-proof-status')).toHaveText('✓ Proofing', { timeout: 20000 });
    await page.reload();
    await expect(editor).toContainText(sample, { timeout: 20000 });
    await expect(welcome).toHaveCount(0);
  });
}
