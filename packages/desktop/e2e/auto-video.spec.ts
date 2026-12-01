/**
 * AI → Auto-create presentation video: one dialog takes a document to a
 * narrated MP4 — pictures, AI slide summaries, narration, render — and a
 * second visit keeps the narration it made.
 *
 * Routine runs use the scripted Gezel and stand-in speech. A qualification
 * run uses a real model and real voices, and keeps every video:
 *
 *   DOCBLOCKS_E2E_AUTO_VIDEO_UPSTREAM=http://127.0.0.1:18461/v1 \
 *   DOCBLOCKS_E2E_AUTO_VIDEO_MODEL=qwen3.8-27b-q4 \
 *   DOCBLOCKS_E2E_AUTO_VIDEO_DOCS=community-garden-handbook.md,harbor-town-history.md \
 *   DOCBLOCKS_E2E_KOKORO_MODEL=/abs/model_quantized.onnx \
 *   DOCBLOCKS_E2E_KOKORO_VOICE=/abs/af_heart.bin \
 *   npx playwright test --config=packages/desktop/e2e/playwright.config.ts auto-video
 *
 * Documents come from scripts/fixtures/auto-video; the MP4s, the
 * resulting Markdown and a few frames' worth of screenshots go to
 * reports/auto-video/full/<model>/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import type { DocBlocksHostAPI } from '@bendyline/docblocks/host';
import { parseMarkdown } from '@bendyline/squisq/markdown';
import { markdownToDoc } from '@bendyline/squisq/doc';
import { buildNarrationScript } from '@bendyline/squisq/narration';
import { readPresentationHints } from '@bendyline/squisq/transform';
import { test, expect } from './fixtures.js';
import { readMp4Summary } from './mp4-summary.js';
import { startFakeGezel, FAKE_GEZEL_CODE } from './fake-gezel.js';
import { installFakeSpeechModels } from './fake-speech.js';
import { openDocumentAction } from '../../../e2e/helpers/toolbar.js';

const repo = path.resolve(import.meta.dirname, '../../..');
const corpus = path.join(repo, 'scripts/fixtures/auto-video');

const SCRIPT = `# Ship a feature

Shipping a feature well takes a plan, a review and a careful launch. This short guide explains the routine the team follows every time.

## How a release goes out

The release happens in stages. First the team drafts the plan, then a manager reviews it, and next the launch is announced. Finally the team measures adoption and repeats the review.

## Where the routine came from

The company was founded in 2019, shipped its first product in 2021, and opened a Berlin office in 2023. The routine grew with it, one launch at a time.

## After the launch

Support answers questions in the help centre during the first week and writes down what customers ask most, so the next release can answer it first.
`;

const spoken = (markdown: string) =>
  buildNarrationScript(markdownToDoc(parseMarkdown(markdown))).sourceText;

const host = (window: Page) =>
  window.evaluate(
    async () =>
      (
        await (
          globalThis as typeof globalThis & { docBlocksHost: DocBlocksHostAPI }
        ).docBlocksHost.ai!.status()
      ).kind,
  );

/** Settings › AI: turn AI on and connect the (fake) Gezel. */
async function connectAi(window: Page, approve: () => void) {
  await window.locator('.db-app-menu-btn').click();
  await window.getByRole('menuitem', { name: 'Settings' }).click();
  const settings = window.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('tab', { name: 'AI', exact: true }).click();
  const section = settings.getByRole('group', { name: 'AI assistance' });
  await section.getByRole('checkbox', { name: 'Use AI features' }).check();
  await section.getByRole('button', { name: 'Connect Gezel app…' }).click();
  await expect(section.locator('.db-settings-ai-code')).toHaveText(FAKE_GEZEL_CODE);
  approve();
  await expect.poll(() => host(window), { timeout: 60_000 }).toBe('ready');
  await window.keyboard.press('Escape');
}

/** Keep the exporter's MP4 Blob, so the test can save it without the native dialog. */
async function captureMp4(window: Page) {
  await window.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (object) => {
      const url = create(object);
      if (object instanceof Blob && object.type === 'video/mp4')
        (globalThis as typeof globalThis & { exportedMp4?: Blob }).exportedMp4 = object;
      return url;
    };
  });
}

