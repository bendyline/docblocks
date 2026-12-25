/**
 * Auto-create presentation video, without any UI.
 *
 * Runs DocBlocks' existing tools on the open document, one after another,
 * each writing its result into the document as Illustrate, Suggest with AI
 * and Generate narration do on their own:
 *
 * 1. **Illustrate** — Illustrate document's planner picks passages a picture
 *    would help, each idea is drawn and checked, the model scores each
 *    picture for how much it helps, and the best that score at least 60 go
 *    in, up to what the document's length has room for. Sections that
 *    already show a picture are left out and count against that room, so
 *    running it again piles none on.
 * 2. **Summarize** — the summary style becomes Custom and Squisq words every
 *    slide with the model. AI wording replaces earlier AI wording; slides the
 *    author worded or hid are left as they are.
 * 3. **Narrate** — the whole document is narrated with the chosen voice. A
 *    take that still fits the text is kept: a recorded one always, a
 *    generated one when it was made with the same voice.
 * 4. **Video** — the document is projected for video export exactly as
 *    Export video projects it. Rendering happens in the browser, so the
 *    caller renders the returned doc.
 *
 * Narration comes after pictures and summaries on purpose. Slides are timed
 * from the narration's word marks whenever the deck is compiled, so summaries
 * fit whichever comes first; summaries are never narrated, so they cannot
 * make a take stale; but a drawing is inserted as headings, which are
 * narrated, so pictures must come before the take is made.
 *
 * Model calls run one at a time. Stopping keeps whatever finished, and a run
 * can resume from the step that failed.
 */

import type { ContentContainer } from '@bendyline/squisq/storage';
import type { Doc, MediaProvider } from '@bendyline/squisq/schemas';
import type { PresentationDensity } from '@bendyline/squisq/transform';
import type { AiImagesAPI, DocBlocksHostSpeechAPI } from '@bendyline/docblocks/host';
import type { ChatApi } from '@bendyline/docblocks-engine/ai/chat-once';
import type { MermaidValidator } from '@bendyline/docblocks-engine/ai/diagram-validate';
import { documentTitle } from '@bendyline/docblocks-engine/ai/document-title';
import { imageProgressText } from '../Ai/ai-image-access.js';
import {
  illustrateDocument,
  usableDesignModel,
  type IllustrateDocumentResult,
} from '@bendyline/docblocks-engine/ai/illustrate-pipeline';
import { PresentationInvalidError } from '../Export/export-errors.js';
import { buildVideoExportDoc } from '../Export/video-export-doc.js';
import {
  suggestDocumentSlides,
  type SuggestDocumentSlidesOptions,
  type SuggestDocumentSlidesResult,
} from '@bendyline/docblocks-engine/ai/presentation-ai';
import { generateNarration, readDocumentNarration } from '../Speech/generate-narration.js';
import { squisqSourceEditing } from '../Ai/source-editing.js';

export const AUTO_VIDEO_STEPS = ['illustrate', 'summarize', 'narrate', 'video'] as const;
export type AutoVideoStep = (typeof AUTO_VIDEO_STEPS)[number];

/** What each step is called where a person sees it. */
export const AUTO_VIDEO_STEP_LABELS: Readonly<Record<AutoVideoStep, string>> = {
  illustrate: 'Add illustrations',
  summarize: 'Summarize each section on slides',
  narrate: 'Narrate the document',
  video: 'Make the video',
};

/** The document the run edits. */
export interface AutoVideoDocument {
  /** The document as it is now. */
  read(): string;
  /** Replace it with `next`, as one undo step. */
  write(next: string): void;
}

