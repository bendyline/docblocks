/**
 * The AI editor features through the whole desktop stack, against a fake of
 * the person's installed Gezel: pairing with a typed code, then Add content,
 * Rewrite selection and Review document, each landing in the saved file and
 * each removed again by a single undo; Stop, which must close the stream at
 * the provider; AI diagrams — Illustrate document and Diagram this… —
 * inserted as one undo step; and study aids, saved beside the document.
 *
 * Set DOCBLOCKS_E2E_AI_UPSTREAM (an OpenAI-compatible base URL) and
 * DOCBLOCKS_E2E_AI_UPSTREAM_MODEL to answer with a real model instead of the
 * scripted replies. The assertions only compare what the UI showed with what
 * reached the document, so they hold for both.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';

import { test, expect, expectSavedBeforeReload } from './fixtures.js';
import {
  FAKE_COMPOSE_TEXT,
  FAKE_GEZEL_CODE,
  FAKE_GEZEL_MODEL,
  FAKE_GEZEL_TOKEN,
  FAKE_IMAGE_MODEL,
  FAKE_SUMMARY_OVERVIEW,
  startFakeGezel,
  type FakeGezel,
  type FakeGezelOptions,
} from './fake-gezel.js';
import { openDocumentAction, selectWriteMode } from '../../../e2e/helpers/toolbar.js';

const DOCUMENT = [
  '# Team wiki migration',
  '',
  'Last quarter we evaluated three tools for the new team wiki.',
  '',
  'The results was mixed, and alot of pages had not been touched since 2021.',
  '',
  'DocBlocks stood out because it stores plain Markdown files.',
  '',
].join('\n');

/** Prose with a process and dated events, for the diagram features. */
const DIAGRAM_DOCUMENT = [
  '# Release process',
  '',
  '## How a release ships',
  '',
  // "Next" and "After" are sequence cues, so the Illustrate shortlist offers
  // this passage to the planner alongside the dated History one.
  'The team drafts the release notes. Next, a reviewer checks every change. After that, the ' +
    'build is signed and published. Customers are notified by email.',
  '',
  '## History',
  '',
  'The project started in 2019, released its first stable version in 2021, and moved to monthly ' +
    'releases in 2023.',
  '',
].join('\n');

/** Markers that only an inserted diagram puts in the file. */
const DIAGRAM_MARKERS = ['```mermaid', '```timeline', '{[drawing]}', '{[layout]}'];

function diagramCount(file: string): number {
  const text = readDocument(file);
  return DIAGRAM_MARKERS.reduce((total, marker) => total + text.split(marker).length - 1, 0);
}

const upstreamBase = process.env.DOCBLOCKS_E2E_AI_UPSTREAM?.trim();
const upstream = upstreamBase
  ? { baseUrl: upstreamBase, model: process.env.DOCBLOCKS_E2E_AI_UPSTREAM_MODEL?.trim() ?? '' }
  : undefined;
/** A real model needs time for a cold load and a whole-document review. */
const ANSWER_TIMEOUT_MS = upstream ? 180_000 : 15_000;

async function aiStatus(window: Page): Promise<unknown> {
  return window.evaluate(async () => {
    const ai = (globalThis as { docBlocksHost?: { ai?: { status(): Promise<unknown> } } })
      .docBlocksHost?.ai;
    if (!ai) throw new Error('The desktop host exposes no AI namespace');
    return ai.status();
  });
}

function readDocument(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

/** Undo from the editor itself, after ProseMirror's 500 ms grouping window. */
async function undo(window: Page, editor: Locator): Promise<void> {
  await window.waitForTimeout(600);
  // A heading's center can hit its Block properties badge and open a popover.
  await editor.focus();
  await window.keyboard.press('ControlOrMeta+Z');
}

async function openAiMenuItem(window: Page, name: string): Promise<void> {
  await openDocumentAction(window, 'AI');
  const item = window.getByRole('menuitem', { name });
  await expect(item).toBeEnabled();
  await item.click();
}

/** Generate in the draft dialog and return exactly what it showed. */
async function generateDraft(dialog: Locator, acceptLabel: string): Promise<string> {
  await dialog.getByRole('button', { name: 'Generate' }).click();
  const accept = dialog.getByRole('button', { name: acceptLabel });
  await expect(accept).toBeEnabled({ timeout: ANSWER_TIMEOUT_MS });
  const draft = (await dialog.locator('.db-ai-draft-output').inputValue()).trim();
  expect(draft.length).toBeGreaterThan(0);
  await accept.click();
  await expect(dialog).toBeHidden();
  return draft;
}

/** Opt in, then pair with the fake the way a person would, by the typed code. */
async function pairWithGezel(window: Page, fake: FakeGezel): Promise<void> {
  await window.locator('.db-app-menu-btn').click();
  await window.getByRole('menuitem', { name: 'Settings' }).click();
  const settings = window.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('tab', { name: 'AI', exact: true }).click();
  const section = settings.getByRole('group', { name: 'AI assistance' });
  // The section renders once main answers its status and preference queries,
  // which a cold first launch on a busy machine can take a while to do.
  const optIn = section.getByRole('checkbox', { name: 'Use AI features' });
  await expect(optIn).toBeVisible({ timeout: 60_000 });
  await optIn.check();
  const connect = section.getByRole('button', { name: 'Connect to Gezel' });
  await expect(connect).toBeVisible({ timeout: 60_000 });
  // Nothing registers with the installed Gezel until the person asks.
  expect(fake.registrations).toBe(0);
  await connect.click();
  await expect(section.locator('.db-settings-ai-code')).toHaveText(FAKE_GEZEL_CODE);
  fake.approve();
  await expect
    .poll(() => aiStatus(window), { timeout: 30_000 })
    .toMatchObject({
      kind: 'ready',
      provider: { mode: 'installed' },
      model: { id: FAKE_GEZEL_MODEL },
    });
  await window.keyboard.press('Escape');
  await expect(settings).toBeHidden();
}

/** Launch against a fake Gezel with the test document open in the editor. */
async function withConnectedEditor(
  launchApp: () => Promise<{ window: Page }>,
  workspaceDir: string,
  gezelHome: string,
  options: Omit<FakeGezelOptions, 'home'> & { document?: string; readyText?: string },
  run: (context: { window: Page; editor: Locator; file: string; fake: FakeGezel }) => Promise<void>,
): Promise<void> {
  let fake: FakeGezel | null = null;
  const { document = DOCUMENT, readyText = 'DocBlocks stood out', ...fakeOptions } = options;
  try {
    fake = await startFakeGezel({ home: gezelHome, ...fakeOptions });
    const file = path.join(workspaceDir, 'ai-review.md');
    fs.writeFileSync(file, document, 'utf8');

    const { window } = await launchApp();
    await window.waitForSelector('.db-shell', { timeout: 30_000 });
    await pairWithGezel(window, fake);

    await window.locator('.db-tree-row[data-path$="ai-review.md"]').click();
    const editor = window.locator('.squisq-editor-content [contenteditable="true"]').first();
    await expect(editor).toContainText(readyText, { timeout: 30_000 });
    await run({ window, editor, file, fake });
  } finally {
    await fake?.close();
  }
}

/** Put the caret in a new empty paragraph after the last line. */
async function caretAtNewParagraph(window: Page, editor: Locator): Promise<void> {
  await editor.locator('p', { hasText: 'DocBlocks stood out' }).click();
  await window.keyboard.press('End');
  await window.keyboard.press('Enter');
  await window.waitForTimeout(600);
}

test('AI drafts, rewrites and reviews through a connected Gezel, one undo each', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.setTimeout(upstream ? 900_000 : 180_000);
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    upstream ? { upstream } : {},
    async ({ window, editor, file, fake }) => {
      await caretAtNewParagraph(window, editor);
      await openAiMenuItem(window, 'Add content…');
      const composeDialog = window.getByRole('dialog', { name: 'Add content with AI' });
      await composeDialog
        .getByRole('textbox', { name: 'What should be added?' })
        .fill('Add a short closing paragraph that summarizes the recommendation.');
      const composed = await generateDraft(composeDialog, 'Insert');
      await expect.poll(() => readDocument(file)).toContain(composed);
      await undo(window, editor);
      await expect.poll(() => readDocument(file)).not.toContain(composed);

      // Rewrite one paragraph in place.
      const original = 'The results was mixed, and alot of pages had not been touched since 2021.';
      await editor.locator('p', { hasText: 'The results was mixed' }).click({ clickCount: 3 });
      await openAiMenuItem(window, 'Rewrite selection…');
      const rewriteDialog = window.getByRole('dialog', { name: 'Rewrite with AI' });
      await expect(rewriteDialog.locator('.db-ai-selection-preview')).toContainText(original);
      const rewritePrompt = rewriteDialog.getByRole('textbox', {
        name: 'How should this be rewritten?',
      });
      await expect(rewritePrompt).toHaveValue('');
      await expect(rewritePrompt).toHaveAttribute(
        'placeholder',
        'Improve clarity and flow while preserving the meaning and voice.',
      );
      await expect(rewriteDialog.getByRole('textbox', { name: 'AI draft' })).toHaveCount(0);
      const rewritten = await generateDraft(rewriteDialog, 'Replace selection');
      await expect.poll(() => readDocument(file)).toContain(rewritten);
      expect(readDocument(file)).not.toContain(original);
      expect(readDocument(file)).toContain('DocBlocks stood out');
      await undo(window, editor);
      await expect.poll(() => readDocument(file)).toContain(original);
      expect(readDocument(file)).not.toContain(rewritten);

      // Review the document and apply the first applicable finding.
      await openAiMenuItem(window, 'Review document…');
      const panel = window.getByRole('complementary', { name: 'AI document review' });
      await panel.getByRole('combobox', { name: 'Review style' }).selectOption('general');
      await panel.getByRole('button', { name: 'Review document' }).click();
      await expect(panel.locator('.db-ai-review-count')).toBeVisible({
        timeout: ANSWER_TIMEOUT_MS,
      });
      const applicable = panel
        .locator('.db-ai-review-finding')
        .filter({ has: window.getByRole('button', { name: 'Apply', disabled: false }) })
        .first();
      await expect(applicable).toBeVisible();
      const current =
        (await applicable.locator('.db-ai-review-excerpt blockquote').first().textContent()) ?? '';
      const suggested =
        (await applicable.locator('.db-ai-review-excerpt--replacement blockquote').textContent()) ??
        '';
      await applicable.getByRole('button', { name: 'Apply' }).click();
      await expect.poll(() => readDocument(file)).toContain(suggested);
      await undo(window, editor);
      if (suggested.trim()) await expect.poll(() => readDocument(file)).not.toContain(suggested);
      expect(readDocument(file)).toContain(current);

      // Every request went to the chosen model, streamed, with the granted token.
      expect(fake.chats.length).toBe(3);
      // Compose and rewrite use the model's advertised capacity through the
      // renderer → host → SDK path, rather than a fixed short-response cap.
      expect(fake.chats.slice(0, 2).map((chat) => chat.maxTokens)).toEqual([32_768, 32_768]);
      for (const chat of fake.chats) {
        expect(chat).toMatchObject({
          authorization: `Bearer ${FAKE_GEZEL_TOKEN}`,
          model: FAKE_GEZEL_MODEL,
          stream: true,
        });
      }
    },
  );
});