/** Save the captured MP4 through a remembered export grant, as Save as MP4… would. */
async function saveMp4(window: Page, documentId: string, name: string) {
  await window.evaluate(
    async ({ id, file }) => {
      const blob = (globalThis as typeof globalThis & { exportedMp4?: Blob }).exportedMp4;
      if (!blob) throw new Error('The video did not render');
      const api = (globalThis as typeof globalThis & { docBlocksHost: DocBlocksHostAPI })
        .docBlocksHost.exports!;
      const target = await api.resolveTarget!(id, file);
      if (!target.grantId) throw new Error('Missing test export grant');
      await api.save(id, file, target.grantId, await blob.arrayBuffer());
    },
    { id: documentId, file: name },
  );
}

/** Pre-authorize where the document's MP4 is saved, standing in for the Save dialog's answer. */
function grantMp4Target(userDataDir: string, documentId: string, output: string) {
  const settingsFile = path.join(userDataDir, 'settings.json');
  const settings = fs.existsSync(settingsFile)
    ? (JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as Record<string, unknown>)
    : { workspaces: [] };
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(
    settingsFile,
    JSON.stringify({
      ...settings,
      exportTargets: {
        [createHash('sha256').update(documentId).digest('hex')]: {
          byExtension: { mp4: { path: output, confirmedByPicker: true } },
        },
      },
    }),
  );
}

async function defaultWorkspaceId(window: Page): Promise<string> {
  return window.evaluate(
    async () =>
      (
        await (
          globalThis as typeof globalThis & { docBlocksHost: DocBlocksHostAPI }
        ).docBlocksHost.workspaces!.getDefault()
      ).id,
  );
}

const upstream = process.env.DOCBLOCKS_E2E_AUTO_VIDEO_UPSTREAM?.trim();
const upstreamModel = process.env.DOCBLOCKS_E2E_AUTO_VIDEO_MODEL?.trim();
const kokoroModel = process.env.DOCBLOCKS_E2E_KOKORO_MODEL;
const kokoroVoice = process.env.DOCBLOCKS_E2E_KOKORO_VOICE;
const qualification = !!upstream && !!upstreamModel;
const documents = qualification
  ? (process.env.DOCBLOCKS_E2E_AUTO_VIDEO_DOCS ?? 'community-garden-handbook.md')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
  : ['ship-a-feature.md'];

