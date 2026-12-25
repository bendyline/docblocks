/**
 * Run the model calls that turn a document into pictures, in two phases:
 * {@link findIdeas} picks passages and says what each picture should show,
 * and {@link drawIdea} draws one idea. The Illustrate panel lets the person
 * edit and add ideas between the two.
 *
 * Calls run strictly one at a time, each awaiting the previous call's `done`:
 * a local model serves one request at a time anyway, and the mobile host
 * refuses a second operation until the first has fully released its lock —
 * which it does only after delivering `done`, so starting the next call from
 * inside an event callback would be refused.
 */

import { extractPlainText, parseMarkdown } from '@bendyline/squisq/markdown';
import { shapeIsStated } from '@bendyline/squisq/recommend';
import type { MarkdownSourceEdit } from '@bendyline/squisq/markdown';
import type { MarkdownSourceEditing } from './source-editing.js';
import type { AiImageProgress, AiImagesAPI } from '@bendyline/docblocks/host';
import { chatOnce, TRY_AGAIN, type ChatApi } from './chat-once.js';
import { realizeDesign } from './design-brief.js';
import { compileDiagram, type CompiledDiagram, type PictureKind } from './diagram-compile.js';
import { canDrawIllustrations, realizeIllustration, type PictureOutcome } from './illustration.js';
import { saveGeneratedImage, type GeneratedImageMedia } from './insert-generated-image.js';
import { PICTURE_MIN_SCORE, pictureAllowance, ratePicture } from './picture-rating.js';
import { checkGrounding } from './diagram-grounding.js';
import {
  parseDiagramSpec,
  parseLooseNumber,
  type ChartSpec,
  type DiagramKind,
  type DiagramSpec,
} from './diagram-spec.js';
import { validateCompiledDiagram, type MermaidValidator } from './diagram-validate.js';
import {
  planInsertions,
  planningWindows,
  segmentPassages,
  shortlistPassages,
  type Passage,
  type PendingInsertion,
} from './illustrate-passages.js';
import {
  buildKindRequest,
  buildPlanRequest,
  buildRealizeRequest,
  buildRepairRequest,
  inferKind,
  namedKind,
  parseKindResponse,
  parsePlanResponse,
  promptBudget,
  type PlanPick,
  type PromptBudget,
} from './illustrate-prompts.js';

// Moved to chat-once.ts so headless callers avoid the editor imports here;
// re-exported for existing importers.
export { chatOnce, type ChatOutcome } from './chat-once.js';

export type DiagramOutcome =
  | {
      readonly status: 'ready';
      readonly spec: DiagramSpec;
      readonly compiled: CompiledDiagram;
      /** Trims and fixes applied while reading the model's reply. */
      readonly notes: readonly string[];
    }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'cancelled' };

export interface RealizeOptions {
  readonly ai: ChatApi;
  readonly kind: DiagramKind;
  /** The text to draw from: a passage, or the person's selection. */
  readonly material: string;
  readonly heading: string;
  readonly title: string;
  readonly description?: string;
  /** The description is the person's own words, so its facts count as stated too. */
  readonly descriptionFacts?: boolean;
  readonly avoid?: string;
  /**
   * Check the spec's facts against `material`. Off only when the person
   * asked for a diagram with no source text to stick to.
   */
  readonly ground: boolean;
  readonly budget: PromptBudget;
  readonly validateMermaid: MermaidValidator;
  readonly signal?: AbortSignal;
}

