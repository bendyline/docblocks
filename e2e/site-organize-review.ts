/**
 * Organize review — the parts of DocBlocks that are about more than one
 * document: starting a document from the gallery or from pasted text, naming
 * it in the toolbar, and Home, Tasks, the journal, the Unfiled drawer and
 * Quick Jot, which turn folders of Markdown files into lists.
 *
 * The other teardown drivers start from a single document (the journey writes
 * one, the ship review pastes some into Source). The E2E specs assert these
 * flows in CI; this driver walks them like a person, at a person's pace, and
 * keeps a screenshot of every screen for a reviewer to read.
 *
 *   npm run ux:crawl -- --organize               # build, preview, run
 *   npm run ux:crawl -- --organize --no-build    # reuse packages/site/dist
 *
 * Or against an already-serving origin (PowerShell):
 *   $env:LIVE_UX_BASE_URL='https://docblocks.com'
 *   npx tsx e2e/site-organize-review.ts reports/organize
 *
 * Optional ORGANIZE_PHASES=paste,gallery,rename,lists,phone (default all).
 *
 *   paste    The welcome screen's "Paste or drop something": an AI-chat answer
 *            in Markdown and a plain email, each made into a document.
 *   gallery  Every Markdown starter in the New document gallery, made and
 *            looked at (Presentation also as a slideshow), then every other
 *            type chip with its first card.
 *   rename   The toolbar title field: an ordinary rename, a name already
 *            taken, a name with a slash, and an empty name.
 *   lists    Home before and after it has anything to show, a tasks folder
 *            and a journal set up from Home, Quick Jot tasks with dates in
 *            words, every Tasks view, the board, finishing a task, the
 *            details row, the journal, and the Unfiled drawer; Home in dark.
 *   phone    Home, Quick Jot, Tasks and the gallery on a 390 px touch phone.
 *
 * Output: NNN-*.png, organize.json (steps, findings, health) and index.html, a
 * contact sheet. An audit, not a gate: read the screenshots.
 */
import { createDocument, documentTitleField, newDocumentGallery } from './helpers/new-document.js';
import { selectUseMode, selectWriteMode } from './helpers/toolbar.js';
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const BASE_URL = (process.env.LIVE_UX_BASE_URL ?? 'http://127.0.0.1:5240').replace(/\/$/, '');
const STAMP = new Date().toISOString().replace(/[:.]/g, '-');
const OUT_DIR = path.resolve(process.argv[2] ?? `reports/organize-${STAMP}`);
const SUPPORTED_PHASES = ['paste', 'gallery', 'rename', 'lists', 'phone'] as const;
type Phase = (typeof SUPPORTED_PHASES)[number];
const PHASES = (process.env.ORGANIZE_PHASES ?? SUPPORTED_PHASES.join(','))
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean) as Phase[];
if (PHASES.some((name) => !SUPPORTED_PHASES.includes(name))) {
  throw new Error(`ORGANIZE_PHASES must contain only: ${SUPPORTED_PHASES.join(',')}`);
}