/** Long enough that a model with Apple's 4,096-token window reviews it in parts. */
const LONG_DOCUMENT = [
  '# Field notes',
  ...Array.from(
    { length: 40 },
    (_, index) =>
      `Paragraph ${index + 1}: the crew logged the river level, the water temperature and the ` +
      'condition of the north bank before moving on to the next survey point downstream. ' +
      'Readings were taken twice and the second reading was kept when the two disagreed.',
  ),
  '',
].join('\n\n');

test('Review reads a long document in parts on a small model, and stops and continues', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.setTimeout(180_000);
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    // Slow enough to stop between parts.
    { contextWindow: 4_096, chunkDelayMs: 60, document: LONG_DOCUMENT, readyText: 'Paragraph 1:' },
    async ({ window, file, fake }) => {
      await openAiMenuItem(window, 'Review document…');
      const panel = window.getByRole('complementary', { name: 'AI document review' });
      await panel.getByRole('combobox', { name: 'Review style' }).selectOption('general');
      await panel.getByRole('button', { name: 'Review document' }).click();

      const progress = panel.getByRole('status').filter({ hasText: /Reviewing part \d+ of/u });
      await expect(progress).toContainText('Reviewing part 1 of');
      const parts = Number(/of (\d+)/u.exec((await progress.textContent()) ?? '')?.[1]);
      expect(parts).toBeGreaterThan(1);

      // Part 1's findings are on screen while part 2 runs; Stop keeps them.
      await expect(progress).toContainText('Reviewing part 2 of', { timeout: ANSWER_TIMEOUT_MS });
      await expect(panel.locator('.db-ai-review-finding').first()).toBeVisible();
      await panel.getByRole('button', { name: 'Stop review' }).click();
      await expect(panel).toContainText(`Stopped after 1 of ${parts} parts`);
      await expect(panel.locator('.db-ai-review-count')).toBeVisible();

      await panel.getByRole('button', { name: 'Continue review' }).click();
      await expect(panel).not.toContainText('Stopped after', { timeout: ANSWER_TIMEOUT_MS });
      await expect(panel.locator('.db-ai-review-count')).toBeVisible({
        timeout: ANSWER_TIMEOUT_MS * parts,
      });

      // Each part went to the model once, part 2 again after the stop, and
      // together they carried every paragraph.
      const reviews = fake.chats
        .filter((chat) =>
          chat.messages.some((message) => message.content.includes('document reviewer')),
        )
        .map((chat) => chat.messages.find((message) => message.role === 'user')?.content ?? '');
      expect(reviews.map((user) => /This is part (\d+)/u.exec(user)?.[1])).toEqual([
        '1',
        '2',
        ...Array.from({ length: parts - 1 }, (_, index) => String(index + 2)),
      ]);
      for (let index = 1; index <= 40; index++) {
        expect(reviews.some((user) => user.includes(`Paragraph ${index}:`))).toBe(true);
      }

      // A finding from a later part still applies to the document as saved.
      const applicable = panel
        .locator('.db-ai-review-finding')
        .filter({ has: window.getByRole('button', { name: 'Apply', disabled: false }) })
        .last();
      const suggested =
        (await applicable.locator('.db-ai-review-excerpt--replacement blockquote').textContent()) ??
        '';
      await applicable.getByRole('button', { name: 'Apply' }).click();
      await expect.poll(() => readDocument(file)).toContain(suggested);
    },
  );
});