/** Ask for, check, and compile one diagram, repairing at most once. */
export async function realizeDiagram(options: RealizeOptions): Promise<DiagramOutcome> {
  let request = buildRealizeRequest({
    kind: options.kind,
    material: options.material,
    heading: options.heading,
    title: options.title,
    description: options.description,
    descriptionFacts: options.descriptionFacts,
    avoid: options.avoid,
    maxTokens: options.budget.realizeTokens,
  });
  const facts =
    options.descriptionFacts && options.description
      ? `${options.material}\n${options.description}`
      : options.material;
  let repaired = false;
  let widened = false;
  for (;;) {
    const outcome = await chatOnce(options.ai, request, options.signal);
    if (outcome.kind === 'cancelled') return { status: 'cancelled' };
    if (outcome.kind === 'error') return { status: 'failed', message: outcome.error.message };

    const parsed = parseDiagramSpec(options.kind, outcome.text);
    if (!parsed.ok) {
      // A reply cut off mid-JSON gets one retry with more room, then a repair.
      if (outcome.truncated && !widened) {
        widened = true;
        request = {
          ...request,
          maxTokens: Math.min(
            (request.maxTokens ?? options.budget.realizeTokens) * 2,
            Math.floor(options.budget.contextTokens / 2),
          ),
        };
        continue;
      }
      if (!repaired) {
        repaired = true;
        request = buildRepairRequest(request, outcome.text, parsed.problem);
        continue;
      }
      // `parsed.problem` is written for the model, in the words of the data
      // format it was asked for. The person is told what happened instead.
      return {
        status: 'failed',
        message: `The model's diagram could not be used. Its reply was incomplete, or not in the form a diagram needs. ${TRY_AGAIN}`,
      };
    }

    if (options.ground) {
      const grounding = checkGrounding(parsed.spec, facts);
      if (!grounding.ok) {
        if (!repaired) {
          repaired = true;
          request = buildRepairRequest(request, outcome.text, grounding.problems.join(' '));
          continue;
        }
        return {
          status: 'failed',
          message: `The diagram used facts that are not in the text. ${grounding.findings.join(' ')}`,
        };
      }
    }

    const compiled = compileDiagram(parsed.spec, { title: options.title });
    const valid = await validateCompiledDiagram(compiled, options.validateMermaid);
    if (options.signal?.aborted) return { status: 'cancelled' };
    if (!valid.ok) {
      return {
        status: 'failed',
        message: `DocBlocks could not draw this diagram. ${valid.message}`,
      };
    }
    return { status: 'ready', spec: parsed.spec, compiled, notes: parsed.notes };
  }
}

const TIME_LABEL =
  /^(\d{4}|q[1-4]\b.*|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\.?(\s+\d{4})?)$/iu;

/**
 * A chart built straight from a markdown table, with no model call: the first
 * column labels the points and the first numeric column gives the values.
 */
export function tableChartSpec(tableMarkdown: string, title: string): ChartSpec | null {
  const table = parseMarkdown(tableMarkdown).children.find((node) => node.type === 'table');
  if (!table || table.type !== 'table') return null;
  const [header, ...rows] = table.children;
  if (!header || rows.length < 2) return null;
  const cell = (row: (typeof rows)[number], column: number) =>
    extractPlainText(row.children[column] ?? { type: 'text', value: '' }).trim();
  const width = Math.max(...rows.map((row) => row.children.length));
  for (let column = 1; column < width; column++) {
    const values = rows.map((row) => parseLooseNumber(cell(row, column)));
    if (values.some((value) => value === null)) continue;
    const labels = rows.map((row) => cell(row, 0)).slice(0, 12);
    return {
      kind: 'chart',
      type: labels.every((label) => TIME_LABEL.test(label)) ? 'line' : 'bar',
      title: title || cell(header, column),
      unit: cell(header, column),
      labels,
      values: (values as number[]).slice(0, labels.length),
    };
  }
  return null;
}

export type FindIdeasOutcome =
  | { readonly status: 'found'; readonly picks: readonly PlanPick[] }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'cancelled' };

/**
 * Phase one: pick the passages a picture would help and say what each picture
 * should show. One planning call, repaired at most once; no picture is drawn.
 */
export async function findIdeas(options: {
  ai: ChatApi;
  source: string;
  title: string;
  budget: PromptBudget;
  /** Offer design graphics in the plan. */
  design?: boolean;
  /** Leave out passages in a section that already shows a picture. */
  skipIllustratedSections?: boolean;
  /** The passages to plan from, when the caller chose them (`source`'s own). */
  passages?: readonly Passage[];
  signal?: AbortSignal;
}): Promise<FindIdeasOutcome> {
  const passages =
    options.passages ??
    segmentPassages(options.source, {
      skipIllustratedSections: options.skipIllustratedSections === true,
    });
  if (passages.length === 0) return { status: 'found', picks: [] };
  const shortlist = shortlistPassages(passages, options.budget.passageCharacters);
  const design = options.design === true;
  const planRequest = buildPlanRequest({
    title: options.title,
    shortlist,
    budget: options.budget,
    design,
  });
  let reply = await chatOnce(options.ai, planRequest, options.signal);
  if (reply.kind === 'cancelled') return { status: 'cancelled' };
  if (reply.kind === 'error') return { status: 'failed', message: reply.error.message };
  let picks = parsePlanResponse(reply.text, shortlist, options.budget.maxSuggestions, design);
  if (picks === null) {
    reply = await chatOnce(
      options.ai,
      buildRepairRequest(planRequest, reply.text, 'It was not a JSON array.'),
      options.signal,
    );
    if (reply.kind === 'cancelled') return { status: 'cancelled' };
    if (reply.kind === 'error') return { status: 'failed', message: reply.error.message };
    picks = parsePlanResponse(reply.text, shortlist, options.budget.maxSuggestions, design);
  }
  if (picks === null) {
    return { status: 'failed', message: "The model's plan could not be read. Try again." };
  }
  return { status: 'found', picks };
}