const READY_TIMEOUT = 90_000;
/** A person does not act in the frame a menu closes. */
const PERSON_PAUSE_MS = 350;
const MARKDOWN_STARTERS = [
  'Blank',
  'Plan',
  'Report',
  'Meeting notes',
  'Lesson',
  'Resume',
  'Presentation',
  'Budget',
] as const;
/** Words a finished starter should not show a person. */
const PLACEHOLDER_PATTERN =
  /lorem ipsum|\bTODO\b|\bTBD\b|\[(?:your|name|date|insert)[^\]]*\]|undefined|NaN|\{\{/i;

const AI_CHAT_ANSWER = [
  '## Launch plan for the community garden',
  '',
  "Here's a plan you can share with the committee:",
  '',
  '### Goals',
  '',
  '1. **Open by April 12** with 24 raised beds',
  '2. Recruit *15 volunteers* for the first season',
  '3. Keep the budget under $4,000',
  '',
  '### Budget',
  '',
  '| Item | Cost |',
  '| --- | --- |',
  '| Lumber | $1,800 |',
  '| Soil and compost | $950 |',
  '| Irrigation | $700 |',
  '',
  '### Next steps',
  '',
  '- [ ] Confirm the lease with the city',
  '- [ ] Order lumber',
  '- [x] Pick a name',
  '',
  'Let me know if you want this as a timeline too!',
].join('\n');
const PLAIN_EMAIL = [
  'Hi team,',
  '',
  'Thanks for a great offsite. Quick recap of what we agreed:',
  'We move the beta to March 3. Dana owns the pricing page. Sam will send the survey by Friday.',
  '',
  'Cheers,',
  'Alex',
].join('\n');
const TASK_JOTS = [
  'Pay water bill today',
  'Call Priya tomorrow',
  'Renew passport next friday',
  'Book dentist in 3 days',
  'Taxes due 15th of April',
  'Clean the garage',
] as const;

interface StepRecord {
  name: string;
  status: 'completed' | 'failed';
  ms: number;
  screenshots: string[];
  detail?: unknown;
  error?: string;
}
interface Finding {
  severity: 'high' | 'medium' | 'low';
  area: string;
  message: string;
  step?: string;
  evidence?: unknown;
}
interface HealthEntry {
  step: string;
  kind: string;
  text: string;
}

const steps: StepRecord[] = [];
const findings: Finding[] = [];
const health: HealthEntry[] = [];
let currentStep = 'startup';
let currentShots: string[] = [];
let shotCounter = 0;

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}
function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
}
function find(
  severity: Finding['severity'],
  area: string,
  message: string,
  evidence?: unknown,
): void {
  findings.push({ severity, area, message, step: currentStep, evidence });
  say(`  ! ${severity} ${area}: ${message}`);
}
async function persist(): Promise<void> {
  await writeFile(
    path.join(OUT_DIR, 'organize.json'),
    JSON.stringify(
      { baseUrl: BASE_URL, recordedAt: new Date().toISOString(), steps, findings, health },
      null,
      2,
    ),
  );
}
function watch(page: Page): void {
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (error) =>
    health.push({ step: currentStep, kind: 'pageerror', text: error.message }),
  );
  page.on('console', (message) => {
    if (message.type() === 'error') {
      health.push({ step: currentStep, kind: 'console', text: message.text().slice(0, 600) });
    }
  });
  page.on('response', (response) => {
    if (response.status() >= 400) {
      health.push({
        step: currentStep,
        kind: 'http',
        text: `${String(response.status())} ${response.url()}`,
      });
    }
  });
}

/** Sideways overflow of the page and of visible dialogs. */
const OVERFLOW_SCRIPT = `(() => {
  const found = [];
  const over = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  if (over > 2) found.push('page scrolls sideways by ' + over + 'px');
  for (const dialog of document.querySelectorAll('[role="dialog"]')) {
    const rect = dialog.getBoundingClientRect();
    if (rect.width < 1) continue;
    const style = getComputedStyle(dialog);
    if (style.visibility === 'hidden' || style.display === 'none' || dialog.closest('[aria-hidden="true"], [inert]')) continue;
    const label = dialog.getAttribute('aria-label') || dialog.className || 'dialog';
    if (rect.right > innerWidth + 2 || rect.left < -2) found.push(String(label).slice(0, 40) + ' wider than the viewport');
    if (rect.bottom > innerHeight + 2 || rect.top < -2) found.push(String(label).slice(0, 40) + ' taller than the viewport');
  }
  return found;
})()`;

/** Visible text of the open Write document, for placeholder checks. */
const DOCUMENT_TEXT_SCRIPT = `(() => {
  const root = document.querySelector('.ProseMirror');
  return root ? (root.innerText || '').slice(0, 6000) : '';
})()`;

async function shoot(page: Page, name: string, fullPage = false): Promise<string> {
  shotCounter += 1;
  const file = `${String(shotCounter).padStart(3, '0')}-${slug(name)}.png`;
  await page
    .screenshot({ path: path.join(OUT_DIR, file), fullPage, timeout: 30_000, caret: 'initial' })
    .catch((error: unknown) => {
      health.push({ step: currentStep, kind: 'screenshot', text: String(error).slice(0, 300) });
    });
  currentShots.push(file);
  const overflow = (await page.evaluate(OVERFLOW_SCRIPT).catch(() => [])) as string[];
  for (const problem of overflow) find('medium', 'layout', `${name}: ${problem}`);
  return file;
}
async function step(
  name: string,
  page: Page | null,
  action: () => Promise<unknown>,
): Promise<boolean> {
  currentStep = name;
  currentShots = [];
  const started = Date.now();
  try {
    const detail = await action();
    steps.push({
      name,
      status: 'completed',
      ms: Date.now() - started,
      screenshots: currentShots,
      detail,
    });
    say(`  ok   ${name}`);
    await persist();
    return true;
  } catch (error) {
    if (page) await shoot(page, `${name}-failure`).catch(() => undefined);
    steps.push({
      name,
      status: 'failed',
      ms: Date.now() - started,
      screenshots: currentShots,
      error: String(error).slice(0, 1200),
    });
    find(
      'high',
      'organize',
      `${name} failed: ${String(error).split('\n')[0]?.slice(0, 220) ?? ''}`,
    );
    await persist();
    return false;
  }
}