test('Clicking a review finding selects its text, and finds it again after an edit', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.setTimeout(180_000);
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    {},
    async ({ window, editor, file }) => {
      await openAiMenuItem(window, 'Review document…');
      const panel = window.getByRole('complementary', { name: 'AI document review' });
      await panel.getByRole('combobox', { name: 'Review style' }).selectOption('general');
      await panel.getByRole('button', { name: 'Review document' }).click();
      await expect(panel.locator('.db-ai-review-count')).toBeVisible({
        timeout: ANSWER_TIMEOUT_MS,
      });
      const card = panel.locator('.db-ai-review-item').first();
      const quote =
        (await card.locator('.db-ai-review-excerpt blockquote').first().textContent()) ?? '';
      expect(DOCUMENT).toContain(quote);
      const selection = () => window.evaluate(() => document.getSelection()?.toString() ?? '');

      // A click on the card itself selects the quoted text in the Write view.
      await card.locator('h3').click();
      await expect.poll(selection).toBe(quote);
      await expect(card).toHaveClass(/db-ai-review-item--shown/u);
      await expect(editor).toBeFocused();

      // Change a word inside it: the card finds the edited sentence.
      await window.evaluate(() => {
        const paragraph = [...document.querySelectorAll('.squisq-editor-content p')].find((node) =>
          node.textContent?.includes('three tools'),
        );
        const text = paragraph?.firstChild;
        const at = text?.textContent?.indexOf('three') ?? -1;
        if (!text || at < 0) throw new Error('The quoted paragraph is missing');
        const range = document.createRange();
        range.setStart(text, at);
        range.setEnd(text, at + 'three'.length);
        document.getSelection()?.removeAllRanges();
        document.getSelection()?.addRange(range);
      });
      await window.keyboard.type('four');
      const edited = quote.replace('three', 'four');
      await expect.poll(() => readDocument(file)).toContain(edited);
      await card.getByRole('button', { name: 'Show in document' }).click();
      await expect.poll(selection).toBe(edited);
      await expect(card.locator('.db-ai-review-locate-note')).toHaveText(
        'This text has changed since the review. Its closest match is selected.',
      );
      // Apply still needs the exact reviewed text.
      await expect(card.getByRole('button', { name: 'Apply' })).toBeDisabled();

      // The Source view selects the same text in the Markdown itself: typing replaces it.
      await selectWriteMode(window, 'Source');
      await expect(window.locator('.monaco-editor').first()).toBeVisible();
      await card.getByRole('button', { name: 'Show in document' }).click();
      await window.keyboard.type('Replaced from the review panel.');
      await expect.poll(() => readDocument(file)).toContain('Replaced from the review panel.');
      expect(readDocument(file)).not.toContain(edited);
    },
  );
});

test('AI drafts protect edits on regeneration and insert the reviewed response', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.setTimeout(180_000);
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    {},
    async ({ window, editor, file, fake }) => {
      await caretAtNewParagraph(window, editor);
      await openAiMenuItem(window, 'Add content…');
      const dialog = window.getByRole('dialog', { name: 'Add content with AI' });
      const prompt = dialog.getByRole('textbox', { name: 'What should be added?' });
      const output = dialog.getByRole('textbox', { name: 'AI draft' });
      const insert = dialog.getByRole('button', { name: 'Insert', exact: true });
      await expect(prompt).toHaveValue('');
      await expect(output).toHaveCount(0);
      await expect(
        dialog.locator('.db-ai-draft-body').getByRole('button', { name: 'Generate' }),
      ).toBeVisible();
      await test.info().attach('Before generation', {
        body: await dialog.screenshot({ path: test.info().outputPath('before-generation.png') }),
        contentType: 'image/png',
      });
      await dialog.getByRole('button', { name: 'Generate', exact: true }).click();
      await expect(insert).toBeEnabled({ timeout: ANSWER_TIMEOUT_MS });
      await expect(output).toBeEditable();
      expect(fake.chats[0].messages.at(-1)?.content).toContain(
        'Instructions:\nAdd a concise introduction for this document.',
      );

      const edited = 'The team reviewed this draft and **approved the migration**.';
      await output.fill(edited);
      await dialog.getByRole('button', { name: 'Regenerate' }).click();
      const confirmation = window.getByRole('dialog', { name: 'Regenerate AI draft' });
      await expect(confirmation).toContainText(
        'This will remove all edits you have made. Continue?',
      );
      await test.info().attach('Regeneration confirmation', {
        body: await window.screenshot({
          path: test.info().outputPath('regeneration-confirmation.png'),
        }),
        contentType: 'image/png',
      });
      await confirmation.getByRole('button', { name: 'Cancel' }).click();
      await expect(confirmation).toBeHidden();
      await expect(output).toHaveValue(edited);
      expect(fake.chats).toHaveLength(1);

      await dialog.getByRole('button', { name: 'Regenerate' }).click();
      await confirmation.getByRole('button', { name: 'Continue' }).click();
      await expect(insert).toBeEnabled({ timeout: ANSWER_TIMEOUT_MS });
      await expect(output).toHaveValue(FAKE_COMPOSE_TEXT);
      expect(fake.chats).toHaveLength(2);
      // The new generated response starts clean and can be regenerated directly.
      await dialog.getByRole('button', { name: 'Regenerate' }).click();
      await expect(confirmation).toBeHidden();
      await expect(insert).toBeEnabled({ timeout: ANSWER_TIMEOUT_MS });
      expect(fake.chats).toHaveLength(3);

      await output.fill(edited);
      await insert.click();
      await expect(dialog).toBeHidden();
      await expect.poll(() => readDocument(file)).toContain(edited);
      expect(readDocument(file)).not.toContain(FAKE_COMPOSE_TEXT);
      await undo(window, editor);
      await expect.poll(() => readDocument(file)).not.toContain(edited);
    },
  );
});

test('AI drafts show the knowledge they drew on, flag unsourced details, and cite sources as footnotes', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.skip(Boolean(upstream), 'The reply and its citations are scripted.');
  test.setTimeout(180_000);
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    {
      knowledge: {
        catalog: { id: 'wikis', name: 'Team Wikis' },
        passages: [
          {
            title: 'Wiki history',
            text: 'The team wiki moved to DocBlocks in 2024 after a review by the documentation group.',
          },
        ],
      },
      replies: [
        {
          text: 'The wiki moved to DocBlocks in 2024 [1]. The old wiki held 312 pages.',
          finishReason: 'stop',
        },
      ],
    },
    async ({ window, editor, file, fake }) => {
      await caretAtNewParagraph(window, editor);
      await openAiMenuItem(window, 'Add content…');
      const dialog = window.getByRole('dialog', { name: 'Add content with AI' });
      await dialog
        .getByRole('textbox', { name: 'What should be added?' })
        .fill('Add a sentence about when the wiki moved.');
      await dialog.getByRole('button', { name: 'Generate', exact: true }).click();
      const insert = dialog.getByRole('button', { name: 'Insert', exact: true });
      await expect(insert).toBeEnabled({ timeout: ANSWER_TIMEOUT_MS });

      // The catalog was searched for what the request is about and the
      // document's subject, not the asking or the whole prompt, and the model
      // was asked to cite passages by number.
      expect(fake.retrievals[0]).toMatchObject({
        query: 'when the wiki moved\nTeam wiki migration',
      });
      expect(fake.chats[0].messages[0].content).toContain('"cite":"[1]"');

      const knowledge = dialog.locator('.db-ai-knowledge--used');
      await expect(knowledge.locator('summary')).toHaveText('Knowledge: Team Wikis · 1 article');
      const facts = dialog.locator('.db-ai-facts');
      await expect(facts.locator('summary')).toHaveText('1 statement to check');
      await facts.locator('summary').click();
      await expect(facts.locator('mark')).toHaveText('312');
      await test.info().attach('Knowledge and facts', {
        body: await dialog.screenshot({ path: test.info().outputPath('knowledge-and-facts.png') }),
        contentType: 'image/png',
      });

      // An unsourced number is asked about before it reaches the document.
      await insert.click();
      const confirmation = window.getByRole('dialog', { name: 'Use details no source shows?' });
      await expect(confirmation).toContainText('1 statement in this draft includes');
      await confirmation.getByRole('button', { name: 'Insert anyway' }).click();
      await expect(dialog).toBeHidden();
      await expect
        .poll(() => readDocument(file))
        .toContain('The wiki moved to DocBlocks in 2024[^source-1].');
      expect(readDocument(file)).toContain(
        '[^source-1]: Wiki history, from the Team Wikis knowledge catalog.',
      );
    },
  );
});