export interface DrawOptions {
  readonly ai: ChatApi;
  readonly budget: PromptBudget;
  readonly validateMermaid: MermaidValidator;
  readonly signal?: AbortSignal;
}

export type KindChoice =
  | {
      readonly status: 'chosen';
      readonly kind: DiagramKind;
      /** Who chose: the person's words, the model, or keywords when the model could not. */
      readonly by: 'named' | 'model' | 'keywords';
    }
  | { readonly status: 'cancelled' };

/**
 * The kind for Auto: the one the person's words name, else the model's
 * choice, else a keyword guess. A failed or unreadable choice never fails the
 * picture; the drawing call reports a model that is not answering.
 */
export async function chooseKind(options: {
  readonly ai: ChatApi;
  /** What the person asked for, or ''. */
  readonly description: string;
  /** The text the picture is drawn from, or ''. */
  readonly material: string;
  readonly signal?: AbortSignal;
}): Promise<KindChoice> {
  const named = namedKind(options.description);
  if (named) return { status: 'chosen', kind: named, by: 'named' };
  const outcome = await chatOnce(
    options.ai,
    buildKindRequest({ description: options.description, material: options.material }),
    options.signal,
  );
  if (outcome.kind === 'cancelled') return { status: 'cancelled' };
  const chosen = outcome.kind === 'ok' ? parseKindResponse(outcome.text) : null;
  return chosen
    ? { status: 'chosen', kind: chosen, by: 'model' }
    : { status: 'chosen', kind: inferKind(options.description, options.material), by: 'keywords' };
}

/**
 * Phase two for one diagram idea. The idea's prompt says what to draw; its
 * passage supplies the facts. A numeric table asked for as a chart, as the
 * planner suggested it, is charted straight from its cells with no model call.
 */
export async function drawDiagram(
  idea: Omit<PlanPick, 'kind'> & { readonly kind: DiagramKind },
  options: DrawOptions & {
    /** The person wrote or changed the prompt, so its facts count as stated. */
    readonly personPrompt?: boolean;
    /** A summary of an earlier picture, so a redraw gives something different. */
    readonly avoid?: string;
  },
): Promise<DiagramOutcome> {
  if (
    idea.passage.kind === 'table' &&
    idea.kind === 'chart' &&
    !options.personPrompt &&
    !options.avoid
  ) {
    const spec = tableChartSpec(idea.passage.text, idea.title);
    if (spec) {
      const compiled = compileDiagram(spec, { title: idea.title });
      const valid = await validateCompiledDiagram(compiled, options.validateMermaid);
      if (valid.ok) return { status: 'ready', spec, compiled, notes: [] };
    }
  }
  return realizeDiagram({
    ai: options.ai,
    kind: idea.kind,
    material: idea.passage.plain,
    heading: idea.passage.heading,
    title: idea.title,
    description: idea.prompt || undefined,
    descriptionFacts: options.personPrompt,
    avoid: options.avoid,
    ground: true,
    budget: options.budget,
    validateMermaid: options.validateMermaid,
    signal: options.signal,
  });
}

export type IllustrationEvent =
  | { readonly type: 'planning' }
  | { readonly type: 'planned'; readonly picks: readonly PlanPick[] }
  | { readonly type: 'drawing'; readonly index: number; readonly total: number }
  | { readonly type: 'suggestion'; readonly pick: PlanPick; readonly outcome: DiagramOutcome }
  | { readonly type: 'error'; readonly message: string }
  | { readonly type: 'done'; readonly cancelled: boolean };

export interface IllustrationRun {
  readonly done: Promise<void>;
  cancel(): void;
}