// ---------------------------------------------------------------------------
// Shell helpers
// ---------------------------------------------------------------------------

interface ContextOptions {
  phone?: boolean;
  colorScheme?: 'light' | 'dark';
}
async function newContext(
  browser: Browser,
  { phone = false, colorScheme = 'light' }: ContextOptions = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    deviceScaleFactor: phone ? 2 : 1,
    isMobile: phone,
    hasTouch: phone,
    colorScheme,
    locale: 'en-US',
    acceptDownloads: true,
    permissions: ['clipboard-read', 'clipboard-write'],
    // Offline installation is measured by site-ship-review; a precache per
    // profile here would compete with the lazy chunks this driver waits for.
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  watch(page);
  return { context, page };
}
async function pause(page: Page, ms = PERSON_PAUSE_MS): Promise<void> {
  await page.waitForTimeout(ms);
}
/** Open the site on its welcome screen, the first-run workspace written. */
async function openFresh(page: Page): Promise<void> {
  await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
  await page.locator('.db-shell').waitFor({ state: 'visible', timeout: READY_TIMEOUT });
  await page
    .locator('.db-welcome-gateway')
    .or(page.locator('.squisq-status-item').first())
    .first()
    .waitFor({ state: 'visible', timeout: READY_TIMEOUT });
}
/** Leave the welcome screen through its tour, as the E2E helper does. */
async function tour(page: Page): Promise<void> {
  // Desktop shows the two-pane gateway; phones show a first-run card instead.
  const welcome = page.locator('.db-welcome-gateway, .db-mobile-first-run').first();
  await welcome.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined);
  if (await welcome.isVisible().catch(() => false)) {
    await welcome.getByRole('button', { name: 'Tour the welcome document' }).click();
    await welcome.waitFor({ state: 'detached', timeout: 15_000 });
  }
  await page
    .locator('.squisq-status-item')
    .first()
    .waitFor({ state: 'visible', timeout: READY_TIMEOUT });
  await pause(page, 800);
}
function places(page: Page) {
  return page.getByRole('navigation', { name: 'Home and lists' });
}
function quickJot(page: Page) {
  return page.getByRole('region', { name: 'Quick Jot' });
}
function treeRow(page: Page, filePath: string) {
  return page.locator(
    `.db-tree-row[data-path="${filePath}"], .db-tree-row[data-path="/${filePath}"]`,
  );
}
async function closeOverlays(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const open = page.locator('[role="dialog"]:visible, [role="menu"]:visible');
    if ((await open.count()) === 0) return;
    await page.keyboard.press('Escape');
    await pause(page, 250);
  }
}
async function documentText(page: Page): Promise<string> {
  return (await page.evaluate(DOCUMENT_TEXT_SCRIPT).catch(() => '')) as string;
}
async function openHome(page: Page): Promise<ReturnType<Page['getByRole']>> {
  await places(page).getByRole('button', { name: 'Home' }).click();
  const home = page.getByRole('region', { name: 'Home' });
  // The region mounts with "Loading…" in it; Home is ready when its heading is.
  await home
    .getByRole('heading', { name: 'Home', level: 1 })
    .waitFor({ state: 'visible', timeout: 30_000 });
  await pause(page, 600);
  return home;
}
/** Jot into Quick Jot; resolve with how long the box took to clear (the file write). */
async function jot(
  page: Page,
  text: string,
  as: 'New task from jot' | 'Add jot to journal' | 'New document from jot',
): Promise<number> {
  const field = quickJot(page).getByLabel('Jot something down');
  await field.click();
  await field.fill(text);
  await pause(page);
  const started = Date.now();
  await quickJot(page).getByRole('button', { name: as, exact: true }).click();
  // Poll from here, not with a string waitForFunction: the site's CSP has no
  // 'unsafe-eval', so a string predicate is refused before it ever runs.
  while ((await field.inputValue()) !== '') {
    if (Date.now() - started > 15_000) throw new Error(`The jot "${text}" was never saved`);
    await page.waitForTimeout(100);
  }
  return Date.now() - started;
}