test('AI drafts draw on workspace notes found by meaning and cite them', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.skip(Boolean(upstream), 'The reply and its citations are scripted.');
  test.setTimeout(180_000);
  // The stand-in embedder puts aphids and insects in one concept; no word is shared.
  fs.mkdirSync(path.join(workspaceDir, 'garden'), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceDir, 'garden', 'roses.md'),
    '# Rose bed\n\nAphids and beetles damaged the roses this spring; neem oil helped.\n',
  );
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    {
      replies: [{ text: 'Beetles damaged the roses this spring [1].', finishReason: 'stop' }],
    },
    async ({ window, editor, file, fake }) => {
      // Wait until the workspace is embedded, so meaning can find the note.
      await window.locator('.db-app-menu-btn').click();
      await window.getByRole('menuitem', { name: 'Settings' }).click();
      const settings = window.getByRole('dialog', { name: 'Settings' });
      await settings.getByRole('tab', { name: 'Search', exact: true }).click();
      await expect(settings.getByTestId('semantic-search-coverage')).toContainText('ready:', {
        timeout: 60_000,
      });
      // On by default: the paired provider runs on this device.
      await expect(
        settings.getByRole('checkbox', { name: 'Use this workspace in AI answers' }),
      ).toBeChecked();
      await window.keyboard.press('Escape');
      await expect(settings).toBeHidden();

      await caretAtNewParagraph(window, editor);
      await openAiMenuItem(window, 'Add content…');
      const dialog = window.getByRole('dialog', { name: 'Add content with AI' });
      await dialog
        .getByRole('textbox', { name: 'What should be added?' })
        .fill('Add a sentence about the insects in the garden.');
      await dialog.getByRole('button', { name: 'Generate', exact: true }).click();
      const insert = dialog.getByRole('button', { name: 'Insert', exact: true });
      await expect(insert).toBeEnabled({ timeout: ANSWER_TIMEOUT_MS });

      // The note reached the model as cited evidence, with its place in the workspace.
      const evidence = String(fake.chats[0]?.messages[0]?.content ?? '');
      expect(evidence).toContain('Aphids and beetles damaged the roses');
      expect(evidence).toMatch(/knowledge:\/\/local\/ws-[0-9a-f]{16}\/garden\/roses\.md#line=/u);
      await expect(dialog.locator('.db-ai-knowledge--used summary')).toContainText(
        'This workspace',
      );

      await insert.click();
      await expect(dialog).toBeHidden();
      await expect
        .poll(() => readDocument(file))
        .toContain('Beetles damaged the roses this spring[^source-1].');
      // The footnote links the note, relative to the document it went into.
      expect(readDocument(file)).toContain(
        '[^source-1]: [Rose bed](garden/roses.md), a note in this workspace.',
      );
    },
  );
});

test('Ask answers from notes, opens the note an answer cites, and saves the chat', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.skip(Boolean(upstream), 'The reply and its citations are scripted.');
  test.setTimeout(180_000);
  fs.mkdirSync(path.join(workspaceDir, 'garden'), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceDir, 'garden', 'roses.md'),
    '# Rose bed\n\nAphids and beetles damaged the roses this spring; neem oil helped.\n',
  );
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    { replies: [{ text: 'Neem oil helped against the beetles [1].', finishReason: 'stop' }] },
    async ({ window, fake }) => {
      await window.locator('.db-app-menu-btn').click();
      await window.getByRole('menuitem', { name: 'Settings' }).click();
      const settings = window.getByRole('dialog', { name: 'Settings' });
      await settings.getByRole('tab', { name: 'Search', exact: true }).click();
      await expect(settings.getByTestId('semantic-search-coverage')).toContainText('ready:', {
        timeout: 60_000,
      });
      await window.keyboard.press('Escape');
      await expect(settings).toBeHidden();

      await openAiMenuItem(window, 'Ask AI…');
      const panel = window.getByRole('complementary', { name: 'Ask', exact: true });
      // Every chat works in the open workspace: there is no choice of sources.
      await expect(panel.getByRole('combobox')).toHaveCount(0);
      await panel.getByRole('textbox', { name: 'Message' }).fill('What helped the insects?');
      await panel.getByRole('button', { name: 'Ask', exact: true }).click();
      await expect(panel.locator('.db-ai-ask-answer')).toContainText('Neem oil helped', {
        timeout: ANSWER_TIMEOUT_MS,
      });
      const evidence = String(fake.chats[0]?.messages[0]?.content ?? '');
      expect(evidence).toContain('Aphids and beetles damaged the roses');
      expect(fake.chats[0]?.messages.at(-1)?.content).toBe('What helped the insects?');

      await test.info().attach('Ask', {
        body: await window.screenshot({ path: test.info().outputPath('ask-panel.png') }),
        contentType: 'image/png',
      });

      // The chat is saved as a note in the workspace's Chats folder, its source linked.
      const saved = path.join(workspaceDir, 'Chats', 'What helped the insects.md');
      await expect
        .poll(() => (fs.existsSync(saved) ? fs.readFileSync(saved, 'utf8') : ''), {
          timeout: 30_000,
        })
        .toContain('Neem oil helped');
      const chat = fs.readFileSync(saved, 'utf8');
      expect(chat).toContain('## You\n\nWhat helped the insects?\n\n## AI\n\n');
      expect(chat).toContain('](../garden/roses.md), a note in this workspace.');

      // The citation opens the note; the conversation stays beside it.
      await panel.getByRole('button', { name: /^Source 1: Rose bed/u }).click();
      await expect(
        window.locator('.squisq-editor-content [contenteditable="true"]').first(),
      ).toContainText('neem oil helped', { timeout: 30_000 });
      await expect(panel.locator('.db-ai-ask-question')).toHaveText('What helped the insects?');

      // A new chat clears the conversation; the saved one opens again from Chats.
      await panel.getByRole('button', { name: 'New chat', exact: true }).click();
      await expect(panel.locator('.db-ai-ask-question')).toHaveCount(0);
      await panel.getByRole('button', { name: 'Chats', exact: true }).click();
      const chats = panel.getByRole('navigation', { name: 'Chats' });
      await chats.getByRole('button', { name: /^What helped the insects/u }).click({
        timeout: 30_000,
      });
      await expect(panel.locator('.db-ai-ask-question')).toHaveText('What helped the insects?');
      await expect(panel.getByRole('button', { name: /^Source 1: Rose bed/u })).toBeVisible();

      // The Ask page lists the saved chats beside the same conversation.
      await window.locator('.db-shell-sidebar-header').getByRole('button', { name: 'Ask' }).click();
      const page = window.getByRole('region', { name: 'Ask', exact: true });
      const pageChats = page.locator('.db-ask-page-body > nav[aria-label="Chats"]');
      await expect(pageChats.locator('.db-ai-ask-chat--active')).toContainText(
        'What helped the insects',
      );
      await expect(page.locator('.db-ai-ask-question')).toHaveText('What helped the insects?');
      // With the list beside the conversation, the panel's own Chats button is
      // hidden. That needs a page wider than 720px (the db-ask-page container
      // query in docblocks.css); beside the file pane in the macOS and Windows
      // runners' 1024px window it is narrower, and the list is behind the button.
      const pageChatsButton = page.getByRole('button', { name: 'Chats', exact: true });
      const roomForBoth = await page.evaluate((section) => {
        const style = getComputedStyle(section);
        const width =
          section.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        return width > 720;
      });
      if (roomForBoth) {
        await expect(pageChats).toBeVisible();
        await expect(pageChatsButton).toBeHidden();
      } else {
        await expect(pageChats).toBeHidden();
        await pageChatsButton.click();
        await expect(
          page
            .getByRole('navigation', { name: 'Chats' })
            .getByRole('button', { name: /^What helped the insects/u }),
        ).toBeVisible();
        await pageChatsButton.click();
        await expect(page.locator('.db-ai-ask-question')).toBeVisible();
      }
      await test.info().attach('Ask page', {
        body: await window.screenshot({ path: test.info().outputPath('ask-page.png') }),
        contentType: 'image/png',
      });

      // Opening the Chats folder from the file tree shows that page, not a file listing.
      const places = window.locator('.db-shell-sidebar-header');
      await places.getByRole('button', { name: 'Home', exact: true }).click();
      await expect(page).toBeHidden();
      await window.locator('.db-tree-row[data-path$="Chats"]').click();
      await expect(page.locator('.db-ai-ask-question')).toHaveText('What helped the insects?');
      await expect(pageChats.locator('.db-ai-ask-chat--active')).toContainText(
        'What helped the insects',
      );
      await expect(window.locator('.db-folder-view-list')).toHaveCount(0);
      await expect(places.getByRole('button', { name: 'Ask' })).toHaveAttribute(
        'aria-current',
        'page',
      );
    },
  );
});