/**
 * Both phases back to back, drawing every idea as the planner wrote it and
 * reporting progress through `onEvent`. The eval harness measures this; the
 * panel runs the phases separately so the person can edit ideas in between.
 */
export function startIllustrationRun(options: {
  ai: ChatApi;
  source: string;
  title: string;
  budget: PromptBudget;
  validateMermaid: MermaidValidator;
  onEvent: (event: IllustrationEvent) => void;
}): IllustrationRun {
  const controller = new AbortController();
  const { signal } = controller;
  const emit = options.onEvent;

  const run = async (): Promise<void> => {
    emit({ type: 'planning' });
    const found = await findIdeas({ ...options, signal });
    if (found.status === 'cancelled') return;
    if (found.status === 'failed') {
      emit({ type: 'error', message: found.message });
      return;
    }
    emit({ type: 'planned', picks: found.picks });
    for (const [index, pick] of found.picks.entries()) {
      if (signal.aborted) return;
      emit({ type: 'drawing', index, total: found.picks.length });
      // This run offers no design graphics, so the planner never returns one.
      if (pick.kind === 'design') continue;
      const outcome = await drawDiagram({ ...pick, kind: pick.kind }, { ...options, signal });
      if (outcome.status === 'cancelled') return;
      emit({ type: 'suggestion', pick, outcome });
    }
  };

  const done = run()
    .catch((error: unknown) => {
      emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    })
    .finally(() => emit({ type: 'done', cancelled: signal.aborted }));
  return { done, cancel: () => controller.abort() };
}

/** Labels of a spec, for telling the model what to avoid on Regenerate. */
export function specSummaryForAvoid(compiled: CompiledDiagram): string {
  return `${compiled.title}: ${compiled.summary}`;
}

/** One idea for a picture, as the Illustrate panel holds it or the planner wrote it. */
export interface IdeaToDraw {
  /** The passage the picture takes its facts from and goes after. */
  readonly passage: Passage;
  /** A picture kind, or `auto`: the kind the prompt names, else the model's choice. */
  readonly kind: PictureKind | 'auto';
  readonly title: string;
  /** What the picture should show. */
  readonly prompt: string;
  /** The person wrote or changed the prompt, so its facts count as stated. */
  readonly personPrompt?: boolean;
  /** The person wrote the title, so it need not come from the passage. */
  readonly personTitle?: boolean;
  /** The kind an earlier picture of this idea drew as, so a redraw keeps Auto's choice. */
  readonly previousKind?: PictureKind | null;
  /** A summary of an earlier picture, so a redraw gives something different. */
  readonly avoid?: string;
}

export interface DrawIdeaOptions {
  /** Sends the drawing calls. */
  readonly ai: ChatApi;
  /** Sends the call that chooses Auto's kind; `ai` when left out. */
  readonly chooser?: ChatApi;
  /** The chat model's context window, which sizes the requests. */
  readonly contextWindow: number | null;
  readonly validateMermaid: MermaidValidator;
  /** Renders design graphics, with {@link designModel}. */
  readonly images?: Pick<AiImagesAPI, 'generate'> | null;
  /** The installed image model that renders text, or null when none is usable. */
  readonly designModel?: string | null;
  readonly onDesignProgress?: (progress: AiImageProgress) => void;
  readonly signal?: AbortSignal;
}

/**
 * Draw one idea as the kind it asks for: a diagram, an SVG illustration, or a
 * design graphic. Auto takes the kind the prompt names, the kind an earlier
 * picture drew as, or the model's choice.
 */
