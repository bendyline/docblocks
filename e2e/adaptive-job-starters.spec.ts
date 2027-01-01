import { watchHarperEngine } from './helpers/proofing.js';
import { expect, test } from './helpers/test.js';

for (const [name, sample] of [
  ['Plan a job', 'Confirm vase colors with Maya'],
  ['Make a handout', 'A disappearing puddle'],
  ['Organize errands', 'Gather the library books'],
] as const) {
  test(`Welcome opens an editable example in one tap · ${name}`, async ({ page }, info) => {
    // Room for the proofing engine's own minute below, on top of two page loads.
    test.setTimeout(120_000);
    const engine = watchHarperEngine(page);
    await page.goto('/');
    const welcome = page.locator('.db-mobile-first-run:visible, .db-welcome-gateway:visible');
    await expect(welcome.getByRole('button', { name: 'Blank document' })).toBeVisible({
      timeout: 30000,
    });
    await expect(welcome.getByRole('button', { name: 'Open a file' })).toBeVisible();
    expect(await welcome.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (name === 'Plan a job') await page.screenshot({ path: info.outputPath('welcome.png') });
    await welcome.getByRole('button', { name, exact: true }).click();
    // Wait for the document first. The welcome screen stays up until the new
    // file is written, behind the welcome editor's own mount and the first
    // index reads: under a second on a quiet machine, past the default 5 s on
    // a starved one. Both change in one commit, so then it is already gone.
    const editor = page.locator('.ProseMirror[contenteditable="true"]').first();
    await expect(editor).toContainText(sample, { timeout: 15000 });
    await expect(welcome).toHaveCount(0);
    await expect(page.locator('.db-shell')).not.toHaveAttribute('data-db-drawer', 'open');
    await page.screenshot({
      path: info.outputPath('example.png'),
      animations: 'disabled',
      caret: 'hide',
    });
    // Let the first proofing worker finish loading before tearing down its page.
    // The starter copy should itself be ready to use, with no warnings. Under
    // parallel WebKit load harper's engine can trap (an upstream defect, see
    // adaptive-proofing-tap.spec.ts) and then never finishes; that says nothing
    // about the starter, so this run skips the check and records why.
    // The page and the worker each fetch both ~15 MB binaries first. That takes
    // a second or two on a quiet machine, but 16 s has been seen on a busy one
    // with nothing wrong, so allow the minute the other proofing specs do.
    await expect(async () => {
      if (engine.fatal()) return;
      await expect(page.locator('.squisq-proof-status')).toHaveText('✓ Proofing', {
        timeout: 1000,
      });
    }).toPass({ timeout: 60_000 });
    const crash = engine.fatal();
    if (crash) {
      info.annotations.push({
        type: 'harper engine crashed',
        description: `${crash.split('\n')[0]} Proofing check skipped.`,
      });
    }
    engine.stop();
    await page.reload();
    await expect(editor).toContainText(sample, { timeout: 20000 });
    await expect(welcome).toHaveCount(0);
  });
}
