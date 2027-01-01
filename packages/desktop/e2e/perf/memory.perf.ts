import fs from 'node:fs';
import path from 'node:path';
import type { CDPSession, Page } from '@playwright/test';
import { expect, test } from '../fixtures.js';

/**
 * Memory guards for the desktop app, from the efficiency review of December
 * 2026 (`reports/` holds the measurements; they are not committed).
 *
 * Run with `npm run test:perf:desktop` after a desktop build. These are not
 * part of the canonical gate: they measure, so their bounds leave room for
 * one machine differing from another, and they take minutes.
 */

const DOCUMENTS = 12;

function seedDocuments(workspaceDir: string): string[] {
  const names: string[] = [];
  for (let n = 1; n <= DOCUMENTS; n++) {
    const name = `note-${String(n).padStart(2, '0')}`;
    const sections = Array.from(
      { length: 4 + n * 3 },
      (_, index) =>
        `## Part ${index + 1}\n\nSome text about part ${index + 1} of ${name}, with **bold** and a [link](https://example.com/${index}).\n\n- One\n- Two\n`,
    );
    fs.writeFileSync(path.join(workspaceDir, `${name}.md`), `# ${name}\n\n${sections.join('\n')}`);
    names.push(name);
  }
  return names;
}

async function openDocument(window: Page, name: string): Promise<void> {
  const row = window.getByRole('treeitem', { name: new RegExp(`^${name}(?![\\w-])`, 'u') }).first();
  await row.click();
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(window.locator('.tiptap').first()).toBeVisible();
  await expect(window.locator('.db-shell')).toHaveAttribute('data-document-status', 'saved');
}

/** The JS heap in use after garbage collection, in bytes. */
async function heapAfterCollection(cdp: CDPSession): Promise<number> {
  for (let pass = 0; pass < 3; pass++) await cdp.send('HeapProfiler.collectGarbage');
  const usage = await cdp.send('Runtime.getHeapUsage');
  return usage.usedSize;
}

test('opening documents again and again does not grow the heap', async ({
  launchApp,
  workspaceDir,
}) => {
  test.setTimeout(5 * 60_000);
  const names = seedDocuments(workspaceDir);
  const { window } = await launchApp();
  await expect(window.getByRole('treeitem').first()).toBeVisible({ timeout: 30_000 });
  const cdp = await window.context().newCDPSession(window);

  // Three rounds first: every lazy feature and cache is loaded before measuring.
  for (let round = 0; round < 3; round++) {
    for (const name of names) await openDocument(window, name);
  }
  await openDocument(window, names[0] as string);
  const before = await heapAfterCollection(cdp);

  const rounds = 8;
  for (let round = 0; round < rounds; round++) {
    for (const name of names) await openDocument(window, name);
  }
  // End on the same document, so both measurements hold the same one open.
  await openDocument(window, names[0] as string);
  const after = await heapAfterCollection(cdp);

  const opens = rounds * names.length + 1;
  const perOpen = (after - before) / opens;
  test.info().annotations.push({
    type: 'heap growth',
    description: `${((after - before) / 1048576).toFixed(2)} MB over ${opens} opens (${Math.round(perOpen / 1024)} KB each)`,
  });
  // The file explorer once kept every render it had: 113 KB per open here.
  // Fixed, the heap grows 20 to 45 KB per open, almost all of it compiled code,
  // which levels off as the same code keeps running.
  expect(
    perOpen,
    `heap grew ${((after - before) / 1048576).toFixed(1)} MB over ${opens} opens`,
  ).toBeLessThan(70 * 1024);
});

test('with proofing switched off, no proofing engine starts', async ({
  launchApp,
  workspaceDir,
}) => {
  const [name] = seedDocuments(workspaceDir);
  const { window } = await launchApp();
  await expect(window.getByRole('treeitem').first()).toBeVisible({ timeout: 30_000 });
  // harper runs in a worker made from a blob (or data) URL; no other page worker is.
  const proofingWorkers = () =>
    window.workers().filter((worker) => /^(blob|data):/u.test(worker.url()));

  // Proofing on, as by default: its engine starts with the first document.
  await openDocument(window, name as string);
  await expect.poll(() => proofingWorkers().length, { timeout: 30_000 }).toBeGreaterThan(0);

  await window.evaluate(() =>
    localStorage.setItem(
      'docblocks:proofingPreferences',
      JSON.stringify({ spelling: false, grammar: false }),
    ),
  );
  await window.reload();
  await expect(window.getByRole('treeitem').first()).toBeVisible({ timeout: 30_000 });
  await openDocument(window, name as string);
  // Long enough for an engine that was going to start to have started.
  await window.waitForTimeout(5_000);
  expect(proofingWorkers()).toHaveLength(0);
});