export async function drawIdea(
  idea: IdeaToDraw,
  options: DrawIdeaOptions,
): Promise<PictureOutcome> {
  const title = idea.title.trim();
  const prompt = idea.prompt.trim();
  const { signal } = options;
  let kind: PictureKind | null =
    (idea.kind === 'auto' ? namedKind(prompt) : idea.kind) ?? idea.previousKind ?? null;
  if (kind === null) {
    const picked = await chooseKind({
      ai: options.chooser ?? options.ai,
      description: prompt,
      material: idea.passage.plain,
      signal,
    });
    if (picked.status === 'cancelled') return { status: 'cancelled' };
    kind = picked.kind;
  }
  if (kind === 'design') {
    if (!options.images || typeof options.designModel !== 'string') {
      return {
        status: 'failed',
        message: 'Choose a model for design graphics under Settings, AI assistance, to draw this.',
      };
    }
    return realizeDesign({
      ai: options.ai,
      images: options.images,
      model: options.designModel,
      material: idea.passage.plain,
      title,
      prompt,
      personTitle: idea.personTitle === true && title.length > 0,
      signal,
      ...(options.onDesignProgress ? { onProgress: options.onDesignProgress } : {}),
    });
  }
  if (kind === 'illustration') {
    if (options.contextWindow === null || !canDrawIllustrations(options.contextWindow)) {
      return {
        status: 'failed',
        message: 'This model cannot draw illustrations. Choose a diagram kind instead.',
      };
    }
    return realizeIllustration({
      ai: options.ai,
      material: idea.passage.plain,
      description: prompt,
      title,
      avoid: idea.avoid,
      ground: true,
      descriptionFacts: idea.personPrompt === true,
      contextWindow: options.contextWindow,
      signal,
    });
  }
  return drawDiagram(
    { passage: idea.passage, kind, title, prompt },
    {
      ai: options.ai,
      budget: promptBudget(options.contextWindow),
      validateMermaid: options.validateMermaid,
      personPrompt: idea.personPrompt === true,
      avoid: idea.avoid,
      signal,
    },
  );
}

/**
 * The image model design graphics are drawn with: the one chosen in
 * Settings, when it is installed and renders text. Null when there is none,
 * or image generation is not allowed.
 */
export async function usableDesignModel(
  images: Pick<AiImagesAPI, 'access' | 'getPreferences' | 'models'>,
): Promise<string | null> {
  try {
    const access = await images.access();
    if (access.kind !== 'ready') return null;
    const [preferences, models] = await Promise.all([images.getPreferences(), images.models()]);
    const id = preferences.designModel;
    return models.ok &&
      models.value.some(
        (model) => model.id === id && model.state === 'installed' && model.rendersText,
      )
      ? id
      : null;
  } catch {
    return null;
  }
}

/** Diagram kinds that assert how their ideas relate, which the passage must state. */
const SHAPE_KINDS: ReadonlySet<string> = new Set(['cycle', 'funnel', 'pyramid', 'venn', 'matrix']);
/** Years and month names: what places events on a timeline. */
const TIMELINE_DATE =
  /\b(?:1\d{3}|2\d{3}|January|February|March|April|May|June|July|August|September|October|November|December)\b/gu;

/**
 * Why an idea should not be drawn when no one reviews it first, or null.
 * The Illustrate panel shows each idea to a person before anything is drawn;
 * a run with no one choosing holds the planner to its own rules instead: a
 * timeline needs dates the passage states (years or months, not "six
 * weeks"), and a drawing that asserts a shape — a cycle, a funnel, a pyramid,
 * a Venn diagram, a matrix — needs the passage to say its ideas have it
 * (Squisq's `shapeIsStated`, the check slide layouts are held to). A shape
 * the ideas do not have misleads more than no picture.
 */
export function unattendedProblem(pick: PlanPick): string | null {
  const { heading, plain } = pick.passage;
  if (pick.kind === 'timeline' && new Set(plain.match(TIMELINE_DATE) ?? []).size < 2)
    return 'A timeline needs dates the passage states.';
  if (
    SHAPE_KINDS.has(pick.kind) &&
    !shapeIsStated(pick.kind, { heading, passage: plain, items: [] })
  )
    return `The passage does not say its ideas form a ${pick.kind}.`;
  return null;
}

export type IllustrateDocumentEvent =
  | { readonly type: 'planning' }
  | { readonly type: 'planned'; readonly picks: readonly PlanPick[] }
  | {
      readonly type: 'drawing';
      readonly index: number;
      readonly total: number;
      readonly pick: PlanPick;
    }
  | { readonly type: 'design-progress'; readonly progress: AiImageProgress }
  | {
      readonly type: 'drawn';
      readonly index: number;
      readonly pick: PlanPick;
      readonly outcome: PictureOutcome;
    }
  | {
      readonly type: 'rating';
      readonly index: number;
      readonly total: number;
      readonly pick: PlanPick;
    };