// ---------------------------------------------------------------------------
// Phases
// ---------------------------------------------------------------------------

async function pastePhase(browser: Browser): Promise<void> {
  say('Phase: paste');
  for (const [label, text] of [
    ['ai-chat-markdown', AI_CHAT_ANSWER],
    ['plain-email', PLAIN_EMAIL],
  ] as const) {
    const { context, page } = await newContext(browser);
    try {
      await step(`paste:${label}`, page, async () => {
        await openFresh(page);
        const bring = page.getByRole('button', { name: 'Paste or drop something', exact: true });
        await bring.click();
        const dialog = page.getByRole('dialog', { name: 'Start from something you have' });
        await dialog.waitFor({ state: 'visible' });
        await shoot(page, `paste-${label}-dialog`);
        await dialog.getByLabel('Text for the new document').fill(text);
        await pause(page);
        await shoot(page, `paste-${label}-filled`);
        const started = Date.now();
        await dialog.getByRole('button', { name: 'Create document', exact: true }).click();
        await dialog.waitFor({ state: 'detached', timeout: 20_000 });
        await page.waitForTimeout(2500);
        const shown = await shoot(page, `paste-${label}-result`);
        const url = decodeURIComponent(page.url());
        const title = await page.title();
        const fileName = url.split('/').pop() ?? '';
        if (/untitled|pasted/i.test(fileName)) {
          find('low', 'paste', `${label}: the new document is named "${fileName}"`, { url });
        }
        return { ms: Date.now() - started, url, title, shown };
      });
      await step(`paste:${label}:write`, page, async () => {
        await closeOverlays(page);
        await selectUseMode(page, 'Slideshow').catch(() => undefined);
        // Leave the slideshow for Write to read the document back.
        await selectWriteMode(page, 'Write');
        await page.locator('.ProseMirror').first().waitFor({ state: 'visible', timeout: 20_000 });
        await pause(page, 800);
        await shoot(page, `paste-${label}-write`);
        const body = await documentText(page);
        if (label === 'ai-chat-markdown') {
          if (/\*\*|^#+\s|\|\s*---/m.test(body)) {
            find('high', 'paste', 'Pasted Markdown shows its syntax in Write', body.slice(0, 300));
          }
          if (/Let me know if you want/i.test(body)) {
            find('low', 'paste', 'The chat sign-off ("Let me know if…") is kept in the document');
          }
        }
        return { words: body.split(/\s+/).filter(Boolean).length, head: body.slice(0, 200) };
      });
    } finally {
      await context.close();
    }
  }
}