test('Ask reads a note for itself and proposes an edit that Accept writes', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.skip(Boolean(upstream), 'The turn is scripted.');
  test.setTimeout(180_000);
  const todo = path.join(workspaceDir, 'Gezel Todo.md');
  const before = '# Gezel Todo\n\n- [ ] Format search results\n- [ ] Rename files\n';
  fs.writeFileSync(todo, before, 'utf8');
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    {
      turns: {
        steps: [
          { name: 'read_note', arguments: { path: 'Gezel Todo' } },
          {
            name: 'edit_note',
            arguments: {
              path: 'Gezel Todo',
              edits: [
                {
                  find: '- [ ] Format search results',
                  replace: '- [x] Format search results',
                },
              ],
            },
          },
        ],
        reply: 'I proposed ticking off the formatting item [1].',
      },
    },
    async ({ window, fake }) => {
      // The model finds notes through the workspace index, so wait for it to have read them.
      await window.locator('.db-app-menu-btn').click();
      await window.getByRole('menuitem', { name: 'Settings' }).click();
      const settings = window.getByRole('dialog', { name: 'Settings' });
      await settings.getByRole('tab', { name: 'Search', exact: true }).click();
      await expect(settings.getByTestId('semantic-search-coverage')).toContainText('ready:', {
        timeout: 60_000,
      });
      // The settings say Ask always works in the open workspace, whatever the switch.
      await expect(
        settings.getByRole('checkbox', { name: 'Use this workspace in AI answers' }),
      ).toBeChecked();
      await expect(settings).toContainText('propose changes for you to accept');
      await window.keyboard.press('Escape');
      await expect(settings).toBeHidden();

      await openAiMenuItem(window, 'Ask AI…');
      const panel = window.getByRole('complementary', { name: 'Ask', exact: true });
      await panel
        .getByRole('textbox', { name: 'Message' })
        .fill('Tick off formatting on my Gezel todo list');
      await panel.getByRole('button', { name: 'Ask', exact: true }).click();
      await expect(panel.locator('.db-ai-ask-answer')).toContainText('I proposed ticking off', {
        timeout: ANSWER_TIMEOUT_MS,
      });

      // The model looked for itself: a turn with DocBlocks' tools, no plain chat.
      expect(fake.chats).toHaveLength(0);
      expect(fake.turns).toHaveLength(1);
      const sent = fake.turns[0]!;
      expect(sent.authorization).toBe(`Bearer ${FAKE_GEZEL_TOKEN}`);
      expect(sent.request.input).toBe('Tick off formatting on my Gezel todo list');
      expect((sent.request.tools as Array<{ name: string }>).map((tool) => tool.name)).toEqual(
        expect.arrayContaining(['read_note', 'search_notes', 'edit_note', 'create_note']),
      );
      // It was shown the note's own Markdown, checkboxes and all, with line numbers.
      expect(sent.results[0]).toMatchObject({ name: 'read_note', isError: false });
      expect(sent.results[0]!.content).toContain('3: - [ ] Format search results');
      expect(sent.results[1]).toMatchObject({ name: 'edit_note', isError: false });
      expect(sent.results[1]!.content).toContain('Nothing is changed until the person accepts');

      // What it did is listed, and the edit is one card with a diff. Nothing is written yet.
      await expect(panel.locator('.db-ai-ask-steps summary')).toHaveText('Read 1 note');
      const card = panel.locator('.db-ai-proposal');
      await expect(card).toHaveCount(1);
      await expect(card.locator('.db-ai-proposal-what')).toHaveText('Change “Gezel Todo”');
      await expect(card.locator('.db-ai-diff-row[data-kind="removed"]')).toContainText(
        '- [ ] Format search results',
      );
      await expect(card.locator('.db-ai-diff-row[data-kind="added"]')).toContainText(
        '- [x] Format search results',
      );
      expect(readDocument(todo)).toBe(before);
      await test.info().attach('Ask proposes a change', {
        body: await window.screenshot({ path: test.info().outputPath('ask-change.png') }),
        contentType: 'image/png',
      });

      await card.getByRole('button', { name: 'Accept', exact: true }).click();
      await expect(card).toHaveAttribute('data-state', 'accepted', { timeout: 30_000 });
      await expect
        .poll(() => readDocument(todo), { timeout: 30_000 })
        .toBe(before.replace('[ ] Format', '[x] Format'));
      // The earlier text is kept as a version beside the note.
      await expect(card).toContainText('The earlier text is kept in Versions.');

      // The saved chat records the answer and what was accepted.
      const saved = path.join(
        workspaceDir,
        'Chats',
        'Tick off formatting on my Gezel todo list.md',
      );
      await expect
        .poll(() => (fs.existsSync(saved) ? fs.readFileSync(saved, 'utf8') : ''), {
          timeout: 30_000,
        })
        .toContain('Accepted: changed [Gezel Todo](../Gezel%20Todo.md).');
    },
  );
});

test('AI continues a truncated rewrite without losing edits and applies it as one undo step', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.setTimeout(180_000);
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    {
      replies: [
        { text: 'The rewritten para', finishReason: 'length' },
        { text: 'graph is complete.', finishReason: 'stop' },
      ],
    },
    async ({ window, editor, file, fake }) => {
      const original = 'The results was mixed, and alot of pages had not been touched since 2021.';
      await editor.locator('p', { hasText: 'The results was mixed' }).click({ clickCount: 3 });
      await openAiMenuItem(window, 'Rewrite selection…');
      const dialog = window.getByRole('dialog', { name: 'Rewrite with AI', exact: true });
      await dialog.getByRole('button', { name: 'Generate', exact: true }).click();
      const output = dialog.getByRole('textbox', { name: 'AI draft' });
      const resume = dialog.getByRole('button', { name: 'Continue draft', exact: true });
      await expect(resume).toBeVisible({ timeout: ANSWER_TIMEOUT_MS });
      await expect(output).toHaveValue('The rewritten para');
      await expect(dialog).toContainText('Draft incomplete');
      expect(readDocument(file)).toContain(original);

      await dialog.getByRole('button', { name: 'Replace selection' }).click();
      const confirmation = window.getByRole('dialog', { name: 'Use incomplete AI draft?' });
      await expect(confirmation).toContainText('may remove content that has not been rewritten');
      await confirmation.getByRole('button', { name: 'Cancel' }).click();
      expect(readDocument(file)).toContain(original);
      await output.fill('The edited para');
      await test.info().attach('Incomplete draft recovery', {
        body: await dialog.screenshot({ path: test.info().outputPath('incomplete-draft.png') }),
        contentType: 'image/png',
      });
      await resume.click();
      await expect(output).toBeEditable({ timeout: ANSWER_TIMEOUT_MS });
      await expect(output).toHaveValue('The edited paragraph is complete.');
      await expect(resume).toBeHidden();
      expect(fake.chats).toHaveLength(2);
      expect(fake.chats[1].messages.at(-2)).toEqual({
        role: 'assistant',
        content: 'The edited para',
      });
      expect(fake.chats[1].messages.slice(0, -2)).toEqual(fake.chats[0].messages);
      expect(readDocument(file)).toContain(original);

      await dialog.getByRole('button', { name: 'Replace selection' }).click();
      await expect(dialog).toBeHidden();
      await expect.poll(() => readDocument(file)).toContain('The edited paragraph is complete.');
      expect(readDocument(file)).not.toContain(original);
      await undo(window, editor);
      await expect.poll(() => readDocument(file)).toContain(original);
      expect(readDocument(file)).not.toContain('The edited paragraph is complete.');
    },
  );
});