for (const name of documents) {
  test(`auto-creates a narrated presentation video: ${name}`, async ({
    launchApp,
    userDataDir,
    workspaceDir,
    gezelHome,
  }, testInfo) => {
    test.setTimeout(qualification ? 3_600_000 : 600_000);
    const realVoice = !!kokoroModel && !!kokoroVoice;
    const env = installFakeSpeechModels(userDataDir, {
      ...(realVoice ? { kokoro: { model: kokoroModel, voice: kokoroVoice } } : {}),
    });
    if (realVoice) env.DOCBLOCKS_SPEECH_KOKORO_ENTRY = '';
    const file = path.join(workspaceDir, name);
    const source = qualification ? fs.readFileSync(path.join(corpus, name), 'utf8') : SCRIPT;
    fs.writeFileSync(file, source);
    const fake = await startFakeGezel({
      home: gezelHome,
      ...(qualification ? { upstream: { baseUrl: upstream, model: upstreamModel } } : {}),
    });
    try {
      const probe = await launchApp([], env);
      await probe.window.waitForSelector('.db-shell', { timeout: 30_000 });
      const documentId = JSON.stringify([await defaultWorkspaceId(probe.window), name]);
      await probe.close();
      const outputDir = qualification
        ? path.join(repo, 'reports/auto-video/full', upstreamModel.replace(/[^\w.-]+/gu, '_'))
        : testInfo.outputPath();
      const output = path.join(outputDir, name.replace(/\.md$/u, '.mp4'));
      // Replacing a file asks first, in a native dialog no test can answer.
      fs.rmSync(output, { force: true });
      grantMp4Target(userDataDir, documentId, output);

      const { window } = await launchApp([], env);
      await window.waitForSelector('.db-shell', { timeout: 30_000 });
      await connectAi(window, () => fake.approve());
      await captureMp4(window);
      await window.locator(`.db-tree-row[data-path$="${name}"]`).click();
      await expect(window.locator('.squisq-editor-content').first()).toBeVisible();

      // Offered once a narration voice is downloaded, as it is here.
      await openDocumentAction(window, 'AI');
      await window.getByRole('menuitem', { name: 'Auto-create presentation video…' }).click();
      const dialog = window.getByRole('dialog', { name: 'Auto-create presentation video' });
      await expect(dialog.getByRole('combobox', { name: 'Voice' })).not.toHaveValue('');
      // A real-voice run installs one voice's file; narrate with it.
      if (realVoice)
        await dialog.getByRole('combobox', { name: 'Voice' }).selectOption({ label: 'Heart' });
      await expect(dialog).toContainText('Narrate the whole document with');
      await dialog.screenshot({ path: testInfo.outputPath('setup.png') });
      await dialog.getByRole('button', { name: 'Create video', exact: true }).click();

      // The steps run in order, then the video plays in the dialog.
      const steps = dialog.getByRole('list', { name: 'Steps' });
      await expect(steps.getByRole('listitem')).toHaveCount(4);
      await expect(dialog.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
      // While it renders, the video shows frame by frame where it will play.
      const preview = dialog.getByRole('img', { name: 'Preview of the video as it is made' });
      await expect(preview).toBeVisible({ timeout: qualification ? 3_000_000 : 400_000 });
      await expect(dialog).toContainText(/Preview, without sound · \d+:\d\d of \d+:\d\d/u);
      await dialog.screenshot({
        path: path.join(outputDir, `${name.replace(/\.md$/u, '')}-rendering.png`),
      });
      const player = dialog.getByLabel('The finished video');
      await expect(player).toBeVisible({ timeout: qualification ? 3_000_000 : 400_000 });
      // The finished video takes the preview's place.
      await expect(preview).toHaveCount(0);
      await dialog.screenshot({
        path: path.join(outputDir, `${name.replace(/\.md$/u, '')}-done.png`),
      });
      await expect(dialog.getByRole('button', { name: 'Save as MP4…', exact: true })).toBeEnabled();

      // Every step wrote into the document as its tool would.
      const saved = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(path.join(outputDir, name), saved);
      const parsed = markdownToDoc(parseMarkdown(saved));
      expect(parsed.frontmatter?.['squisq-transform']).toBe('dynamic-slides');
      const aiSlides = readPresentationHints(parsed).hints.blocks.flatMap((block) =>
        (block.slides ?? []).filter((slide) => slide.origin === 'ai'),
      );
      expect(aiSlides.length).toBeGreaterThan(0);
      const media = /\{\[audio src=([^\s\]]+) anchor=document\]\}/u.exec(saved)?.[1];
      expect(media).toBeTruthy();
      const sidecar = fs
        .readdirSync(workspaceDir, { recursive: true, encoding: 'utf8' })
        .find((entry) => entry.endsWith(`${path.basename(media!)}.timing.json`));
      const timing = JSON.parse(fs.readFileSync(path.join(workspaceDir, sidecar!), 'utf8')) as {
        duration: number;
        sourceText: string;
        generator?: { method?: string; voice?: string };
      };
      // The take was made from the final text, so the deck follows it.
      expect(timing.sourceText).toBe(spoken(saved));
      expect(timing.generator?.method).toBe('tts');
      expect(timing.generator?.voice).toBeTruthy();
      if (!qualification) {
        // The scripted planner suggests a flowchart and a timeline.
        expect(saved).toMatch(/```(?:mermaid|timeline)/u);
      }

      // The rendered video is the narrated deck.
      await saveMp4(window, documentId, path.basename(output));
      const mp4 = readMp4Summary(fs.readFileSync(output));
      expect(mp4.tracks).toContain('vide');
      expect(Math.abs((mp4.duration ?? 0) - timing.duration)).toBeLessThan(1);
      fs.writeFileSync(
        path.join(outputDir, `${name.replace(/\.md$/u, '')}-mp4.json`),
        JSON.stringify({ ...mp4, narration: timing.duration }, null, 2),
      );
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(dialog).toBeHidden();

      // A second visit keeps the narration it just made with this voice.
      await openDocumentAction(window, 'AI');
      await window.getByRole('menuitem', { name: 'Auto-create presentation video…' }).click();
      await expect(dialog).toContainText('Keep the narration made earlier with');
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    } finally {
      await fake.close();
    }
  });
}