async function galleryPhase(browser: Browser): Promise<void> {
  say('Phase: gallery');
  const { context, page } = await newContext(browser);
  try {
    await step('gallery:open', page, async () => {
      await openFresh(page);
      await tour(page);
      await page.getByRole('button', { name: 'New File', exact: true }).click();
      const gallery = newDocumentGallery(page);
      await gallery.waitFor({ state: 'visible' });
      await pause(page, 600);
      await shoot(page, 'gallery-markdown');
      const types = await gallery.getByRole('radio').allInnerTexts();
      const cards = await gallery.locator('button').allInnerTexts();
      await gallery.getByRole('button', { name: 'Cancel', exact: true }).click();
      return { types, cards: cards.map((card) => card.replace(/\s+/g, ' ').trim()) };
    });

    for (const starter of MARKDOWN_STARTERS) {
      await step(`gallery:starter:${starter}`, page, async () => {
        await closeOverlays(page);
        const started = Date.now();
        await createDocument(page, `Starter ${starter}`, { starter });
        const ms = Date.now() - started;
        await pause(page, 1200);
        await shoot(page, `starter-${starter}-write`);
        const body = await documentText(page);
        const placeholder = PLACEHOLDER_PATTERN.exec(body);
        if (placeholder) {
          find('medium', 'gallery', `${starter} starter shows "${placeholder[0]}"`);
        }
        if (starter !== 'Blank' && body.split(/\s+/).filter(Boolean).length < 15) {
          find('medium', 'gallery', `${starter} starter is nearly empty`, body.slice(0, 200));
        }
        if (starter === 'Presentation' || starter === 'Report' || starter === 'Budget') {
          await selectUseMode(page, 'Slideshow');
          await pause(page, 1500);
          await shoot(page, `starter-${starter}-slideshow`);
          await closeOverlays(page);
        }
        return { ms, words: body.split(/\s+/).filter(Boolean).length, head: body.slice(0, 160) };
      });
    }

    // Every other type chip: what its cards are, and what its first card makes.
    const gallery = newDocumentGallery(page);
    let typeNames: string[] = [];
    await step('gallery:types', page, async () => {
      await closeOverlays(page);
      await page.getByRole('button', { name: 'New File', exact: true }).click();
      await gallery.waitFor({ state: 'visible' });
      typeNames = (await gallery.getByRole('radio').allInnerTexts())
        .map((name) => name.trim())
        .filter((name) => name && !/^markdown$/i.test(name));
      await gallery.getByRole('button', { name: 'Cancel', exact: true }).click();
      return { typeNames };
    });
    for (const typeName of typeNames) {
      await step(`gallery:type:${typeName}`, page, async () => {
        await closeOverlays(page);
        await page.getByRole('button', { name: 'New File', exact: true }).click();
        await gallery.waitFor({ state: 'visible' });
        await gallery.getByRole('radio', { name: typeName, exact: true }).click();
        await pause(page, 600);
        await shoot(page, `gallery-type-${typeName}`);
        const cards = (await gallery.locator('.db-new-document-card').allInnerTexts())
          .map((card) => card.replace(/\s+/g, ' ').trim())
          .filter(Boolean);
        const first = gallery.locator('.db-new-document-card').first();
        const started = Date.now();
        await first.click();
        await gallery.waitFor({ state: 'hidden', timeout: 20_000 });
        const title = documentTitleField(page);
        await title.waitFor({ state: 'visible', timeout: 20_000 });
        await title.fill(`Typed ${slug(typeName)}`);
        await title.press('Enter');
        await page.waitForTimeout(3000);
        await shoot(page, `type-${typeName}-result`);
        return { cards, ms: Date.now() - started, url: decodeURIComponent(page.url()) };
      });
    }
    await step('gallery:tree', page, async () => {
      await closeOverlays(page);
      await shoot(page, 'gallery-tree-after');
      const rows = await page.locator('.db-tree-row').allInnerTexts();
      return { rows: rows.map((row) => row.replace(/\s+/g, ' ').trim()) };
    });
  } finally {
    await context.close();
  }
}

async function renamePhase(browser: Browser): Promise<void> {
  say('Phase: rename');
  const { context, page } = await newContext(browser);
  try {
    await step('rename:setup', page, async () => {
      await openFresh(page);
      await tour(page);
      await createDocument(page, 'Budget draft');
      await page.keyboard.type('Numbers for next year.');
      await pause(page, 800);
      await shoot(page, 'rename-start');
    });
    const attempts = [
      ['ordinary', 'Budget 2027 (draft)'],
      ['taken', 'Welcome'],
      ['slash', 'Q4/plan'],
      ['empty', ''],
    ] as const;
    for (const [label, name] of attempts) {
      await step(`rename:${label}`, page, async () => {
        await closeOverlays(page);
        const title = documentTitleField(page);
        await title.click();
        await page.keyboard.press('ControlOrMeta+a');
        if (name) await page.keyboard.type(name, { delay: 20 });
        else await page.keyboard.press('Backspace');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(1500);
        await shoot(page, `rename-${label}`);
        const value = await title.inputValue().catch(() => '?');
        const alerts = await page
          .locator('[role="alert"]:visible, .db-save-toast:visible')
          .allInnerTexts();
        const rows = (await page.locator('.db-tree-row').allInnerTexts()).map((row) =>
          row.replace(/\s+/g, ' ').trim(),
        );
        const url = decodeURIComponent(page.url());
        if (label === 'taken' && rows.filter((row) => /^Welcome\b/.test(row)).length > 1) {
          find('high', 'rename', 'Two files named Welcome after renaming onto a taken name', rows);
        }
        if (label === 'empty' && /\/\.md$|\/$/.test(url)) {
          find('high', 'rename', 'An empty name was accepted', url);
        }
        return { value, alerts, url, rows };
      });
    }
  } finally {
    await context.close();
  }
}