test('AI rewriting preserves heading tags as metadata through replacement, reload and undo', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.setTimeout(180_000);
  const original =
    '## So what should you use? {[factCard]}\n\nAn **original** answer.\n\n| Model | Score |\n| --- | --- |\n| Writer | 42 |\n';
  const rewritten = original.replace('An **original** answer.', 'A **rewritten** answer.');
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    {
      document: original,
      readyText: 'So what should you use?',
      replies: [{ text: rewritten, finishReason: 'stop' }],
    },
    async ({ window, editor, file, fake }) => {
      await editor.focus();
      await window.keyboard.press('ControlOrMeta+A');
      await openAiMenuItem(window, 'Rewrite selection…');
      const dialog = window.getByRole('dialog', { name: 'Rewrite with AI', exact: true });
      await dialog.getByRole('button', { name: 'Generate', exact: true }).click();
      const apply = dialog.getByRole('button', { name: 'Replace selection' });
      await expect(apply).toBeEnabled({ timeout: ANSWER_TIMEOUT_MS });
      const request = fake.chats[0].messages.at(-1)?.content ?? '';
      const selection = request.split('<selection>\n')[1]?.split('\n</selection>')[0] ?? '';
      expect(selection).toContain('## So what should you use? {[factCard]}');
      expect(selection).toContain('An **original** answer.');
      expect(selection).toContain('| Model | Score |');
      await apply.click();
      await expect(dialog).toBeHidden();
      const heading = editor.locator('h2[data-template="factCard"]');
      await expect(heading).toHaveText('So what should you use?');
      await expect(editor).not.toContainText('{[factCard]}');
      await expect(editor.locator('strong')).toHaveText('rewritten');
      await expect(editor.locator('table')).toContainText('Writer');
      await expect.poll(() => readDocument(file)).toContain('A **rewritten** answer.');
      expect(readDocument(file)).toContain('## So what should you use? {[factCard]}');
      await test.info().attach('Tagged rewrite', {
        body: await editor.screenshot({ path: test.info().outputPath('tagged-rewrite.png') }),
        contentType: 'image/png',
      });
      await undo(window, editor);
      await expect.poll(() => readDocument(file)).toContain('An **original** answer.');
      await expect(heading).toHaveText('So what should you use?');
      expect(readDocument(file)).toContain('{[factCard]}');
      await editor.focus();
      await window.keyboard.press('ControlOrMeta+Shift+Z');
      await expect.poll(() => readDocument(file)).toContain('A **rewritten** answer.');
      await expectSavedBeforeReload(window);
      await window.reload();
      await window.locator('.db-tree-row[data-path$="ai-review.md"]').click();
      await expect(
        window.locator('.squisq-editor-content h2[data-template="factCard"]'),
      ).toHaveText('So what should you use?');
      await expect(window.locator('.squisq-editor-content').first()).not.toContainText(
        '{[factCard]}',
      );
      await expect(window.locator('.squisq-editor-content strong')).toHaveText('rewritten');
    },
  );
});

test('Stop ends a streaming draft at the provider and inserts nothing', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.setTimeout(180_000);
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    { chunkDelayMs: 1_500 },
    async ({ window, editor, file, fake }) => {
      await caretAtNewParagraph(window, editor);
      await openAiMenuItem(window, 'Add content…');
      const dialog = window.getByRole('dialog', { name: 'Add content with AI' });
      await dialog
        .getByRole('textbox', { name: 'What should be added?' })
        .fill('Add a closing line.');
      await dialog.getByRole('button', { name: 'Generate' }).click();
      const output = dialog.locator('.db-ai-draft-output');
      await expect(output).not.toHaveValue('');
      await dialog.getByRole('button', { name: 'Stop' }).click();

      await expect(dialog.getByText('Generation stopped.')).toBeVisible();
      const partial = await output.inputValue();
      expect(FAKE_COMPOSE_TEXT.startsWith(partial.trim())).toBe(true);
      expect(partial.trim()).not.toBe(FAKE_COMPOSE_TEXT);
      // The cancel reached the provider: the stream closed before its end.
      await expect.poll(() => fake.abandonedStreams).toBe(1);

      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toBeHidden();
      await window.waitForTimeout(1_000);
      expect(readDocument(file)).not.toContain(partial.trim());
    },
  );
});

test('AI rewrite shows prefill and token activity, and Stop works before text arrives', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}, testInfo) => {
  test.setTimeout(180_000);
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    {
      chunkDelayMs: 1_500,
      chatProgress: [
        { phase: 'prefill', percent: 50, outputTokens: null, tokensPerSecond: null },
        { phase: 'reasoning', percent: null, outputTokens: 32, tokensPerSecond: 16 },
      ],
    },
    async ({ window, editor, file, fake }) => {
      await editor.locator('p', { hasText: 'The results was mixed' }).click({ clickCount: 3 });
      await openAiMenuItem(window, 'Rewrite selection…');
      const dialog = window.getByRole('dialog', { name: 'Rewrite with AI' });
      const selection = dialog.locator('.db-ai-selection-preview blockquote');
      // A solid 1px frame on every side. Chromium draws borders in whole device
      // pixels, so at a fractional Windows scale 1px measures less (0.666667px
      // at 150%); compare against that hairline, which is exactly 1px at 100%.
      await expect
        .poll(() =>
          selection.evaluate((element) => {
            const style = getComputedStyle(element);
            const ratio = globalThis.devicePixelRatio;
            const hairline = Math.max(1, Math.floor(ratio)) / ratio;
            return ['top', 'right', 'bottom', 'left'].map((side) => {
              const width = parseFloat(style.getPropertyValue(`border-${side}-width`));
              const measured = Math.abs(width - hairline) < 0.001 ? '1px' : `${width}px`;
              return `${side} ${style.getPropertyValue(`border-${side}-style`)} ${measured}`;
            });
          }),
        )
        .toEqual(['top solid 1px', 'right solid 1px', 'bottom solid 1px', 'left solid 1px']);
      await dialog.getByRole('button', { name: 'Generate' }).click();
      await expect(dialog.getByRole('progressbar')).toHaveAttribute('value', '50');
      await expect(dialog.getByRole('status')).toContainText('Processing input (prefill)… 50%');
      await expect(dialog.getByRole('textbox', { name: 'AI draft' })).toHaveValue('');
      await dialog.screenshot({ path: testInfo.outputPath('rewrite-prefill.png') });
      await dialog.getByRole('button', { name: 'Stop' }).click();
      // Stopped before any text: the dialog returns to the prompt, not to an empty draft.
      const generateAgain = dialog.getByRole('button', { name: 'Generate', exact: true });
      await expect(generateAgain).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Stop' })).toHaveCount(0);
      await expect(dialog.getByRole('textbox', { name: 'AI draft' })).toHaveCount(0);
      await expect(dialog.getByText('Generation stopped.')).toHaveCount(0);
      await expect.poll(() => fake.abandonedStreams).toBe(1);
      expect(readDocument(file)).toBe(DOCUMENT);
      expect(fake.chats[0].streamOptions).toEqual({ include_usage: true, include_progress: true });

      await generateAgain.click();
      await expect(dialog.getByRole('status')).toContainText('Thinking');
      await expect(dialog.locator('.db-ai-generation-status')).toContainText(
        '32 tokens generated · 16.0 tokens/s',
      );
      await expect(dialog.getByRole('progressbar')).toHaveCount(0);
      await expect(dialog.getByRole('textbox', { name: 'AI draft' })).toHaveValue('');
      await expect(dialog.getByRole('status')).toContainText('Writing');
      await expect(dialog.getByRole('button', { name: 'Replace selection' })).toBeEnabled();
      await expect(dialog.locator('.db-ai-generation-status')).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      expect(readDocument(file)).toBe(DOCUMENT);
    },
  );
});

