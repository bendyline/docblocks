/**
 * Evidence collection for a live or preview site ship review. This deliberately
 * uses fresh browser contexts: it never attaches to a person's browser profile.
 *
 * PowerShell:
 *   $env:LIVE_UX_BASE_URL='https://docblocks.com'
 *   npx tsx e2e/site-ship-review.ts reports/site-review
 *
 * Optional SHIP_REVIEW_PHASES=pages,app,sharing,video,mobile,browsers,fidelity,firstvisit,firsttask,regressions;
 * defaults to all ten. `fidelity` reads exports back and times typing in a long
 * document; `firstvisit` measures what a fresh profile downloads before it works offline;
 * `firsttask` creates a document from the welcome screen at a person's pace in both themes;
 * `regressions` rechecks bugs that earlier teardowns found by eye, one step each, and fails
 * while a bug is present.
 * Run the existing ux:crawl as well for the wider shell screenshot inventory. This is an audit,
 * not a release gate: inspect results.json, including failed steps and axe's
 * incomplete checks, and review the screenshots before reaching a verdict.
 */
import { createDocument as createNamedDocument } from './helpers/new-document.js';
import {
  closeViewMenu,
  openDocumentAction,
  openViewMenu,
  selectUseMode,
  showSourceView,
  showWriteView,
} from './helpers/toolbar.js';
import { chromium, firefox, webkit, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { docxToMarkdownDoc } from '@bendyline/squisq-formats/docx';
import { pdfToMarkdownDoc } from '@bendyline/squisq-formats/pdf';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const base = (process.env.LIVE_UX_BASE_URL ?? 'http://127.0.0.1:5240').replace(/\/$/, '');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const output = path.resolve(process.argv[2] ?? `reports/site-review-${stamp}`);
const supportedPhases = [
  'pages',
  'app',
  'sharing',
  'video',
  'mobile',
  'browsers',
  'fidelity',
  'firstvisit',
  'firsttask',
  'regressions',
];
/**
 * How long `firsttask` waits between actions. A person does not type in the
 * same frame a dialog closes, and keys sent that fast hit the previous caret.
 */
const PERSON_PAUSE_MS = 600;
/** The end-of-document key: Control+End does nothing in a Mac browser. */
const DOCUMENT_END_KEY = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';
/**
 * A deployed origin precaches ~36 MB compressed before the service worker
 * claims the page: 81 s and 175 s in two runs on 2026-10-16. The former 30 s
 * wait only ever held against a local preview.
 */
const SERVICE_WORKER_TIMEOUT = 300_000;
/**
 * One sample per script outside Windows-1252, plus Latin-1 as the control the
 * standard PDF fonts can already encode. Right-to-left scripts and emoji are
 * left out on purpose: PDF text extraction may reorder or drop them even from
 * a correct file, which would turn a fixed exporter into a failure.
 */
const UNICODE_SAMPLES: ReadonlyArray<readonly [string, string]> = [
  ['Latin-1', 'Café naïve résumé'],
  ['Polish', 'zażółć gęślą jaźń'],
  ['Greek', 'γειά σου κόσμε'],
  ['Cyrillic', 'привет мир'],
  ['CJK', '日本語のテキスト'],
  ['Symbols', '→ ≤ π'],
];
const LONG_DOCUMENT_SECTIONS = 400;
/**
 * The starter document's row. It was `aboutDocBlocks.md` through 2.7 and is
 * `Welcome.md` after; match both so the drivers still review either build.
 */
const WELCOME_ROW_TEXT = /\b(?:Welcome|aboutDocBlocks)\b/;
/**
 * Keystroke-to-frame, median. The harness itself adds ~33 ms on a six-block
 * document, so this leaves ~70 ms for the editor, inside the 100 ms people
 * stop perceiving as instant.
 */
const TYPING_BUDGET_MS = 100;
const phases = (process.env.SHIP_REVIEW_PHASES ?? supportedPhases.join(','))
  .split(',')
  .map((name) => name.trim());
if (phases.some((name) => !supportedPhases.includes(name))) {
  throw new Error(`SHIP_REVIEW_PHASES must contain only: ${supportedPhases.join(',')}`);
}
const results: Array<Record<string, unknown>> = [];
const health: Array<Record<string, unknown>> = [];
const links = new Map<string, Set<string>>();
let phase = 'startup';

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}
function watch(page: Page): void {
  page.setDefaultTimeout(12_000);
  page.on('pageerror', (error) => health.push({ phase, kind: 'pageerror', error: error.message }));
  page.on('console', (message) => {
    if (['warning', 'error'].includes(message.type()))
      health.push({ phase, kind: message.type(), text: message.text() });
  });
  page.on('response', (response) => {
    if (response.status() >= 400)
      health.push({ phase, kind: 'http', status: response.status(), url: response.url() });
  });
  page.on('requestfailed', (request) =>
    health.push({ phase, kind: 'requestfailed', url: request.url(), error: request.failure() }),
  );
}
async function persist(): Promise<void> {
  await writeFile(
    path.join(output, 'results.json'),
    JSON.stringify({ base, recordedAt: new Date().toISOString(), results, health }, null, 2),
  );
}
async function step(name: string, page: Page, action: () => Promise<unknown>): Promise<void> {
  phase = name;
  const started = Date.now();
  try {
    const detail = await action();
    results.push({ name, status: 'completed', ms: Date.now() - started, detail });
    say(`CAPTURED ${name} (inspect assertions, axe results, and screenshot)`);
  } catch (error) {
    results.push({ name, status: 'failed', ms: Date.now() - started, error: String(error) });
    await page
      .screenshot({ path: path.join(output, `${name}-failure.png`), animations: 'disabled' })
      .catch(() => undefined);
    say(`FAIL ${name}: ${String(error).slice(0, 180)}`);
  }
  await persist();
}
async function capture(page: Page, name: string, scan = true, fullPage = false): Promise<unknown> {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: path.join(output, `${name}.png`),
    fullPage,
    animations: 'disabled',
    caret: 'hide',
  });
  const dom = await page.locator('body').ariaSnapshot();
  await writeFile(path.join(output, `${name}.aria.txt`), dom);
  const metrics = await page.evaluate(() => ({
    title: document.title,
    viewport: { width: innerWidth, height: innerHeight },
    scrollWidth: document.documentElement.scrollWidth,
    headings: Array.from(document.querySelectorAll('h1,h2,h3')).map((e) => ({
      level: e.tagName,
      text: e.textContent,
    })),
    brokenImages: Array.from(document.images)
      .filter((e) => e.complete && e.naturalWidth === 0)
      .map((e) => e.src),
    controls: Array.from(
      document.querySelectorAll<HTMLElement>(
        'button,a,input,select,textarea,[role="tab"],[role="radio"]',
      ),
    )
      .filter((e) => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0)
      .map((e) => ({
        tag: e.tagName,
        text: e.innerText,
        label: e.getAttribute('aria-label'),
        title: e.getAttribute('title'),
        role: e.getAttribute('role'),
        href: e.getAttribute('href'),
        width: Math.round(e.getBoundingClientRect().width),
        height: Math.round(e.getBoundingClientRect().height),
      })),
  }));
  let axe: unknown = null;
  if (scan) {
    const report = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    axe = {
      violations: report.violations,
      incomplete: report.incomplete,
      passes: report.passes.length,
    };
    await writeFile(path.join(output, `${name}.axe.json`), JSON.stringify(axe, null, 2));
  }
  await writeFile(path.join(output, `${name}.metrics.json`), JSON.stringify(metrics, null, 2));
  return { screenshot: `${name}.png`, metrics, axe };
}
async function dismiss(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  if (await cancel.isVisible()) await cancel.click();
}
async function ready(page: Page): Promise<void> {
  await page.locator('.db-shell').waitFor({ timeout: 60_000 });
  await page.locator('.squisq-status-item').first().waitFor({ timeout: 60_000 });
}
/**
 * Let the browser deliver the selectionchange a click or caret key queued.
 * ProseMirror reads the caret from that event, so a key pressed in the same
 * millisecond acts on the previous selection: a speed no person reaches, and
 * a split title no person would see.
 */