async function listsPhase(browser: Browser): Promise<void> {
  say('Phase: lists');
  const { context, page } = await newContext(browser);
  try {
    await step('lists:home-empty', page, async () => {
      await openFresh(page);
      await tour(page);
      const started = Date.now();
      await openHome(page);
      const ms = Date.now() - started;
      if (ms > 3000) find('medium', 'home', `Home took ${String(ms)} ms to show its heading`);
      await shoot(page, 'home-first-visit');
      await shoot(page, 'home-first-visit-full', true);
      return { ms, url: decodeURIComponent(page.url()) };
    });
    // The file list's "Add a due date or tags" opens the details row, which
    // Write shows above the document. Asked for while the document is a
    // slideshow, it must still appear somewhere a person can see it.
    await step('lists:details-from-slideshow', page, async () => {
      await treeRow(page, 'Welcome.md').click();
      await page
        .locator('.squisq-status-item')
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 });
      await selectUseMode(page, 'Slideshow');
      await pause(page, 800);
      await treeRow(page, 'Welcome.md').click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Add a due date or tags' }).click();
      await page.waitForTimeout(1500);
      await shoot(page, 'details-asked-for-in-slideshow');
      const details = page.getByRole('form', { name: 'Document details' });
      const visible = await details.isVisible().catch(() => false);
      if (!visible) {
        find(
          'medium',
          'details',
          '"Add a due date or tags" in Slideshow shows nothing; the details row appears only in Write',
        );
      }
      await selectWriteMode(page, 'Write');
      await page.waitForTimeout(1000);
      const visibleInWrite = await details.isVisible().catch(() => false);
      await shoot(page, 'details-after-switching-to-write');
      if (visibleInWrite) await details.getByLabel('Due date').fill('');
      return { visibleInSlideshow: visible, visibleInWrite };
    });
    await step('lists:quick-jot-empty', page, async () => {
      const field = quickJot(page).getByLabel('Jot something down');
      await field.click();
      await field.fill('Venue ideas');
      await pause(page);
      await shoot(page, 'quick-jot-before-folders');
      const buttons = await quickJot(page).getByRole('button').allInnerTexts();
      await field.fill('');
      return { buttons };
    });
    await step('lists:set-up', page, async () => {
      const home = await openHome(page);
      await home.getByRole('button', { name: 'Add a tasks folder' }).click();
      await page.waitForTimeout(1500);
      await shoot(page, 'home-after-tasks-folder');
      const homeAgain = await openHome(page);
      await homeAgain.getByRole('button', { name: 'Start a journal' }).click();
      await page.waitForTimeout(1500);
      await shoot(page, 'after-start-journal');
    });
    const jotTimes: Record<string, number> = {};
    await step('lists:jot-tasks', page, async () => {
      for (const text of TASK_JOTS) jotTimes[text] = await jot(page, text, 'New task from jot');
      await jot(page, 'Coffee with Sam went well; follow up on the grant', 'Add jot to journal');
      await jot(page, 'Acme pricing ideas', 'New document from jot');
      await page.waitForTimeout(1500);
      await shoot(page, 'after-jots');
      const slow = Object.entries(jotTimes).filter(([, ms]) => ms > 3000);
      if (slow.length > 0) find('medium', 'quick-jot', 'A jot took over 3 s to save', slow);
      return { jotTimes };
    });
    await step('lists:home-filled', page, async () => {
      const home = await openHome(page);
      await page.waitForTimeout(1500);
      await shoot(page, 'home-with-tasks');
      await shoot(page, 'home-with-tasks-full', true);
      const text = (await home.innerText()).replace(/\s+/g, ' ');
      const missing = TASK_JOTS.map((jotText) => jotText.split(' ').slice(0, 2).join(' ')).filter(
        (start) => !text.includes(start),
      );
      return { missingFromHome: missing, text: text.slice(0, 1500) };
    });
    await step('lists:tasks-views', page, async () => {
      await places(page)
        .getByRole('button', { name: /^Tasks/ })
        .click();
      const tasks = page.getByRole('region', { name: 'Tasks', exact: true });
      await tasks.waitFor({ state: 'visible' });
      await pause(page, 600);
      const views = await tasks.getByRole('radio').allInnerTexts();
      for (const view of views) {
        await tasks.getByRole('radio', { name: view.trim() }).click();
        await pause(page, 600);
        await shoot(page, `tasks-view-${view}`);
      }
      return { views };
    });
    await step('lists:board', page, async () => {
      await treeRow(page, 'Tasks').click();
      const board = page.getByRole('region', { name: 'Tasks, tasks' });
      await board.waitFor({ state: 'visible' });
      await pause(page, 600);
      await shoot(page, 'tasks-board');
      await board.getByLabel('New list name').fill('Waiting');
      await board.getByRole('button', { name: 'Add list' }).click();
      await pause(page, 800);
      const move = board.getByRole('combobox', { name: /^Move “Call Priya/ });
      if (await move.isVisible().catch(() => false)) await move.selectOption('Waiting');
      await pause(page, 1000);
      await shoot(page, 'tasks-board-moved');
    });
    await step('lists:finish-from-home', page, async () => {
      const home = await openHome(page);
      const box = home.getByRole('checkbox', { name: /Mark “Pay water bill” done/ });
      await box.click();
      await page.waitForTimeout(1500);
      await shoot(page, 'home-after-finishing');
      const undo = await page
        .getByRole('button', { name: /^Undo/ })
        .isVisible()
        .catch(() => false);
      return { undoOffered: undo };
    });
    await step('lists:details-row', page, async () => {
      const home = await openHome(page);
      await home.getByRole('button', { name: 'Clean the garage' }).first().click();
      const details = page.getByRole('form', { name: 'Document details' });
      await details.waitFor({ state: 'visible', timeout: 20_000 });
      await pause(page, 800);
      await shoot(page, 'task-details');
      await details.getByLabel('Due date').fill('2030-06-01');
      await details.getByLabel('Category').fill('House');
      await details.getByLabel('Category').press('Enter');
      await details.getByLabel('Repeat').selectOption('monthly');
      await pause(page, 1000);
      await shoot(page, 'task-details-filled');
    });
    await step('lists:journal', page, async () => {
      await places(page).getByRole('button', { name: 'Journal' }).click();
      const journal = page.getByRole('region', { name: 'Journal, journal' });
      await journal.waitFor({ state: 'visible' });
      await pause(page, 800);
      await shoot(page, 'journal');
      await journal.getByRole('button', { name: "Open today's entry" }).click();
      await page.waitForTimeout(1500);
      await shoot(page, 'journal-today-entry');
    });
    await step('lists:unfiled', page, async () => {
      await places(page)
        .getByRole('button', { name: /^Unfiled/ })
        .click();
      const unfiled = page.getByRole('region', { name: 'Unfiled, waiting to be filed' });
      await unfiled.waitFor({ state: 'visible' });
      await pause(page, 800);
      await shoot(page, 'unfiled');
      const fileIn = unfiled.getByRole('button', { name: /^File in…/ }).first();
      if (await fileIn.isVisible().catch(() => false)) {
        await fileIn.click();
        await pause(page, 800);
        await shoot(page, 'unfiled-file-in-picker');
        await page.keyboard.press('Escape');
      }
      return { text: (await unfiled.innerText()).replace(/\s+/g, ' ').slice(0, 600) };
    });
    await step('lists:tree', page, async () => {
      await closeOverlays(page);
      await treeRow(page, 'Tasks')
        .click()
        .catch(() => undefined);
      await pause(page, 600);
      await shoot(page, 'tree-after-lists');
      return {
        rows: (await page.locator('.db-tree-row').allInnerTexts()).map((row) =>
          row.replace(/\s+/g, ' ').trim(),
        ),
      };
    });
    await step('lists:home-dark', page, async () => {
      await page.emulateMedia({ colorScheme: 'dark' });
      await openHome(page);
      await page.waitForTimeout(1000);
      await shoot(page, 'home-dark');
      await places(page)
        .getByRole('button', { name: /^Tasks/ })
        .click();
      await pause(page, 800);
      await shoot(page, 'tasks-dark');
      await page.emulateMedia({ colorScheme: 'light' });
    });
  } finally {
    await context.close();
  }
}