test('Illustrate finds ideas, draws them when asked, and inserts them as one undo step', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.setTimeout(upstream ? 900_000 : 180_000);
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    {
      ...(upstream ? { upstream } : {}),
      document: DIAGRAM_DOCUMENT,
      readyText: 'moved to monthly',
    },
    async ({ window, editor, file, fake }) => {
      await openAiMenuItem(window, 'Illustrate document…');
      const panel = window.getByRole('complementary', { name: 'AI illustrations' });
      // Step one: ideas to review and edit. Nothing is drawn until asked.
      await expect(panel.getByRole('button', { name: 'Find ideas again' })).toBeVisible({
        timeout: ANSWER_TIMEOUT_MS * 3,
      });
      const ideas = await panel.locator('.db-ai-idea-card').count();
      if (!upstream) expect(ideas).toBe(2);
      test.skip(ideas === 0, 'The model suggested no diagrams for this document.');
      if (!upstream) expect(fake.chats.length).toBe(1);
      await expect(panel.locator('.db-ai-diagram-preview')).toHaveCount(0);
      await expect(panel.locator('.db-ai-idea-card textarea').first()).not.toHaveValue('');
      await test.info().attach('Illustrate ideas', {
        body: await panel.screenshot({ path: test.info().outputPath('illustrate-ideas.png') }),
        contentType: 'image/png',
      });

      // Step two: draw every idea, then insert.
      await panel
        .getByRole('button', { name: `Draw ${String(ideas)} picture${ideas === 1 ? '' : 's'}` })
        .click();
      await expect(
        panel.locator('.db-ai-illustrate-card').filter({
          has: window.getByRole('button', { name: 'Edit idea' }),
        }),
      ).toHaveCount(ideas, { timeout: ANSWER_TIMEOUT_MS * 3 });
      const ready = panel.locator('.db-ai-illustrate-card').filter({
        has: window.getByRole('button', { name: 'Insert', exact: true }),
      });
      const count = await ready.count();
      // A real model may decline to suggest anything; the fake always suggests two.
      if (!upstream) expect(count).toBe(2);
      test.skip(count === 0, 'The model drew none of its ideas.');
      await expect(ready.first().locator('.db-ai-diagram-preview[role="img"]')).toBeVisible();
      await test.info().attach('Illustrate pictures', {
        body: await panel.screenshot({ path: test.info().outputPath('illustrate-pictures.png') }),
        contentType: 'image/png',
      });

      // Each picture is rated after it is drawn; the fake rates both well.
      if (!upstream) await expect(panel.locator('.db-ai-illustrate-card--low')).toHaveCount(0);
      if (count > 1) {
        await panel.getByRole('button', { name: `Insert all (${String(count)})` }).click();
      } else {
        await ready.first().getByRole('button', { name: 'Insert', exact: true }).click();
      }
      // A real model may rate a picture low, and inserting it then asks first.
      const lowRated = window.getByRole('dialog', { name: /rated low\?$/u });
      if (
        upstream &&
        (await lowRated.waitFor({ timeout: 3_000 }).then(
          () => true,
          () => false,
        ))
      ) {
        await lowRated.getByRole('button', { name: /^Insert (anyway|all \d+)$/u }).click();
      }
      await expect.poll(() => diagramCount(file)).toBe(count);
      expect(readDocument(file)).toContain('Customers are notified by email.');

      await undo(window, editor);
      await expect.poll(() => diagramCount(file)).toBe(0);
      expect(readDocument(file)).toContain('moved to monthly releases in 2023.');

      // One plan call, then per idea a drawing call and a rating of what it drew.
      if (!upstream) {
        expect(fake.chats.map((chat) => chat.responseFormat ?? null)).toEqual([
          null,
          null,
          'picture_rating',
          null,
          'picture_rating',
        ]);
      }
    },
  );
});

test('Diagram this… draws the selected text and inserts it after it, one undo step', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.setTimeout(upstream ? 600_000 : 180_000);
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    {
      ...(upstream ? { upstream } : {}),
      document: DIAGRAM_DOCUMENT,
      readyText: 'moved to monthly',
    },
    async ({ window, editor, file }) => {
      const paragraph = editor.locator('p', { hasText: 'The team drafts the release notes.' });
      await paragraph.click({ clickCount: 3 });
      await paragraph.click({ button: 'right' });
      await window
        .getByRole('menu', { name: 'Editor actions' })
        .getByRole('menuitem', { name: 'Diagram this…' })
        .click();

      const dialog = window.getByRole('dialog', { name: 'Insert diagram with AI' });
      await expect(dialog.locator('.db-ai-selection-preview')).toContainText(
        'The team drafts the release notes.',
      );
      await dialog.getByRole('button', { name: 'Generate' }).click();
      const insert = dialog.getByRole('button', { name: 'Insert', exact: true });
      await expect(insert).toBeEnabled({ timeout: ANSWER_TIMEOUT_MS });
      await expect(dialog.locator('.db-ai-diagram-preview[role="img"]')).toBeVisible();
      await insert.click();
      await expect(dialog).toBeHidden();

      await expect.poll(() => diagramCount(file)).toBe(1);
      const text = readDocument(file);
      // After the selected paragraph, before the next section.
      const at = Math.min(
        ...DIAGRAM_MARKERS.map((marker) => text.indexOf(marker)).filter((index) => index >= 0),
      );
      expect(at).toBeGreaterThan(text.indexOf('Customers are notified by email.'));
      expect(at).toBeLessThan(text.indexOf('## History'));

      await undo(window, editor);
      await expect.poll(() => diagramCount(file)).toBe(0);
    },
  );
});

const TABLE_DOCUMENT = [
  '# Model results',
  '',
  'Bigger models scored higher this round.',
  '',
  '## Scores',
  '',
  '| Model | Docbench | Review | Writing |',
  '| --- | --: | --: | --: |',
  '| Alpha 5 | 88.0 | 85 | 90 |',
  '| Beta 2 Mini | 85.0 | 78 | 90 |',
  '| Gamma 27B | 82.0 | 71 | 88 |',
  '| Delta 4B | 75.7 | 56 | 86 |',
  '| Echo X2 | 66.4 | 31 | 84 |',
  '',
  'Each model ran every task three times.',
  '',
  '## Notes',
  '',
  'Scores are out of 100.',
  '',
].join('\n');