/** What became of one idea the planner suggested. */
export interface IllustratedPick {
  readonly pick: PlanPick;
  /**
   * `dropped`: drawn and correct, but it scored under the minimum, or lower
   * than the pictures the document had room for.
   */
  readonly result: 'inserted' | 'failed' | 'dropped' | 'stale' | 'unplaceable' | 'not-drawn';
  /** Why it was not inserted. */
  readonly message?: string;
  /** The picture, when one was drawn. */
  readonly compiled?: CompiledDiagram;
  /** The model's 0–100 score for the drawn picture, when it gave one. */
  readonly score?: number;
  /** The model's reason for {@link score}. */
  readonly reason?: string;
}

export type IllustrateDocumentResult =
  | {
      readonly status: 'done';
      /** The document with every inserted picture; `source` when none was. */
      readonly source: string;
      /** The edits that make it, against the source the run started from. */
      readonly edits: readonly MarkdownSourceEdit[];
      readonly picks: readonly IllustratedPick[];
      /** How many pictures the document had room for; 0 means none were looked for. */
      readonly room: number;
      /** Stopped partway; the pictures drawn before it are inserted. */
      readonly cancelled: boolean;
    }
  | { readonly status: 'failed'; readonly message: string };

export interface IllustrateDocumentOptions extends Omit<DrawIdeaOptions, 'onDesignProgress'> {
  readonly source: string;
  readonly title: string;
  /**
   * Where design graphics are saved beside the document. Without it the
   * plan offers none, since their Markdown points at a saved file.
   */
  readonly media?: GeneratedImageMedia | null;
  /** Leave out sections that already show a picture (on by default). */
  readonly skipIllustratedSections?: boolean;
  /** The score a drawn picture needs to go in; {@link PICTURE_MIN_SCORE} by default. */
  readonly minScore?: number;
  /** The most pictures to add; by default what the document's length has room for ({@link pictureAllowance}). */
  readonly maxPictures?: number;
  readonly onEvent?: (event: IllustrateDocumentEvent) => void;
  /** Squisq's source-editing helpers, which place the pictures (see `source-editing.ts`). */
  readonly editing: MarkdownSourceEditing;
}

/** A picture drawn and scored, waiting to learn whether the document has room for it. */
interface DrawnPicture {
  readonly index: number;
  readonly pick: PlanPick;
  readonly compiled: CompiledDiagram;
  readonly score: number | null;
  readonly reason: string;
}

/**
 * Illustrate a document with no one choosing in between: find ideas, draw
 * each as the planner wrote it, have the model score each picture that
 * passed its checks, and insert the best of those that score at least
 * `minScore`, up to `maxPictures`. Calls run one at a time. Stopping keeps
 * the pictures drawn so far.
 */