async function phonePhase(browser: Browser): Promise<void> {
  say('Phase: phone');
  const { context, page } = await newContext(browser, { phone: true });
  try {
    await step('phone:open', page, async () => {
      await openFresh(page);
      await shoot(page, 'phone-first-run');
      await tour(page);
      await shoot(page, 'phone-welcome-doc');
    });
    await step('phone:files-and-jot', page, async () => {
      await page.getByRole('button', { name: 'Show file list' }).click();
      await pause(page, 800);
      await shoot(page, 'phone-file-list');
      const field = quickJot(page).getByLabel('Jot something down');
      if (await field.isVisible().catch(() => false)) {
        await field.tap();
        await field.fill('Buy stamps tomorrow');
        await pause(page);
        await shoot(page, 'phone-quick-jot-filled');
        await field.fill('');
      }
    });
    await step('phone:home', page, async () => {
      await places(page).getByRole('button', { name: 'Home' }).tap();
      await page.getByRole('region', { name: 'Home' }).waitFor({ state: 'visible' });
      await pause(page, 800);
      await shoot(page, 'phone-home');
      await shoot(page, 'phone-home-full', true);
      await page.getByRole('button', { name: 'Add a tasks folder' }).tap();
      await page.waitForTimeout(1500);
      await shoot(page, 'phone-after-tasks-folder');
    });
    await step('phone:jot-task', page, async () => {
      const back = page.getByRole('button', { name: 'Back to files' });
      if (await back.isVisible().catch(() => false)) await back.tap();
      await pause(page, 600);
      await jot(page, 'Call the plumber tomorrow', 'New task from jot');
      await places(page)
        .getByRole('button', { name: /^Tasks/ })
        .tap();
      await pause(page, 1000);
      await shoot(page, 'phone-tasks');
    });
    await step('phone:gallery', page, async () => {
      const back = page.getByRole('button', { name: 'Back to files' });
      if (await back.isVisible().catch(() => false)) await back.tap();
      await page.getByRole('button', { name: 'New File', exact: true }).tap();
      const gallery = newDocumentGallery(page);
      await gallery.waitFor({ state: 'visible' });
      await pause(page, 800);
      await shoot(page, 'phone-gallery');
      await gallery.getByRole('button', { name: 'Meeting notes', exact: true }).tap();
      await gallery.waitFor({ state: 'hidden' });
      await page.waitForTimeout(2000);
      await shoot(page, 'phone-meeting-notes');
    });
  } finally {
    await context.close();
  }
}