export interface AutoVideoPorts {
  /** The host's chat, for pictures and slide wording. */
  readonly ai: ChatApi;
  /** The chat model's context window, which sizes the requests. */
  readonly contextWindow: number | null;
  /**
   * The chat model's docbench score for pictures (its `visuals` family), when
   * measured. Below {@link AUTO_VIDEO_MIN_VISUALS} no pictures are added.
   */
  readonly visualsScore?: number | null;
  readonly validateMermaid: MermaidValidator;
  /** Image generation, for design graphics when a design model is ready. */
  readonly images?: AiImagesAPI | null;
  /** The host's narration engine. */
  readonly synthesize?: DocBlocksHostSpeechAPI['synthesize'];
  readonly document: AutoVideoDocument;
  /** Where narration audio and design graphics are saved beside the document. */
  readonly mediaProvider: MediaProvider | null;
  /** The document's folder, for the narration's timing file. */
  readonly container: ContentContainer | null;
  readonly bumpMediaRevision?: () => void;
  /** The document's path, which titles a video whose text has no heading. */
  readonly fileName?: string | null;
  /**
   * Stand-ins for reading and making narration, for a host or test that
   * cannot encode audio; left out, DocBlocks' own.
   */
  readonly narration?: {
    readonly read?: typeof readDocumentNarration;
    readonly generate?: typeof generateNarration;
  };
}

export interface AutoVideoOptions {
  /** A theme to set before anything else; left out, the document keeps its own. */
  readonly themeId?: string | null;
  /** The narration voice; left out, the one chosen in Settings. */
  readonly voice?: string | null;
  /** How many slides each section gets (default: key points). */
  readonly density?: PresentationDensity;
  /** Resume here: earlier steps already ran and their results are in the document. */
  readonly from?: AutoVideoStep;
  /** Run only these steps (the corpus harness runs the first two). */
  readonly only?: readonly AutoVideoStep[];
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: AutoVideoEvent) => void;
  /**
   * Each slide reply as Squisq read it: why it was refused, or what was
   * changed to keep it faithful. For evaluations; the dialog shows outcomes.
   */
  readonly onSlideAttempt?: SuggestDocumentSlidesOptions['onAttempt'];
}

/** How one step went, in a line a person can read. */
export interface AutoVideoStepReport {
  readonly step: AutoVideoStep;
  readonly status: 'done' | 'skipped' | 'failed' | 'stopped';
  readonly summary: string;
  /** Something went partly wrong, but the run went on. */
  readonly warning?: string;
}

export type AutoVideoEvent =
  | { readonly type: 'start'; readonly step: AutoVideoStep }
  | {
      readonly type: 'progress';
      readonly step: AutoVideoStep;
      readonly detail: string;
      readonly done: number | null;
      readonly total: number | null;
    }
  | { readonly type: 'finish'; readonly report: AutoVideoStepReport };

export interface AutoVideoNarration {
  readonly reused: boolean;
  readonly recorded: boolean;
  readonly durationSec: number | null;
  readonly voice: string | null;
}

export interface AutoVideoResult {
  readonly status: 'done' | 'failed' | 'stopped';
  readonly reports: readonly AutoVideoStepReport[];
  /** The step to resume from: the one that failed or was stopped. */
  readonly resumeFrom: AutoVideoStep | null;
  readonly illustrate?: Extract<IllustrateDocumentResult, { status: 'done' }>;
  readonly slides?: SuggestDocumentSlidesResult;
  readonly narration?: AutoVideoNarration;
  /** The projection to render, as Export video renders it. */
  readonly videoDoc?: Doc;
}

/** The summary length the run plans at unless told otherwise. */
export const AUTO_VIDEO_DENSITY: PresentationDensity = 'keypoints';

/**
 * The docbench `visuals` score a model needs for pictures to be added with no
 * one reviewing them. Measured over the auto-video corpus: Qwen 3.5 2B (50.5)
 * drew structures its passages do not have — a list as a flowchart ending in
 * "End", a volunteer messaging an animal — while Gemma 4 12B (84.1) and Qwen
 * 3.8 27B (81.6) drew faithful pictures. A model with no measured score is
 * not held back.
 */
export const AUTO_VIDEO_MIN_VISUALS = 65;

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
}