async function settleSelection(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))),
  );
}
async function createDocument(
  page: Page,
  name: string,
  text: string,
  mobile = false,
): Promise<void> {
  if (mobile) await page.getByRole('button', { name: 'More templates', exact: true }).click();
  const editor = await createNamedDocument(page, name, { openGallery: mobile });
  await page.keyboard.insertText(text);
  await expect(editor).toContainText(text);
  // Reload is the durable-save assertion. Merely seeing text in the editor or
  // clicking two file rows back-to-back does not establish a completed transition.
  await page.reload();
  await ready(page);
  await expect(page.locator('.ProseMirror')).toContainText(text);
}
async function exportDialog(page: Page): Promise<void> {
  await openDocumentAction(page, 'Export');
  await page.getByRole('menuitem', { name: 'Export document...' }).click();
  await page.getByRole('dialog', { name: 'Export Document' }).waitFor();
}
/** Export with the dialog's defaults and return the saved file's path. */
async function saveExport(page: Page, label: string, fileName: string): Promise<string> {
  await dismiss(page);
  await exportDialog(page);
  const dialog = page.getByRole('dialog', { name: 'Export Document' });
  await dialog.getByRole('radio', { name: label, exact: true }).click();
  const pending = page.waitForEvent('download', { timeout: 60_000 });
  await dialog.getByRole('button', { name: /Save .* to Downloads/ }).click();
  const destination = path.join(output, 'downloads', fileName);
  await (await pending).saveAs(destination);
  // Earlier builds kept Export open after downloading.
  await dismiss(page);
  return destination;
}
/**
 * Replace the active document through Source view. Monaco may expose an
 * offscreen textarea when Chromium uses EditContext, so click the visible text
 * surface and send ordinary user keystrokes.
 */
async function replaceSource(page: Page, markdown: string): Promise<void> {
  await showSourceView(page);
  // Let the source editor finish mounting before pasting a large fixture.
  // A text area remains usable on builds where Monaco never loads.
  const lines = page.locator('.monaco-editor .view-lines').first();
  const ready = await lines.waitFor({ state: 'visible', timeout: 12_000 }).then(
    () => true,
    () => false,
  );
  const textarea = page.locator('textarea[data-testid="raw-editor"]');
  if (!ready && (await textarea.isVisible())) {
    await textarea.fill(markdown);
    return;
  }
  await lines.click({ timeout: 45_000 });
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText(markdown);
}
/** Source view's text. Monaco renders spaces as NBSP. */
async function readSource(page: Page): Promise<string> {
  await showSourceView(page);
  const raw = page.getByTestId('raw-editor').first();
  await raw.waitFor({ state: 'visible', timeout: 45_000 });
  if (await raw.evaluate((element) => element.tagName === 'TEXTAREA')) return raw.inputValue();
  const lines = page.locator('.monaco-editor .view-lines').first();
  await lines.waitFor({ state: 'visible', timeout: 45_000 });
  return (await lines.innerText()).replace(/\u00a0/g, ' ');
}
/** Concatenated text of a parsed Markdown tree, in document order. */
function plainText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const record = node as { value?: unknown; children?: unknown };
  const own = typeof record.value === 'string' ? record.value : '';
  const children = Array.isArray(record.children) ? record.children.map(plainText).join('') : '';
  return own + children;
}
async function readBack(file: string): Promise<string> {
  const bytes = await readFile(file);
  if (file.endsWith('.pdf')) return plainText(await pdfToMarkdownDoc(new Uint8Array(bytes)));
  if (file.endsWith('.docx')) {
    return plainText(await docxToMarkdownDoc(new Blob([new Uint8Array(bytes)])));
  }
  return bytes.toString('utf8');
}