test('Analyze table… suggests charts and findings for a right-clicked table and inserts them, one undo step', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.setTimeout(upstream ? 600_000 : 180_000);
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    {
      ...(upstream ? { upstream } : {}),
      document: TABLE_DOCUMENT,
      readyText: 'Bigger models scored higher',
    },
    async ({ window, editor, file }) => {
      // A right-click outside any table offers no analysis.
      await editor
        .locator('p', { hasText: 'Bigger models scored higher' })
        .click({ button: 'right' });
      const menu = window.getByRole('menu', { name: 'Editor actions' });
      await expect(menu).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: 'Analyze table…' })).toHaveCount(0);
      await window.keyboard.press('Escape');

      await editor.locator('td', { hasText: 'Gamma 27B' }).click({ button: 'right' });
      await menu.getByRole('menuitem', { name: 'Analyze table…' }).click();

      const dialog = window.getByRole('dialog', { name: 'Analyze table' });
      await expect(dialog).toContainText('The table in “Scores”, 5 rows and 4 columns.');
      // The picked chart arrives ticked and previewed; the finding waits to be ticked.
      await expect(
        dialog.locator('.db-ai-chart-gallery .db-ai-diagram-preview').first(),
      ).toBeVisible({
        timeout: ANSWER_TIMEOUT_MS,
      });
      const finding = dialog.locator('.db-ai-finding').first();
      await expect(finding).toBeVisible({ timeout: ANSWER_TIMEOUT_MS });
      await expect(finding.locator('input')).not.toBeChecked();
      await finding.click();
      const insert = dialog.getByRole('button', { name: 'Insert 1 chart and 1 finding' });
      await expect(insert).toBeEnabled();
      await insert.click();
      await expect(dialog).toBeHidden();

      await expect.poll(() => readDocument(file)).toContain('data=#scores');
      const text = readDocument(file);
      expect(text).toContain('## Scores {#scores}');
      // The finding goes right after the table; the chart at the end of its section.
      const findingAt = text.indexOf('\n- The ');
      expect(findingAt).toBeGreaterThan(text.indexOf('| Echo X2 |'));
      expect(findingAt).toBeLessThan(text.indexOf('Each model ran every task'));
      const chartAt = text.indexOf('data=#scores');
      expect(chartAt).toBeGreaterThan(text.indexOf('Each model ran every task'));
      expect(chartAt).toBeLessThan(text.indexOf('## Notes'));

      await undo(window, editor);
      await expect.poll(() => readDocument(file)).not.toContain('data=#scores');
      expect(readDocument(file)).not.toContain('\n- The ');
    },
  );
});

test('A summary is saved beside the document; study cards are written into it, beside their section', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.setTimeout(upstream ? 600_000 : 180_000);
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    upstream ? { upstream } : {},
    async ({ window, file, fake }) => {
      const sidecar = path.join(path.dirname(file), 'ai-review_files', 'ai');
      const footerButton = (dialog: Locator, name: string) =>
        dialog.locator('.db-dialog-footer').getByRole('button', { name, exact: true });

      // A summary: generated, saved in the sidecar, shown as a page.
      await openAiMenuItem(window, 'Summarize document…');
      const summary = window.getByRole('dialog', { name: 'Summarize with AI' });
      await footerButton(summary, 'Generate summary').click();
      await expect(summary.locator('.db-ai-study-summary')).toBeVisible({
        timeout: ANSWER_TIMEOUT_MS,
      });
      if (!upstream) {
        await expect(summary.locator('.db-ai-study-summary')).toContainText(FAKE_SUMMARY_OVERVIEW);
      }
      await expect.poll(() => fs.existsSync(path.join(sidecar, 'summary.md'))).toBe(true);
      const savedSummary = fs.readFileSync(path.join(sidecar, 'summary.md'), 'utf8');
      expect(savedSummary).toContain('docblocks-generated: summary');
      expect(savedSummary).toContain('docblocks-source: ai-review.md');
      await test.info().attach('Summary viewer', {
        body: await summary.screenshot({ path: test.info().outputPath('summary-viewer.png') }),
        contentType: 'image/png',
      });
      await footerButton(summary, 'Close').click();
      await expect(summary).toBeHidden();

      // A summary never touches the document itself.
      if (!upstream) expect(readDocument(file)).not.toContain(FAKE_SUMMARY_OVERVIEW);

      // Quiz questions and flashcards are study cards kept with each section:
      // the menu opens the Study cards view, and asks the model nothing yet.
      const before = fake.chats.length;
      await openAiMenuItem(window, 'Create flashcards…');
      const view = window.getByRole('region', { name: 'Study cards', exact: true });
      await expect(view).toBeVisible();
      expect(fake.chats.length).toBe(before);
      const generate = view.getByRole('button', { name: 'Generate for this section' });
      await expect(generate).toBeEnabled({ timeout: 30_000 });
      await generate.click();
      if (!upstream) {
        // The cards land under their section, in the document, marked as AI's.
        await expect
          .poll(() => readDocument(file), { timeout: ANSWER_TIMEOUT_MS })
          .toMatch(/\{\[flashcard passage=\S+ origin=ai\]\}/u);
        const saved = readDocument(file);
        expect(saved.indexOf('{[flashcard')).toBeGreaterThan(saved.indexOf('DocBlocks stood out'));
        expect(fake.chats.at(-1)?.responseFormat).toBe('study_flashcards');
        await expect(view.getByText(/cards? (?:was|were) added/u)).toBeVisible();
      }
      // Nothing is saved beside the document any more.
      expect(fs.existsSync(path.join(sidecar, 'flashcards.md'))).toBe(false);
      await test.info().attach('Study cards view', {
        body: await view.screenshot({ path: test.info().outputPath('study-cards.png') }),
        contentType: 'image/png',
      });

      if (!upstream) {
        // Studied in Use › Flashcards.
        await view.getByRole('button', { name: 'Study these cards' }).click();
        // The deck's controls may sit in the status bar.
        await window.getByRole('button', { name: 'Reveal', exact: true }).click();
        await expect(window.getByRole('region', { name: 'Answer' })).toBeVisible();
      }
    },
  );
});

test('Generate image renders on the connected Gezel and inserts the picture beside the document', async ({
  launchApp,
  workspaceDir,
  gezelHome,
}) => {
  test.setTimeout(180_000);
  await withConnectedEditor(
    launchApp,
    workspaceDir,
    gezelHome,
    { images: true },
    async ({ window, editor, file, fake }) => {
      await caretAtNewParagraph(window, editor);
      await openAiMenuItem(window, 'Generate image…');
      const panel = window.getByRole('complementary', { name: 'Generate image' });
      const description = panel.getByRole('textbox', { name: 'Description' });
      await expect(description).toBeVisible({ timeout: 30_000 });
      await description.fill('A lighthouse at dusk');
      await panel.getByRole('button', { name: 'Generate', exact: true }).click();
      await expect(panel.locator('img.db-ai-image-preview')).toBeVisible({ timeout: 30_000 });
      await panel.getByRole('button', { name: 'Insert', exact: true }).click();
      await expect
        .poll(() => readDocument(file))
        .toMatch(
          /!\[A lighthouse at dusk\]\(<?ai-review_files\/generated-a-lighthouse-at-dusk-7-[a-z0-9]+\.png>?\)/u,
        );
      const media = fs.readdirSync(path.join(workspaceDir, 'ai-review_files'));
      const saved = media.find((name) => name.startsWith('generated-a-lighthouse-at-dusk-7-'));
      expect(saved).toBeTruthy();
      expect(
        fs
          .readFileSync(path.join(workspaceDir, 'ai-review_files', saved!))
          .subarray(1, 4)
          .toString(),
      ).toBe('PNG');
      // The render went to the connected Gezel with the granted token, never to chat.
      expect(fake.images).toHaveLength(1);
      expect(fake.images[0]).toMatchObject({
        prompt: 'A lighthouse at dusk',
        model: FAKE_IMAGE_MODEL,
        aspect_ratio: '1:1',
        authorization: `Bearer ${FAKE_GEZEL_TOKEN}`,
      });
      expect(fake.chats).toHaveLength(0);
    },
  );
});