function formatDuration(seconds: number): string {
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return minutes > 0 ? `${String(minutes)} min ${String(rest)} s` : `${String(rest)} s`;
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** The document with its theme set (`squisq-theme`), the legacy keys removed. */
export async function withDocumentTheme(source: string, themeId: string): Promise<string> {
  const { setFrontmatterValues } = await import('@bendyline/squisq/markdown');
  return setFrontmatterValues(source, { 'squisq-theme': themeId, themeId: null, theme: null });
}

/**
 * Why this document cannot become a presentation (no text, or too long for
 * one deck), or null when it can. Checked before any model call.
 */
export async function presentationProblem(source: string): Promise<string | null> {
  const [{ parseMarkdown }, { markdownToDoc }, { createPresentationPlan }] = await Promise.all([
    import('@bendyline/squisq/markdown'),
    import('@bendyline/squisq/doc'),
    import('@bendyline/squisq/transform'),
  ]);
  try {
    createPresentationPlan(markdownToDoc(parseMarkdown(source)));
    return null;
  } catch (error: unknown) {
    return messageOf(error, 'This document cannot be made into a presentation.');
  }
}

/**
 * Show each drawing or layout that went in between `before` and `after` on
 * the last slide of the section it illustrates (`slideLayout=feature`).
 * Illustrate inserts one as a section of its own, and a section is a slide
 * for as long as its narration, which for a drawing is only its title: left
 * alone, the picture would be on screen for about a second.
 */
export async function showNewDrawingsOnSlides(before: string, after: string): Promise<string> {
  if (before === after) return after;
  const [{ parseMarkdown }, { markdownToDoc }, transform] = await Promise.all([
    import('@bendyline/squisq/markdown'),
    import('@bendyline/squisq/doc'),
    import('@bendyline/squisq/transform'),
  ]);
  const idsIn = (source: string) =>
    new Set([...source.matchAll(/\{#([A-Za-z0-9][\w-]*)/gu)].map((match) => match[1] ?? ''));
  const existing = idsIn(before);
  const doc = markdownToDoc(parseMarkdown(after));
  const added = transform
    .presentationSections(doc)
    .filter((section) => !existing.has(section.blockId) && idsIn(after).has(section.blockId));
  if (added.length === 0) return after;
  let { hints } = transform.presentationDesignToChange(doc);
  for (const section of added)
    hints = transform.withBlockHint(hints, section.blockId, {
      layout: transform.FEATURE_PRESENTATION_LAYOUT,
    });
  return transform.writePresentationHints(after, hints).result;
}

/** Run the steps (see the module comment). Never rejects. */
export async function runAutoVideo(
  ports: AutoVideoPorts,
  options: AutoVideoOptions = {},
): Promise<AutoVideoResult> {
  const { signal } = options;
  const emit = options.onEvent ?? (() => undefined);
  const first = AUTO_VIDEO_STEPS.indexOf(options.from ?? 'illustrate');
  const steps = AUTO_VIDEO_STEPS.filter(
    (step, index) => index >= first && (!options.only || options.only.includes(step)),
  );
  const reports: AutoVideoStepReport[] = [];
  const result: {
    -readonly [K in keyof AutoVideoResult]?: AutoVideoResult[K];
  } = {};
  const progress = (
    step: AutoVideoStep,
    detail: string,
    done: number | null = null,
    total: number | null = null,
  ) => emit({ type: 'progress', step, detail, done, total });
  const finish = (report: AutoVideoStepReport) => {
    reports.push(report);
    emit({ type: 'finish', report });
    return report;
  };
  const end = (status: AutoVideoResult['status'], resumeFrom: AutoVideoStep | null) => ({
    ...result,
    status,
    reports,
    resumeFrom,
  });

  if (options.themeId) {
    const themed = await withDocumentTheme(ports.document.read(), options.themeId);
    if (themed !== ports.document.read()) ports.document.write(themed);
  }

  // A document that cannot become a deck fails before any model call.
  const problem = await presentationProblem(ports.document.read());
  if (problem && steps[0]) {
    emit({ type: 'start', step: steps[0] });
    finish({ step: steps[0], status: 'failed', summary: problem });
    return end('failed', steps[0]);
  }

  for (const step of steps) {
    if (signal?.aborted) return end('stopped', step);
    emit({ type: 'start', step });
    const report = await runStep(step);
    finish(report);
    if (report.status === 'failed') return end('failed', step);
    if (report.status === 'stopped') return end('stopped', step);
  }
  return end('done', null);

  async function runStep(step: AutoVideoStep): Promise<AutoVideoStepReport> {
    switch (step) {
      case 'illustrate':
        return illustrate();
      case 'summarize':
        return summarize();
      case 'narrate':
        return narrate();
      case 'video':
        return video();
    }
  }

  async function illustrate(): Promise<AutoVideoStepReport> {
    const step = 'illustrate';
    if (ports.visualsScore != null && ports.visualsScore < AUTO_VIDEO_MIN_VISUALS)
      return {
        step,
        status: 'skipped',
        summary:
          'No pictures added: this model draws diagrams unreliably. Choose a larger model in Settings to add them.',
      };
    progress(step, 'Finding passages a picture would help…');
    const source = ports.document.read();
    const designModel = ports.images ? await usableDesignModel(ports.images) : null;
    const done = await illustrateDocument({
      ai: ports.ai,
      source,
      title: documentTitle(source),
      contextWindow: ports.contextWindow,
      validateMermaid: ports.validateMermaid,
      images: ports.images ?? null,
      designModel,
      media: ports.mediaProvider,
      editing: squisqSourceEditing,
      ...(signal ? { signal } : {}),
      onEvent: (event) => {
        if (event.type === 'planned' && event.picks.length > 0)
          progress(step, `Found ${plural(event.picks.length, 'idea')} for pictures`);
        if (event.type === 'drawing')
          progress(
            step,
            `Drawing picture ${String(event.index + 1)} of ${String(event.total)}: ${event.pick.title}`,
            event.index,
            event.total,
          );
        if (event.type === 'design-progress')
          progress(step, imageProgressText(event.progress, 'the design model'));
        if (event.type === 'rating')
          progress(
            step,
            `Checking picture ${String(event.index + 1)} of ${String(event.total)}: ${event.pick.title}`,
            event.index,
            event.total,
          );
      },
    });
    if (done.status === 'failed') {
      // Pictures are an addition: the video goes on without them.
      return { step, status: 'done', summary: 'No pictures added.', warning: done.message };
    }
    result.illustrate = done;
    // Pictures go into the document only if it did not change while they were drawn.
    if (done.source !== source && ports.document.read() === source)
      ports.document.write(await showNewDrawingsOnSlides(source, done.source));
    const inserted = done.picks.filter((pick) => pick.result === 'inserted').length;
    const dropped = done.picks.filter((pick) => pick.result === 'dropped').length;
    const refused = done.picks.filter(
      (pick) =>
        pick.result !== 'inserted' && pick.result !== 'dropped' && pick.result !== 'not-drawn',
    ).length;
    const leftOut = dropped > 0 ? ` Left out ${plural(dropped, 'weaker one')}.` : '';
    const summary =
      done.room === 0
        ? 'No pictures added: the document already has as many as its length has room for.'
        : inserted > 0
          ? `Added ${plural(inserted, 'picture')}.${leftOut}`
          : done.picks.length === 0
            ? 'No passage needed a picture.'
            : `No pictures added.${leftOut}`;
    if (done.cancelled) return { step, status: 'stopped', summary };
    return {
      step,
      status: 'done',
      summary,
      ...(refused > 0
        ? {
            warning: `${plural(refused, 'picture')} did not pass DocBlocks' checks and ${refused === 1 ? 'was' : 'were'} left out.`,
          }
        : {}),
    };
  }

  async function summarize(): Promise<AutoVideoStepReport> {
    const step = 'summarize';
    progress(step, 'Planning the slides…');
    let slides: SuggestDocumentSlidesResult;
    try {
      slides = await suggestDocumentSlides(ports.ai, ports.document.read(), {
        density: options.density ?? AUTO_VIDEO_DENSITY,
        ...(signal ? { signal } : {}),
        ...(options.onSlideAttempt ? { onAttempt: options.onSlideAttempt } : {}),
        onProgress: (completed, total) =>
          progress(
            step,
            `Wording slide ${String(Math.min(completed + 1, total))} of ${String(total)}`,
            completed,
            total,
          ),
      });
    } catch (error: unknown) {
      return { step, status: 'failed', summary: messageOf(error, 'The slides could not be made.') };
    }
    result.slides = slides;
    if (slides.source !== ports.document.read()) ports.document.write(slides.source);
    const parts = [`${String(slides.refined)} of ${plural(slides.slides, 'slide')} worded by AI`];
    if (slides.authored > 0) parts.push(`${String(slides.authored)} kept as you wrote them`);
    const summary = `${parts.join(', ')}.`;
    if (slides.cancelled) return { step, status: 'stopped', summary };
    const warning = slides.error
      ? `AI stopped partway, so the rest keep automatic summaries: ${slides.error}`
      : slides.retained > 0
        ? `${plural(slides.retained, 'slide')} kept ${slides.retained === 1 ? 'its' : 'their'} automatic summary, because the AI's wording could not be checked against the text.`
        : undefined;
    return { step, status: 'done', summary, ...(warning ? { warning } : {}) };
  }

  async function narrate(): Promise<AutoVideoStepReport> {
    const step = 'narrate';
    const synthesize = ports.synthesize;
    if (!synthesize)
      return {
        step,
        status: 'failed',
        summary: 'Narration needs a voice. Download one in Settings.',
      };
    if (!ports.mediaProvider || !ports.container)
      return {
        step,
        status: 'failed',
        summary: 'Save the document in a folder first: narration is saved beside it.',
      };
    const voice = options.voice ?? null;
    const read = ports.narration?.read ?? readDocumentNarration;
    const generate = ports.narration?.generate ?? generateNarration;
    const existing = await read(ports.document.read(), ports.container).catch(() => null);
    if (existing?.fits && (existing.recorded || (voice !== null && existing.voice === voice))) {
      result.narration = {
        reused: true,
        recorded: existing.recorded,
        durationSec: null,
        voice: existing.voice,
      };
      return {
        step,
        status: 'skipped',
        summary: existing.recorded
          ? 'Kept your recorded narration: it still matches the text.'
          : 'Kept the narration made earlier with this voice: it still matches the text.',
      };
    }
    progress(step, 'Preparing the voice…');
    try {
      const made = await generate({
        synthesize,
        ...(voice ? { voice } : {}),
        mediaProvider: ports.mediaProvider,
        container: ports.container,
        getMarkdownSource: () => ports.document.read(),
        setMarkdownSource: (next) => ports.document.write(next),
        ...(ports.bumpMediaRevision ? { bumpMediaRevision: ports.bumpMediaRevision } : {}),
        signal: signal ?? new AbortController().signal,
        onProgress: ({ done, total, resuming }) =>
          progress(
            step,
            `${resuming ? 'Continuing' : 'Narrating'} part ${String(Math.min(done + 1, total))} of ${String(total)}`,
            done,
            total,
          ),
        onSaving: () => progress(step, 'Saving the narration…'),
      });
      if (!made) return { step, status: 'stopped', summary: 'Narration stopped.' };
      result.narration = {
        reused: false,
        recorded: false,
        durationSec: made.durationSec,
        voice: made.voice,
      };
      return { step, status: 'done', summary: `Narrated ${formatDuration(made.durationSec)}.` };
    } catch (error: unknown) {
      if (signal?.aborted) return { step, status: 'stopped', summary: 'Narration stopped.' };
      return {
        step,
        status: 'failed',
        summary: messageOf(error, 'Narrating the document failed.'),
      };
    }
  }

  async function video(): Promise<AutoVideoStepReport> {
    const step = 'video';
    progress(step, 'Preparing the video…');
    try {
      result.videoDoc = await buildVideoExportDoc(ports.document.read(), {
        fileName: ports.fileName ?? null,
        workspaceContainer: ports.container,
        mediaProvider: ports.mediaProvider,
      });
      return { step, status: 'done', summary: 'Ready to render.' };
    } catch (error: unknown) {
      return {
        step,
        status: 'failed',
        summary:
          error instanceof PresentationInvalidError
            ? error.message
            : messageOf(error, 'The video could not be prepared.'),
      };
    }
  }
}