// ---------------------------------------------------------------------------

async function writeIndex(): Promise<void> {
  const cells = steps
    .flatMap((record) =>
      record.screenshots.map(
        (file) =>
          `<figure class="${record.status}"><a href="${file}"><img src="${file}" loading="lazy"></a><figcaption>${record.name} — ${file}</figcaption></figure>`,
      ),
    )
    .join('\n');
  const rows = findings
    .map(
      (item) =>
        `<li><b>${item.severity}</b> ${item.area}: ${item.message} <i>(${item.step ?? ''})</i></li>`,
    )
    .join('\n');
  await writeFile(
    path.join(OUT_DIR, 'index.html'),
    `<!doctype html><meta charset="utf-8"><title>Organize review</title>
<style>body{font:13px system-ui;margin:16px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px}
figure{margin:0;border:1px solid #ccc;padding:4px}figure.failed{border-color:#c00}img{width:100%}figcaption{font-size:11px;color:#555}</style>
<h1>Organize review — ${BASE_URL}</h1><ul>${rows || '<li>No findings</li>'}</ul><div class="grid">${cells}</div>`,
  );
}

async function main(): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true });
  say(`Organize review of ${BASE_URL} -> ${OUT_DIR}`);
  const browser = await chromium.launch();
  try {
    if (PHASES.includes('paste')) await pastePhase(browser);
    if (PHASES.includes('gallery')) await galleryPhase(browser);
    if (PHASES.includes('rename')) await renamePhase(browser);
    if (PHASES.includes('lists')) await listsPhase(browser);
    if (PHASES.includes('phone')) await phonePhase(browser);
  } finally {
    await browser.close();
    await persist();
    await writeIndex();
  }
  const failed = steps.filter((record) => record.status === 'failed');
  say(
    `Steps: ${String(steps.length)} (${String(failed.length)} failed); findings: ${String(findings.length)}`,
  );
  if (failed.length > 0) process.exitCode = 1;
}

await main();