export async function illustrateDocument(
  options: IllustrateDocumentOptions,
): Promise<IllustrateDocumentResult> {
  const emit = options.onEvent ?? (() => undefined);
  const design = Boolean(options.media && options.images && options.designModel);
  const minScore = options.minScore ?? PICTURE_MIN_SCORE;
  const room = Math.max(0, options.maxPictures ?? pictureAllowance(options.source));
  if (room === 0)
    return {
      status: 'done',
      source: options.source,
      edits: [],
      picks: [],
      room,
      cancelled: false,
    };
  emit({ type: 'planning' });
  // One planning call shows the model eight candidates, so a long document is
  // planned a stretch of sections at a time; otherwise its later sections
  // would never be considered.
  const passages = segmentPassages(options.source, {
    skipIllustratedSections: options.skipIllustratedSections !== false,
  });
  const picks: PlanPick[] = [];
  const failures: string[] = [];
  let cancelled = false;
  for (const window of planningWindows(passages)) {
    const found = await findIdeas({
      ai: options.ai,
      source: options.source,
      title: options.title,
      budget: promptBudget(options.contextWindow),
      design,
      passages: window,
      signal: options.signal,
    });
    if (found.status === 'cancelled') {
      cancelled = true;
      break;
    }
    // A window the model could not plan costs only its own pictures.
    if (found.status === 'failed') failures.push(found.message);
    else picks.push(...found.picks);
  }
  if (!cancelled && picks.length === 0 && failures.length > 0)
    return { status: 'failed', message: failures[0]! };
  if (!cancelled) emit({ type: 'planned', picks });

  const records = new Map<PlanPick, IllustratedPick>();
  const drawn: DrawnPicture[] = [];
  for (const [index, pick] of picks.entries()) {
    if (cancelled || options.signal?.aborted) {
      cancelled = true;
      records.set(pick, { pick, result: 'not-drawn' });
      continue;
    }
    const problem = unattendedProblem(pick);
    if (problem) {
      records.set(pick, { pick, result: 'failed', message: problem });
      continue;
    }
    emit({ type: 'drawing', index, total: picks.length, pick });
    const outcome = await drawIdea(
      { passage: pick.passage, kind: pick.kind, title: pick.title, prompt: pick.prompt },
      {
        ...options,
        onDesignProgress: (progress) => emit({ type: 'design-progress', progress }),
      },
    );
    emit({ type: 'drawn', index, pick, outcome });
    if (outcome.status === 'cancelled') {
      cancelled = true;
      records.set(pick, { pick, result: 'not-drawn' });
      continue;
    }
    if (outcome.status === 'failed') {
      records.set(pick, { pick, result: 'failed', message: outcome.message });
      continue;
    }
    const compiled = outcome.compiled;
    // Correct is not the same as worth showing: ask how much it helps.
    emit({ type: 'rating', index, total: picks.length, pick });
    const rating = await ratePicture({
      ai: options.ai,
      title: options.title,
      passage: pick.passage,
      picture: compiled,
      signal: options.signal,
    });
    if (rating.status === 'cancelled') {
      cancelled = true;
      records.set(pick, { pick, result: 'not-drawn' });
      continue;
    }
    const score = rating.status === 'rated' ? rating.score : null;
    const reason = rating.status === 'rated' ? rating.reason : '';
    if (score !== null && score < minScore) {
      records.set(pick, {
        pick,
        result: 'dropped',
        message: `It scored ${String(score)} of 100; a picture needs ${String(minScore)}.`,
        compiled,
        score,
        reason,
      });
      continue;
    }
    drawn.push({ index, pick, compiled, score, reason });
  }

  // The best pictures the document has room for; a picture the model could
  // not score ranks as if it had just passed. Models score in coarse steps,
  // so a tie goes to the passage with more of what pictures show (dates,
  // figures, ordered steps…), then to document order.
  const ranked = [...drawn].sort(
    (a, b) =>
      (b.score ?? minScore) - (a.score ?? minScore) ||
      b.pick.passage.score - a.pick.passage.score ||
      a.index - b.index,
  );
  const kept = new Set(ranked.slice(0, room));
  const pending: (PendingInsertion & DrawnPicture)[] = [];
  for (const picture of drawn) {
    const { pick, compiled, score, reason } = picture;
    const scored = score === null ? {} : { score, reason };
    if (!kept.has(picture)) {
      records.set(pick, {
        pick,
        result: 'dropped',
        message: `The document has room for ${String(room)} ${room === 1 ? 'picture' : 'pictures'}, and others scored higher.`,
        compiled,
        ...scored,
      });
      continue;
    }
    if (compiled.image && !compiled.image.mediaPath) {
      if (!options.media) {
        records.set(pick, {
          pick,
          result: 'failed',
          message: 'Save the document in a folder to insert design graphics.',
          compiled,
          ...scored,
        });
        continue;
      }
      try {
        compiled.image.mediaPath = await saveGeneratedImage(
          options.media,
          compiled.image,
          compiled.title,
        );
      } catch {
        records.set(pick, {
          pick,
          result: 'failed',
          message: 'DocBlocks could not save the design graphic beside the document.',
          compiled,
          ...scored,
        });
        continue;
      }
    }
    pending.push({ ...picture, key: String(picture.index), passage: pick.passage });
  }

  const plan = planInsertions(options.source, pending, options.editing);
  const stale = new Set(plan.stale);
  const unplaceable = new Set(plan.unplaceable);
  for (const item of pending) {
    records.set(item.pick, {
      pick: item.pick,
      compiled: item.compiled,
      ...(item.score === null ? {} : { score: item.score, reason: item.reason }),
      ...(stale.has(item.key)
        ? { result: 'stale', message: 'The passage changed while the picture was drawn.' }
        : unplaceable.has(item.key)
          ? {
              result: 'unplaceable',
              message:
                'No heading level fits at the end of this section without capturing the text after it.',
            }
          : { result: 'inserted' }),
    });
  }
  return {
    status: 'done',
    source: plan.next,
    edits: plan.edits,
    picks: picks.map((pick) => records.get(pick) ?? { pick, result: 'not-drawn' }),
    room,
    cancelled,
  };
}

export type { Passage };