await mkdir(output, { recursive: true });
await mkdir(path.join(output, 'downloads'), { recursive: true });
const browser = await chromium.launch();
try {
  if (phases.includes('pages')) {
    const routes = [
      '/apps/',
      '/web/',
      '/desktop/',
      '/vscode/',
      '/cli/',
      '/formats/',
      '/docs/',
      '/privacy/',
      '/terms/',
    ];
    for (const profile of [
      { name: 'desktop-light', width: 1440, height: 1000, theme: 'light' as const },
      { name: 'desktop-dark', width: 1440, height: 1000, theme: 'dark' as const },
      { name: 'phone-light', width: 390, height: 844, theme: 'light' as const },
      { name: 'phone-small', width: 320, height: 640, theme: 'light' as const },
    ]) {
      const context = await browser.newContext({
        viewport: { width: profile.width, height: profile.height },
        colorScheme: profile.theme,
        isMobile: profile.width < 500,
        hasTouch: profile.width < 500,
      });
      const page = await context.newPage();
      watch(page);
      for (const route of routes) {
        const name = `${profile.name}-${route.split('/')[1]}`;
        await step(name, page, async () => {
          const response = await page.goto(`${base}${route}`, { waitUntil: 'load' });
          expect(response?.status()).toBe(200);
          if (route === '/desktop/') {
            await page
              .getByText('Finding the latest installers…')
              .waitFor({ state: 'hidden', timeout: 25_000 });
          }
          const anchors = await page.locator('a[href]').evaluateAll((elements) =>
            elements.map((e) => ({
              href: (e as HTMLAnchorElement).href,
              text: (e as HTMLElement).innerText,
            })),
          );
          for (const anchor of anchors) {
            if (!/^https?:/.test(anchor.href)) continue;
            const sources = links.get(anchor.href) ?? new Set<string>();
            sources.add(route);
            links.set(anchor.href, sources);
          }
          return {
            response: response?.status(),
            ...((await capture(page, name, true, true)) as object),
          };
        });
      }
      if (profile.name === 'desktop-light') {
        await step('not-found', page, async () => {
          const response = await page.goto(`${base}/ship-review-missing-page/`);
          return {
            status: response?.status(),
            ...((await capture(page, 'not-found', true, true)) as object),
          };
        });
      }
      await context.close();
    }
    const linkChecks: Array<Record<string, unknown>> = [];
    const context = await browser.newContext();
    for (const [href, sources] of links) {
      try {
        const url = new URL(href);
        const response = await context.request.head(href, { timeout: 20_000 });
        linkChecks.push({
          href,
          sources: [...sources],
          status: response.status(),
          finalUrl: response.url(),
          internal: url.origin === new URL(base).origin,
        });
        await response.dispose();
      } catch (error) {
        linkChecks.push({ href, sources: [...sources], error: String(error) });
      }
    }
    await writeFile(path.join(output, 'links.json'), JSON.stringify(linkChecks, null, 2));
    await context.close();
  }
  if (phases.includes('app')) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      colorScheme: 'light',
      acceptDownloads: true,
    });
    const page = await context.newPage();
    watch(page);
    await step('fresh-app', page, async () => {
      await page.goto(base);
      await ready(page);
      return capture(page, 'fresh-app');
    });
    await step('start-writing', page, async () => {
      await page.locator('.db-welcome-gateway-cta').click();
      await page.locator('[contenteditable="true"]').first().waitFor();
      return capture(page, 'start-writing');
    });
    for (const name of [
      'Insert',
      'More actions',
      'Version history',
      'Custom layouts',
      'View: Write',
      'Document settings',
      'Attachments',
    ]) {
      await step(`control-${name.replace(/[^a-zA-Z0-9]+/g, '-')}`, page, async () => {
        const toolbar = page.getByRole('toolbar', { name: 'Formatting toolbar' });
        const control = toolbar
          .getByRole('button', { name, exact: true })
          .or(toolbar.getByRole('checkbox', { name, exact: true }));
        await control.click();
        const detail = await capture(page, `control-${name.replace(/[^a-zA-Z0-9]+/g, '-')}`);
        await dismiss(page);
        if (name === 'Attachments') await control.click();
        return detail;
      });
    }
    await step('create-and-edit', page, async () => {
      await createDocument(page, 'ship-review', 'Ship review persistence marker.');
      await page.getByRole('treeitem', { name: WELCOME_ROW_TEXT }).click();
      await expect(page.locator('.ProseMirror')).toContainText(
        /Welcome to DocBlocks|Write in plain Markdown/,
      );
      await page.locator('.db-tree-row', { hasText: 'ship-review' }).click();
      await expect(page.locator('[contenteditable="true"]').first()).toContainText(
        'Ship review persistence marker.',
      );
      await page.reload();
      await ready(page);
      await expect(page.locator('[contenteditable="true"]').first()).toContainText(
        'Ship review persistence marker.',
      );
      return capture(page, 'persisted-document');
    });
    await step('source-round-trip', page, async () => {
      await replaceSource(
        page,
        '# Ship review\n\nPersistence marker and **bold text**.\n\n## Checklist\n\n- First item\n- Second item\n\n| Item | Status |\n| --- | --- |\n| Export | Ready |\n\n```js\nconst answer = 42;\n```\n',
      );
      await showWriteView(page);
      await expect(page.locator('[contenteditable="true"]').first()).toContainText(
        'Persistence marker',
      );
      await expect(page.locator('[contenteditable="true"] strong')).toContainText('bold text');
      await expect(page.locator('[contenteditable="true"]').first()).not.toContainText(
        'Ship review persistence marker.',
      );
      return capture(page, 'source-round-trip');
    });
    for (const [label, extension] of [
      ['Markdown', 'md'],
      ['Word', 'docx'],
      ['PDF', 'pdf'],
      ['PowerPoint', 'pptx'],
      ['EPUB', 'epub'],
      ['HTML', 'html'],
    ]) {
      await step(`download-${extension}`, page, async () => {
        await dismiss(page);
        await exportDialog(page);
        const dialog = page.getByRole('dialog', { name: 'Export Document' });
        await dialog.getByRole('radio', { name: label, exact: true }).click();
        await capture(page, `export-options-${extension}`, false);
        const pending = page.waitForEvent('download', { timeout: 60_000 });
        await dialog.getByRole('button', { name: /Save .* to Downloads/ }).click();
        const download = await pending;
        const name = download.suggestedFilename();
        await download.saveAs(path.join(output, 'downloads', name));
        const bytes = await readFile(path.join(output, 'downloads', name));
        expect(bytes.length).toBeGreaterThan(20);
        expect(name.endsWith(`.${extension}`)).toBe(true);
        return {
          name,
          bytes: bytes.length,
          prefix: bytes.subarray(0, 12).toString('hex'),
          failure: await download.failure(),
        };
      });
    }
    await step('rename-file-keyboard', page, async () => {
      await dismiss(page);
      const row = page.locator('.db-tree-row', { hasText: 'ship-review' });
      await row.click();
      await row.press('F2');
      const input = page.locator('.db-tree-rename-input');
      await input.fill('ship-review-renamed.md');
      await input.press('Enter');
      await expect(page.locator('.db-tree-row', { hasText: 'ship-review-renamed' })).toBeVisible();
      await expect(page).toHaveURL(/ship-review-renamed\.md$/);
      await page.reload();
      await ready(page);
      await expect(page.locator('[contenteditable="true"]').first()).toContainText(
        'Persistence marker',
      );
      return capture(page, 'renamed-document');
    });
    await step('workspace-backup', page, async () => {
      await page.locator('.db-ws-settings-btn').click();
      const pending = page.waitForEvent('download');
      await page.getByRole('menuitem', { name: 'Back up this workspace', exact: true }).click();
      const download = await pending;
      await download.saveAs(path.join(output, 'downloads', download.suggestedFilename()));
      return { name: download.suggestedFilename(), failure: await download.failure() };
    });
    await step('settings-keyboard-and-preferences', page, async () => {
      await page.locator('.db-app-menu-btn').click();
      await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Settings' });
      await dialog.getByRole('radio', { name: 'Dark', exact: true }).check();
      await dialog.getByRole('slider', { name: 'Text size' }).fill('20');
      const detail = await capture(page, 'settings-dark');
      const escapes: string[] = [];
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press('Tab');
        if (!(await dialog.evaluate((e) => e.contains(document.activeElement))))
          escapes.push(await page.evaluate(() => document.activeElement?.outerHTML ?? 'none'));
      }
      await page.keyboard.press('Escape');
      const focus = await page.evaluate(() => ({
        tag: document.activeElement?.tagName,
        label: document.activeElement?.getAttribute('aria-label'),
        text: document.activeElement?.textContent?.slice(0, 80),
      }));
      await page.reload();
      await ready(page);
      return {
        detail,
        tabEscapes: escapes,
        focusAfterEscape: focus,
        theme: await page.locator('html').getAttribute('data-db-theme'),
        font: await page
          .locator('.squisq-editor-shell')
          .evaluate((e) => getComputedStyle(e).getPropertyValue('--squisq-write-text-size')),
      };
    });
    await step('offline-reload', page, async () => {
      await page.waitForFunction(
        () => !!navigator.serviceWorker?.controller,
        {},
        { timeout: SERVICE_WORKER_TIMEOUT },
      );
      await context.setOffline(true);
      try {
        await page.reload();
        await ready(page);
        await expect(page.locator('[contenteditable="true"]').first()).toContainText(
          'Persistence marker',
        );
        return capture(page, 'offline-reload', false);
      } finally {
        await context.setOffline(false);
      }
    });
    await context.close();
  }
  if (phases.includes('sharing')) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const recipientContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    watch(page);
    const recipient = await recipientContext.newPage();
    watch(recipient);
    try {
      await page.goto(base);
      await ready(page);
      await page.locator('.db-welcome-gateway-cta').click();
      await createDocument(page, 'share-review', 'Shared document verification.');
      const openShare = async () => {
        await page.getByRole('button', { name: 'Export and share' }).click();
        await page.getByRole('menuitem', { name: 'Share link with content embedded...' }).click();
        await page.getByRole('button', { name: 'Copy link', exact: true }).click();
        return page.evaluate(() => navigator.clipboard.readText());
      };
      await step('share-text-round-trip', recipient, async () => {
        const url = await openShare();
        await recipient.goto(url);
        await ready(recipient);
        await expect(recipient.locator('.ProseMirror')).toContainText(
          'Shared document verification.',
        );
        return capture(recipient, 'shared-text-recipient');
      });
      await step('share-keyboard-containment', page, async () => {
        const dialog = page.getByRole('dialog', { name: 'Share document' });
        await capture(page, 'share-dialog');
        const focus: Array<{ inside: boolean; tag?: string; label?: string | null }> = [];
        try {
          await dialog.getByRole('button', { name: /Copy link|Copied/, exact: true }).focus();
          for (let i = 0; i < 16; i++) {
            await page.keyboard.press('Tab');
            focus.push(
              await page.evaluate(() => ({
                inside: !!document.activeElement?.closest('[role="dialog"]'),
                tag: document.activeElement?.tagName,
                label: document.activeElement?.getAttribute('aria-label'),
              })),
            );
          }
          await writeFile(path.join(output, 'share-focus.json'), JSON.stringify(focus, null, 2));
          expect(
            focus.filter((item) => !item.inside),
            'Tab must remain in the share dialog',
          ).toHaveLength(0);
          return { focus };
        } finally {
          await page.keyboard.press('Escape');
        }
      });
      await step('share-image-omission', recipient, async () => {
        // Synthetic local media; no personal files or external images are used.
        const dataUrl = await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          canvas.width = 240;
          canvas.height = 120;
          const context = canvas.getContext('2d');
          if (!context) throw new Error('Canvas is unavailable');
          context.fillStyle = '#175bb8';
          context.fillRect(0, 0, 240, 120);
          context.fillStyle = 'white';
          context.font = '18px sans-serif';
          context.fillText('Review image', 24, 66);
          return canvas.toDataURL('image/png');
        });
        await page.locator('.ProseMirror').click();
        await page.keyboard.press(DOCUMENT_END_KEY);
        await page.keyboard.press('Enter');
        await page
          .locator('.squisq-toolbar input[type="file"]')
          .first()
          .setInputFiles({
            name: 'review-image.png',
            mimeType: 'image/png',
            buffer: Buffer.from(dataUrl.split(',')[1], 'base64'),
          });
        await expect(page.locator('.ProseMirror img')).toHaveJSProperty('naturalWidth', 240);
        await page.reload();
        await ready(page);
        await expect(page.locator('.ProseMirror img')).toHaveJSProperty('naturalWidth', 240);
        await capture(page, 'shared-image-source', false);
        const url = await openShare();
        await expect(page.getByRole('dialog', { name: 'Share document' })).toContainText(
          'Images are excluded from share links.',
        );
        await recipient.goto(url);
        await ready(recipient);
        await expect(recipient.locator('.ProseMirror')).toContainText(
          'Shared document verification.',
        );
        await capture(recipient, 'shared-image-recipient');
        await expect(recipient.locator('.ProseMirror img')).toHaveCount(0);
        await expect(recipient.getByRole('img', { name: /Image unavailable/ })).toHaveCount(0);
        await expect(recipient.locator('.ProseMirror')).toContainText('review image');
        await page.reload();
        await ready(page);
        await expect(page.locator('.ProseMirror img')).toHaveJSProperty('naturalWidth', 240);
      });
    } finally {
      await context.close();
      await recipientContext.close();
    }
  }
  if (phases.includes('video')) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    watch(page);
    try {
      await page.goto(base);
      await ready(page);
      await page.locator('.db-welcome-gateway-cta').click();
      await createDocument(page, 'video-review', 'Video review.');
      await replaceSource(
        page,
        '# Video review\n\nA clear opening sentence.\n\n## Second section\n\n- First item\n- Second item\n',
      );
      await showWriteView(page);
      await expect(page.locator('.ProseMirror')).toContainText('A clear opening sentence.');
      for (const animations of ['enabled', 'disabled']) {
        await step(`video-${animations}`, page, async () => {
          try {
            await page.getByRole('button', { name: 'Export and share' }).click();
            await page.getByRole('menuitem', { name: 'Export video...' }).click();
            await page.getByRole('dialog', { name: 'Export Video' }).waitFor({ timeout: 30_000 });
            await page
              .getByRole('dialog')
              .locator('summary', { hasText: 'Advanced options' })
              .click();
            await page.getByRole('combobox', { name: 'Animations and transitions' }).selectOption({
              label: animations === 'enabled' ? 'Enabled' : 'Disabled — smaller files',
            });
            await capture(page, `video-${animations}-options`, false);
            await page.getByRole('button', { name: 'Export Video', exact: true }).click();
            await page
              .getByRole('button', { name: 'Save MP4 to Downloads', exact: true })
              .waitFor({ timeout: 60_000 });
            await capture(page, `video-${animations}-complete`, false);
            const pending = page.waitForEvent('download');
            await page.getByRole('button', { name: 'Save MP4 to Downloads', exact: true }).click();
            const download = await pending;
            const destination = path.join(output, 'downloads', `video-${animations}.mp4`);
            await download.saveAs(destination);
            const bytes = await readFile(destination);
            expect(bytes.length).toBeGreaterThan(1000);
            expect(bytes.subarray(4, 8).toString()).toBe('ftyp');
            return { file: destination, bytes: bytes.length, requiresVisualReview: true };
          } finally {
            const close = page.getByRole('button', { name: 'Close export dialog' });
            if (await close.isVisible()) await close.click();
          }
        });
      }
    } finally {
      await context.close();
    }
  }
  if (phases.includes('mobile')) {
    for (const profile of [
      { name: 'phone', width: 390, height: 844 },
      { name: 'small-phone', width: 320, height: 640 },
      { name: 'tablet', width: 768, height: 1024 },
    ]) {
      const context = await browser.newContext({
        viewport: { width: profile.width, height: profile.height },
        isMobile: true,
        hasTouch: true,
      });
      const page = await context.newPage();
      watch(page);
      await step(`${profile.name}-edit-export`, page, async () => {
        await page.goto(base);
        await ready(page);
        await createDocument(page, 'mobile-review', 'Mobile review text.', true);
        const editor = await capture(page, `${profile.name}-editing`);
        await exportDialog(page);
        const dialog = await capture(page, `${profile.name}-export`);
        await page.getByRole('radio', { name: 'Markdown', exact: true }).click();
        const pending = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Save MD to Downloads', exact: true }).click();
        const download = await pending;
        const destination = path.join(output, 'downloads', `${profile.name}.md`);
        await download.saveAs(destination);
        // The heading seeded by the creation dialog must survive intact. A bare
        // containment check passed while the typed text had split the heading
        // into "# mobile-revi" and "# Mobile review text.ew".
        expect(await readFile(destination, 'utf8')).toMatch(
          /^# mobile-review\s*\n\s*\nMobile review text\.\s*$/,
        );
        return { editor, dialog, download: download.suggestedFilename() };
      });
      await context.close();
    }
  }
  if (phases.includes('browsers')) {
    for (const engine of [
      { name: 'firefox', type: firefox },
      { name: 'webkit', type: webkit },
    ]) {
      const engineBrowser = await engine.type.launch();
      try {
        const engineContext = await engineBrowser.newContext({
          viewport: { width: 1280, height: 900 },
        });
        const page = await engineContext.newPage();
        watch(page);
        await step(`${engine.name}-persistence`, page, async () => {
          await page.goto(base);
          await ready(page);
          await page.locator('.db-welcome-gateway-cta').click();
          await createDocument(page, 'browser-review', 'Browser persistence check');
          await page.getByRole('treeitem', { name: WELCOME_ROW_TEXT }).click();
          await expect(page.locator('.ProseMirror')).toContainText(
            /Welcome to DocBlocks|Write in plain Markdown/,
          );
          await page.locator('.db-tree-row', { hasText: 'browser-review' }).click();
          await expect(page.locator('.ProseMirror')).toContainText('Browser persistence check');
          await page.reload();
          await ready(page);
          await expect(page.locator('.ProseMirror')).toContainText('Browser persistence check');
          return capture(page, `${engine.name}-persisted`);
        });
      } finally {
        await engineBrowser.close();
      }
    }
  }
  if (phases.includes('fidelity')) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      // Installation is measured separately; do not let speculative precaching
      // compete with the editor responsiveness and export fidelity checks.
      serviceWorkers: 'block',
    });
    const page = await context.newPage();
    watch(page);
    try {
      await page.goto(base);
      await ready(page);
      await page.locator('.db-welcome-gateway-cta').click();
      // Every exporter must carry each script through, or say that it cannot.
      // A silent "?" in a PDF is the failure this step exists to catch.
      await step('unicode-export', page, async () => {
        await createDocument(page, 'unicode-review', 'Unicode export check.');
        await replaceSource(
          page,
          `# Unicode review\n\n${UNICODE_SAMPLES.map(([script, text]) => `${script}: ${text}`).join('\n\n')}\n`,
        );
        await showWriteView(page);
        await expect(page.locator('.ProseMirror')).toContainText(UNICODE_SAMPLES[1][1]);
        // PDF import can read short aligned lines back as a table and drop the
        // spaces between words, so compare with all whitespace removed.
        const compact = (value: string) => value.replace(/\s+/g, '');
        const missing: Record<string, string[]> = {};
        for (const [label, extension] of [
          ['Markdown', 'md'],
          ['Word', 'docx'],
        ]) {
          const text = compact(
            await readBack(await saveExport(page, label, `unicode-review.${extension}`)),
          );
          missing[label] = UNICODE_SAMPLES.filter(
            ([, sample]) => !text.includes(compact(sample)),
          ).map(([script]) => script);
        }
        await exportDialog(page);
        const dialog = page.getByRole('dialog', { name: 'Export Document' });
        await dialog.getByRole('radio', { name: 'PDF', exact: true }).click();
        const pdfOutcome = Promise.race([
          page.waitForEvent('download', { timeout: 60_000 }).then((download) => ({ download })),
          dialog
            .getByRole('alert')
            .filter({ hasText: 'PDF was not saved' })
            .waitFor({ timeout: 60_000 })
            .then(() => ({ blocked: true as const })),
        ]);
        await dialog.getByRole('button', { name: /Save .* to Downloads/ }).click();
        const outcome = await pdfOutcome;
        const pdfBlocked = 'blocked' in outcome;
        if ('download' in outcome) {
          const file = path.join(output, 'downloads', 'unicode-review.pdf');
          await outcome.download.saveAs(file);
          const text = compact(await readBack(file));
          missing.PDF = UNICODE_SAMPLES.filter(([, sample]) => !text.includes(compact(sample))).map(
            ([script]) => script,
          );
        }
        await capture(page, 'unicode-export', false);
        await writeFile(
          path.join(output, 'unicode-export-detail.json'),
          JSON.stringify({ missing, pdfBlocked }, null, 2),
        );
        expect(missing, 'scripts lost per export format').toEqual({
          Markdown: [],
          Word: [],
          ...(pdfBlocked ? {} : { PDF: [] }),
        });
        await dismiss(page);
        return { missing, pdfBlocked };
      });
      // Rich cells use sanitized HTML within GFM rows. Their task structure
      // must survive view changes as well as the visible text.
      await step('table-cell-list', page, async () => {
        await createDocument(page, 'table-review', 'Before the table');
        const editor = page.locator('.ProseMirror');
        await editor.getByText('Before the table').click();
        await page.keyboard.press('End');
        await page.getByRole('button', { name: 'Insert' }).click();
        await page.getByRole('menuitem', { name: 'Table' }).click();
        await editor.locator('th, td').first().click();
        await page.getByRole('button', { name: 'Insert' }).click();
        await page.getByRole('menuitem', { name: 'Task List' }).click();
        const checkboxes = () =>
          editor.locator('th, td').first().locator('input[type="checkbox"]').count();
        const before = await editor.locator('th, td').first().innerText();
        // Task List inserts one empty item (it inserted three placeholders
        // before 2.8): count what is there rather than a fixed number.
        const checkboxesBefore = await checkboxes();
        await page.screenshot({ path: path.join(output, 'table-cell-list-before.png') });
        const markdown = await readSource(page);
        await showWriteView(page);
        const after = await editor.locator('th, td').first().innerText();
        const checkboxesAfter = await checkboxes();
        await capture(page, 'table-cell-list', false);
        await writeFile(
          path.join(output, 'table-cell-list-detail.json'),
          JSON.stringify({ before, after, checkboxesBefore, checkboxesAfter, markdown }, null, 2),
        );
        expect(checkboxesBefore, 'a task list in the cell').toBeGreaterThanOrEqual(1);
        expect(checkboxesAfter, 'task items after Source and back').toBe(checkboxesBefore);
        expect(markdown).not.toMatch(/Task 1\s*Task 2/);
        return {
          before,
          after,
          checkboxesBefore,
          checkboxesAfter,
          markdown: markdown.slice(0, 400),
        };
      });
      await step('long-document-typing', page, async () => {
        await createDocument(page, 'long-review', 'Long document check.');
        const sections = Array.from(
          { length: LONG_DOCUMENT_SECTIONS },
          (_, index) =>
            `## Section ${index + 1}\n\nParagraph ${index + 1} has **bold**, _italic_, and \`code\`. Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor.\n\n- First item\n- Second item`,
        );
        await replaceSource(page, `# Long review\n\n${sections.join('\n\n')}\n`);
        await showWriteView(page);
        await page
          .locator('.ProseMirror h2')
          .nth(LONG_DOCUMENT_SECTIONS - 1)
          .waitFor({ timeout: 60_000 });
        await page.locator('.ProseMirror h1').first().click();
        await page.keyboard.press('End');
        await settleSelection(page);
        const samples: number[] = [];
        for (let index = 0; index < 21; index++) {
          const started = Date.now();
          await page.keyboard.type('x');
          await page.evaluate(
            () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
          );
          samples.push(Date.now() - started);
        }
        samples.sort((a, b) => a - b);
        const typing = { medianMs: samples[10], p95Ms: samples[19] };
        const status = await page.locator('.squisq-status-item').allInnerTexts();
        await writeFile(
          path.join(output, 'long-document-typing-detail.json'),
          JSON.stringify({ typing, status, samples, sections: LONG_DOCUMENT_SECTIONS }, null, 2),
        );
        expect(typing.medianMs, 'median keystroke-to-frame').toBeLessThan(TYPING_BUDGET_MS);
        return { typing, status };
      });
    } finally {
      await context.close();
    }
  }
  if (phases.includes('firstvisit')) {
    // A measurement, not an assertion: what a fresh profile downloads, and how
    // long until the service worker controls the page and offline reload works.
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    watch(page);
    const network = await context.newCDPSession(page);
    await network.send('Network.enable');
    const responses = new Map<string, string>();
    let pageBytes = 0;
    network.on('Network.responseReceived', (event) => {
      responses.set(event.requestId, event.response.url);
    });
    network.on('Network.loadingFinished', (event) => {
      pageBytes += event.encodedDataLength;
    });
    const megabytes = (bytes: number) => Math.round(bytes / 1e5) / 10;
    try {
      await step('first-visit-cost', page, async () => {
        const started = Date.now();
        await page.goto(base);
        await ready(page);
        const readyMs = Date.now() - started;
        const bytesAtReady = pageBytes;
        await page.waitForFunction(
          () => !!navigator.serviceWorker?.controller,
          {},
          { timeout: SERVICE_WORKER_TIMEOUT },
        );
        const controlledMs = Date.now() - started;
        const storageBytes = await page.evaluate(
          async () => (await navigator.storage.estimate()).usage ?? 0,
        );
        const precached = await page.evaluate(async () => {
          let count = 0;
          for (const name of await caches.keys()) {
            count += (await (await caches.open(name)).keys()).length;
          }
          return count;
        });
        return {
          readyMs,
          controlledMs,
          pageMBAtReady: megabytes(bytesAtReady),
          pageMBAtControl: megabytes(pageBytes),
          storageMB: megabytes(storageBytes),
          precachedEntries: precached,
          proofingFetchesByPage: [...responses.values()].filter((url) => url.includes('/harper/'))
            .length,
        };
      });
    } finally {
      await context.close();
    }
  }
  if (phases.includes('firsttask')) {
    // A new visitor's first job as they would do it: name a document on the
    // welcome screen, start typing, then click the empty page and type again.
    // createDocument() uses the file tree and fill(), which never asks where
    // focus and the caret land. The dark pass also scans Export, whose hints
    // only the light theme had been checked against.
    for (const theme of ['light', 'dark'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 1000 },
        colorScheme: theme,
      });
      const page = await context.newPage();
      watch(page);
      try {
        await step(`first-task-${theme}`, page, async () => {
          await page.goto(base);
          await ready(page);
          await page.getByRole('button', { name: 'More templates', exact: true }).click();
          await createNamedDocument(page, 'First task', { openGallery: true });
          const editor = page.locator('.ProseMirror');
          await expect(editor.locator('h1')).toHaveText('First task');
          await page.waitForTimeout(PERSON_PAUSE_MS);
          const focusedAfterCreate = await editor.evaluate((element) =>
            element.contains(document.activeElement),
          );
          await page.keyboard.type('Typed at once.', { delay: 40 });
          const box = await editor.boundingBox();
          if (!box) throw new Error('The editor has no box to click.');
          // Well below the seeded title: the blank page a person clicks to start.
          await page.mouse.click(box.x + box.width / 2, box.y + 300);
          await settleSelection(page);
          await page.waitForTimeout(PERSON_PAUSE_MS);
          await page.keyboard.type('Typed after clicking the page.', { delay: 40 });
          await page.waitForTimeout(PERSON_PAUSE_MS);
          const blocks = await editor.evaluate((element) =>
            Array.from(element.children, (child) => ({
              tag: child.tagName,
              text: child.textContent ?? '',
            })),
          );
          const typedAtOnceKept = blocks.some((block) => block.text.includes('Typed at once.'));
          const clickedTextInBody = blocks.some(
            (block) => block.tag !== 'H1' && block.text.includes('Typed after clicking'),
          );
          const detail = { focusedAfterCreate, typedAtOnceKept, clickedTextInBody, blocks };
          await capture(page, `first-task-${theme}`);
          if (!focusedAfterCreate || !typedAtOnceKept || !clickedTextInBody) {
            throw new Error(
              `First document did not take typing as written: ${JSON.stringify(detail)}`,
            );
          }
          return detail;
        });
        await step(`first-task-export-${theme}`, page, async () => {
          await dismiss(page);
          await exportDialog(page);
          return capture(page, `first-task-export-${theme}`);
        });
      } finally {
        await context.close();
      }
    }
  }
  if (phases.includes('regressions')) {
    // Bugs the 2026-12-24 teardown found by eye. Each step gets a fresh
    // profile, so one failure cannot change what the next one sees.
    const CHECKLIST =
      '# Kitchen remodel\n\nWe start on Monday.\n\n- [x] Pick tile\n- [ ] Call plumber\n';
    const desktop = { viewport: { width: 1440, height: 900 } };
    const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
    const check = async (
      name: string,
      options: Parameters<typeof browser.newContext>[0],
      action: (page: Page) => Promise<unknown>,
    ): Promise<void> => {
      const context = await browser.newContext({ serviceWorkers: 'block', ...options });
      const page = await context.newPage();
      watch(page);
      try {
        await step(name, page, async () => {
          await page.goto(base);
          await ready(page);
          return action(page);
        });
      } finally {
        await context.close();
      }
    };
    const pasteDocument = async (page: Page, markdown: string): Promise<void> => {
      await page.getByRole('button', { name: /^Paste (or drop something|text)$/ }).click();
      const dialog = page.getByRole('dialog').last();
      await dialog.locator('textarea').first().fill(markdown);
      await dialog
        .getByRole('button', { name: /^(Make|Create|Add|Open)/ })
        .last()
        .click();
      await dialog.waitFor({ state: 'hidden', timeout: 20_000 });
      await page.locator('.ProseMirror h1').waitFor();
      await page.waitForTimeout(PERSON_PAUSE_MS);
    };
    const openWelcomeDocument = async (page: Page): Promise<void> => {
      await page.getByRole('button', { name: 'Tour the welcome document', exact: true }).click();
      await page.locator('.ProseMirror h1').waitFor();
      await page.waitForTimeout(PERSON_PAUSE_MS);
    };

    // Insert puts the table below the list. It used to land inside the bullet,
    // and saving then ran its cells together into the bullet's text.
    await check('table-in-list-is-saved', desktop, async (page) => {
      await pasteDocument(page, '# Trip\n\n- Budget\n');
      await page.locator('.ProseMirror li').last().click();
      await page.keyboard.press('End');
      await page.getByRole('button', { name: 'Insert', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Table', exact: true }).click();
      await expect(page.locator('.ProseMirror table')).toHaveCount(1);
      await page.keyboard.type('Cost');
      await page.waitForTimeout(PERSON_PAUSE_MS);
      const markdown = await readSource(page);
      await showWriteView(page);
      await capture(page, 'table-in-list', false);
      expect(markdown, 'the table in Source').toMatch(/\|\s*-{3}/);
      return { markdown };
    });

    // A reader has to be able to tell done from not done wherever it is shown.
    await check('checklist-keeps-checkboxes', desktop, async (page) => {
      await pasteDocument(page, CHECKLIST);
      const marks: Record<string, number> = {};
      // Count what is on screen in every frame: Document renders in an iframe,
      // and the editor keeps its own hidden copy of the list behind it.
      const countMarks = async (scope: Page): Promise<number> => {
        let count = -1;
        await expect(async () => {
          const frames = await Promise.all(
            scope.frames().map((frame) =>
              frame.evaluate(() => {
                const text = document.body.innerText;
                const boxes = Array.from(
                  document.querySelectorAll<HTMLElement>(
                    'input[type="checkbox"], [role="checkbox"]',
                  ),
                ).filter((element) => element.checkVisibility());
                return {
                  shown: text.includes('Call plumber'),
                  marks: boxes.length + (text.match(/[\u2610\u2611\u2612]/g) ?? []).length,
                };
              }),
            ),
          );
          expect(frames.some((frame) => frame.shown)).toBe(true);
          count = frames.reduce((total, frame) => total + frame.marks, 0);
        }).toPass({ timeout: 12_000 });
        return count;
      };
      // The control: Write shows both, so the count itself is known to work.
      marks.Write = await countMarks(page);
      for (const mode of ['Document', 'Page'] as const) {
        await selectUseMode(page, mode);
        await page.waitForTimeout(PERSON_PAUSE_MS);
        await capture(page, `checklist-${mode.toLowerCase()}`, false);
        marks[mode] = await countMarks(page);
      }
      const html = await readFile(await saveExport(page, 'HTML', 'checklist.html'), 'utf8');
      const exported = await page.context().newPage();
      await exported.setContent(html);
      marks['HTML export'] = await countMarks(exported);
      await exported.close();
      expect(marks, 'checkboxes shown for two items').toEqual({
        Write: 2,
        Document: 2,
        Page: 2,
        'HTML export': 2,
      });
      return { marks };
    });

    await check('phone-share-link-shows-document', desktop, async (page) => {
      await pasteDocument(page, CHECKLIST);
      await page.getByRole('button', { name: 'Export and share' }).click();
      await page.getByRole('menuitem', { name: 'Share link with content embedded...' }).click();
      const dialog = page.getByRole('dialog', { name: 'Share document' });
      const url = dialog.locator('textarea, input').first();
      await expect(url).toHaveValue(/^https?:/);
      const recipientContext = await browser.newContext({ serviceWorkers: 'block', ...phone });
      const recipient = await recipientContext.newPage();
      watch(recipient);
      try {
        await recipient.goto(await url.inputValue());
        await ready(recipient);
        const title = recipient.getByText('Kitchen remodel').last();
        await title.waitFor();
        await recipient.waitForTimeout(PERSON_PAUSE_MS);
        await capture(recipient, 'phone-share-link', false);
        const covered = await recipient.evaluate(() => {
          const top = document.elementFromPoint(innerWidth / 3, innerHeight / 2);
          return top?.closest('.squisq-editor-shell') ? null : (top?.className ?? 'nothing');
        });
        expect(covered, 'what covers the shared document').toBeNull();
      } finally {
        await recipientContext.close();
      }
    });

    await check('export-dialog-hides-markup', desktop, async (page) => {
      await openWelcomeDocument(page);
      await exportDialog(page);
      const identity = await page
        .getByRole('dialog', { name: 'Export Document' })
        .locator('.db-export-identity')
        .innerText();
      await capture(page, 'export-dialog-heading', false);
      expect(identity, 'the document heading').not.toContain('{[');
      return { identity };
    });

    await check('phone-document-menu-on-screen', phone, async (page) => {
      await openWelcomeDocument(page);
      const menu = await openViewMenu(page);
      await menu.getByText('Outline', { exact: true }).click();
      await closeViewMenu(page);
      await page.getByRole('button', { name: 'Document actions', exact: true }).click();
      const actions = page.locator('.squisq-toolbar-document-menu').first();
      await actions.waitFor();
      const left = await actions.evaluate((element) => element.getBoundingClientRect().left);
      await capture(page, 'phone-document-menu', false);
      expect(left, 'left edge of the Document actions menu').toBeGreaterThanOrEqual(0);
      return { left };
    });

    await check(
      'home-continue-card-fits',
      { viewport: { width: 1280, height: 720 } },
      async (page) => {
        await openWelcomeDocument(page);
        await page.getByRole('button', { name: 'Home', exact: true }).click();
        const card = page.locator('.db-home-resume');
        await card.waitFor();
        await capture(page, 'home-continue-card', false);
        const { content, box } = await card.evaluate((element) => ({
          content: element.scrollHeight,
          box: element.clientHeight,
        }));
        expect(content, 'text height inside the Continue card').toBeLessThanOrEqual(box);
        return { content, box };
      },
    );

    await check('gallery-types-clear-cards', desktop, async (page) => {
      await page.getByRole('button', { name: 'More templates', exact: true }).click();
      const types = page.locator('.db-new-document-gallery-type');
      await types.waitFor();
      await capture(page, 'gallery-types', false);
      const gap = await types.evaluate((element) => {
        const cards = element.previousElementSibling?.getBoundingClientRect();
        return cards ? Math.round(element.getBoundingClientRect().top - cards.bottom) : null;
      });
      expect(gap, 'space between the cards and the type buttons').toBeGreaterThanOrEqual(8);
      return { gap };
    });
  }
} finally {
  await persist();
  await browser.close();
}
say(`Evidence saved to ${output}`);
const failed = results.filter((result) => result.status === 'failed').length;
say(
  `${results.length} steps recorded; ${failed} failed. Completed captures are not an accessibility pass.`,
);
if (failed > 0) process.exitCode = 1;
